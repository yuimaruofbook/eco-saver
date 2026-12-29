#!/usr/bin/env python3
"""SubagentStart ignores plain stdout, so SKILL.md has to be passed as JSON additionalContext."""
import json
from pathlib import Path

skill = Path(__file__).resolve().parent.parent / "SKILL.md"
print(json.dumps({"hookSpecificOutput": {
    "hookEventName": "SubagentStart",
    "additionalContext": skill.read_text(encoding="utf-8"),
}}))
