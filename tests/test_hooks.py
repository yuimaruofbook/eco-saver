import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent / ".claude/skills/eco-saver"


def run(script, payload=None):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else b""
    p = subprocess.run([sys.executable, SKILL / "scripts" / script], input=data, capture_output=True, check=True)
    return json.loads(p.stdout)["hookSpecificOutput"] if p.stdout else None


def bash(stdout, command="make", tool="Bash", **extra):
    resp = {"stdout": stdout, "stderr": "", "interrupted": False, "isImage": False, **extra}
    out = run("compress_bash.py", {"tool_name": tool, "tool_input": {"command": command}, "tool_response": resp})
    return out and out["updatedToolOutput"]


class CompressTest(unittest.TestCase):
    def test_reversible_with_raw_line_numbers(self):
        # Duplicates in the head shift deduped numbering away from the raw log's.
        lines = ["同じ行"] * 50 + [f"\x1b[32mstep {i}\x1b[0m" for i in range(300)]
        lines[200] = "ERROR: 壊れた"
        text = "\n".join(lines) + "\n"
        out = bash(text, extraField=1)
        self.assertEqual(out["extraField"], 1)
        self.assertEqual(set(out), {"stdout", "stderr", "interrupted", "isImage", "extraField"})
        self.assertIn("L201: ERROR: 壊れた", out["stdout"])
        raw = Path(re.search(r"raw saved -> (.+)\]", out["stdout"])[1])
        self.assertEqual(raw.read_bytes(), text.encode("utf-8"))
        first, last = map(int, re.search(r"raw lines (\d+)-(\d+) omitted", out["stdout"]).groups())
        head, tail = re.split(r"\n\.\.\. \[raw lines .*\n", out["stdout"])
        self.assertTrue(head.endswith(f"step {first - 2 - 50}"))
        self.assertIn(f"--- tail ---\nstep {last - 50}\n", tail)

    def test_repeated_lines(self):
        self.assertIn("119 identical line(s) omitted", bash("ok\n" * 120)["stdout"])

    def test_warnings_do_not_hide_errors(self):
        lines = [f"warning {i}" for i in range(300)] + ["ERROR real"] + [f"step {i}" for i in range(60)]
        out = bash("\n".join(lines))["stdout"]
        self.assertIn("L301: ERROR real", out)
        self.assertIn("L21: warning 20", out)

    def test_left_alone(self):
        big = "\n".join(f"line {i}" for i in range(500))
        self.assertIsNone(bash("short\n"))
        self.assertIsNone(bash(big, tool="Read"))
        self.assertIsNone(bash(big, isImage=True))
        self.assertIsNone(bash(big, persistedOutputPath="/x/full.txt"))
        log = re.search(r"raw saved -> (.+)\]", bash(big)["stdout"])[1]
        self.assertIsNone(bash(big, command=f"sed -n '1,400p' {log}"))


class SubagentTest(unittest.TestCase):
    def test_injects_skill(self):
        self.assertEqual(run("subagent_start.py")["additionalContext"], (SKILL / "SKILL.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
