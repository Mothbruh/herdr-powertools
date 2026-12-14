#!/usr/bin/env python3
"""Claude Code status line wrapper.

Claude Code sends its plan limits (rate_limits) to the status line command and to nothing else.
This saves them where Agent Usage reads them (~/.claude/statusline/.usage-cache.json), then runs
the status line you had before on the same input and prints what it prints.

The command you had before is kept in ~/.claude/statusline/real-command.json (a JSON list, or
absent when you had none). To undo: put that command back as statusLine.command in
~/.claude/settings.json.
"""
import json
import os
import subprocess
import sys

FOLDER = os.path.expanduser("~/.claude/statusline")
raw = sys.stdin.buffer.read()

try:
    limits = json.loads(raw).get("rate_limits") or {}
    reading = {}
    week, five = limits.get("seven_day"), limits.get("five_hour")
    if week:
        reading.update(sevenDay=round(week["used_percentage"]), sevenDayResets=week["resets_at"] * 1000)
    if five:
        reading.update(fiveHour=round(five["used_percentage"]), fiveHourResets=five["resets_at"] * 1000)
    if reading:
        os.makedirs(FOLDER, exist_ok=True)
        tmp = os.path.join(FOLDER, f".usage-cache.json.{os.getpid()}")
        with open(tmp, "w") as f:
            json.dump(reading, f)
        os.replace(tmp, os.path.join(FOLDER, ".usage-cache.json"))
except Exception:
    pass  # never break the status line over the limits file

try:
    with open(os.path.join(FOLDER, "real-command.json")) as f:
        real = json.load(f)
    if real:
        # A list runs as is; a string is what settings.json held, which Claude Code runs through the shell.
        out = subprocess.run(real, input=raw, capture_output=True, timeout=10, shell=isinstance(real, str))
        sys.stdout.buffer.write(out.stdout)
except Exception:
    pass
