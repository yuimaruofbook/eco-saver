#!/usr/bin/env python3
"""Zero-dependency, reversible PostToolUse(Bash) output compressor for Claude Code."""
import hashlib
import json
import os
import re
import stat
import sys
import tempfile

MIN_CHARS = 3500
MIN_LINES = 80
HEAD_KEEP = 20
TAIL_KEEP = 25
MAX_SIGNAL = 40

LOG_DIR_NAME = f"eco-saver-{getattr(os, 'getuid', lambda: 'u')()}"
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
SIGNAL_RE = re.compile(
    r"(error|fail(?:ed|ure)?|exception|traceback|panic|fatal|assert|"
    r"denied|not found|exit code|^[+-]{3}\s|^@@\s)",
    re.IGNORECASE,
)
WARN_RE = re.compile(r"warn", re.IGNORECASE)


def save_raw(text: str) -> str:
    path = os.path.join(tempfile.gettempdir(), LOG_DIR_NAME)
    os.makedirs(path, mode=0o700, exist_ok=True)
    # The temp dir is shared on Linux: refuse a directory or symlink someone else planted.
    if hasattr(os, "getuid"):
        st = os.lstat(path)
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
            raise OSError(f"unsafe log directory: {path}")
    raw = text.encode("utf-8", errors="replace")
    fp = os.path.join(path, f"{hashlib.sha256(raw).hexdigest()[:16]}.log")
    with open(fp, "wb") as f:
        f.write(raw)
    return fp.replace(os.sep, "/")  # Git Bash eats unquoted backslashes


def dedupe_consecutive(lines: list[str]) -> list[tuple[int, str]]:
    """Collapse repeated lines; each entry keeps its 1-based line number in the raw log."""
    out: list[tuple[int, str]] = []
    i = 0
    while i < len(lines):
        j = i + 1
        while j < len(lines) and lines[j] == lines[i]:
            j += 1
        out.append((i + 1, lines[i]))
        if j - i > 1:
            out.append((i + 2, f"  ... ({j - i - 1} identical line(s) omitted)"))
        i = j
    return out


def compress_text(text: str) -> str:
    # split("\n"), not splitlines(): line numbers must match sed on the raw log.
    raw_lines = ANSI_RE.sub("", text).split("\n")
    if len(text) < MIN_CHARS and len(raw_lines) < MIN_LINES:
        return text

    lines = dedupe_consecutive(raw_lines)
    if len(lines) <= HEAD_KEEP + TAIL_KEEP + 10:
        parts = [line for _, line in lines]
    else:
        middle = lines[HEAD_KEEP:-TAIL_KEEP]
        tail = lines[-TAIL_KEEP:]
        first, last = middle[0][0], tail[0][0] - 1
        # Warnings only get the slots errors leave free ("warning: 0 errors" counts as a warning).
        warnings = [e for e in middle if WARN_RE.search(e[1])]
        errors = [e for e in middle if SIGNAL_RE.search(e[1]) and not WARN_RE.search(e[1])]
        signals = errors + warnings
        parts = [line for _, line in lines[:HEAD_KEEP]]
        parts.append(f"... [raw lines {first}-{last} omitted] ...")
        if signals:
            parts.append(f"--- signal lines from omitted middle ({min(len(signals), MAX_SIGNAL)} of {len(signals)}) ---")
            parts.extend(f"L{n}: {line}" for n, line in sorted(signals[:MAX_SIGNAL]))
            parts.append("--- tail ---")
        parts.extend(line for _, line in tail)

    candidate = "\n".join(parts)
    # 20%以上縮まないなら原文維持（無駄な再読込リスク回避）
    if len(candidate) > len(text) * 0.8:
        return text
    fp = save_raw(text)
    return f"{candidate}\n[eco-saver: {len(raw_lines)} lines -> {len(parts)} lines | raw saved -> {fp}]"


def main() -> None:
    try:
        # Bytes, not text: Windows would decode stdin with the ANSI code page.
        payload = json.loads(sys.stdin.buffer.read())
    except ValueError:
        return
    if not isinstance(payload, dict) or payload.get("tool_name") != "Bash":
        return
    resp = payload.get("tool_response")
    if not isinstance(resp, dict) or resp.get("isImage"):
        return
    # Claude Code already saved the full output; stdout here is only its first part.
    if resp.get("persistedOutputPath"):
        return
    # Reading a saved log back must not be compressed again.
    if LOG_DIR_NAME in str((payload.get("tool_input") or {}).get("command", "")):
        return

    new_resp = dict(resp)
    try:
        for key in ("stdout", "stderr"):
            if isinstance(resp.get(key), str):
                new_resp[key] = compress_text(resp[key])
    except OSError as e:
        print(f"eco-saver: output left as is: {e}", file=sys.stderr)
        return

    if new_resp != resp:
        json.dump(
            {"hookSpecificOutput": {"hookEventName": "PostToolUse", "updatedToolOutput": new_resp}},
            sys.stdout,
        )


if __name__ == "__main__":
    main()
