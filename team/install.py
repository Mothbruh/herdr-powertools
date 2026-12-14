#!/usr/bin/env python3
"""Install this fork of Herdr Power Tools into a Herdr home: every mod, the "Power Tools + PRs"
layout, the Noctis themes, the nvim editor and (asked first) the Claude Code status line wrapper
that feeds the usage widget its plan limits. Safe to run again after a `git pull`.

  python3 team/install.py [--home DIR] [--yes] [--no-statusline] [--no-switch]
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEAM = ROOT / "team"
HOME = Path.home()
STAMP = time.strftime("%Y-%m-%d-%H%M%S")
LAYOUT = "powertools-prs"
SKIP = ("*.d.ts", "jsconfig.json", ".*", "__pycache__")
notes = []


def say(mark, text):
    print(f"  {mark} {text}")


def put(src, dst):
    """Copy a file over dst, whole file at once (Herdr reloads on change). Returns True if it changed."""
    if dst.is_file() and dst.read_bytes() == src.read_bytes():
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    stage = dst.with_name(f".team-{dst.name}")
    shutil.copy2(src, stage)
    os.replace(stage, dst)
    return True


def keep(path):
    """Keep the user's own version of a file we are about to replace."""
    backup = path.with_name(f"{path.name}.bak-{STAMP}")
    shutil.copy2(path, backup)
    notes.append(f"kept your previous {path} as {backup.name}")


def mods_and_editor(home):
    r = subprocess.run([sys.executable, str(ROOT / "docs" / "sync-mods.py"), "--home", str(home), "--skip", "file-editor"])
    if r.returncode != 0:
        sys.exit("the mods could not be copied (see above)")
    # The editor: this fork opens files in nvim, in a pane beside the terminals, instead of Power Tools' own editor.
    # Kept outside packages/ so upstream's editor merges cleanly; its mod has the same name, so only one is installed.
    dst = home / "mods" / "file-editor"
    src = TEAM / "file-editor-nvim"
    files = [f for f in src.iterdir() if f.is_file() and not any(f.match(p) for p in SKIP)]
    wanted = {f.name for f in files}
    changed = [f.name for f in files if put(f, dst / f.name)]
    for f in list(dst.iterdir()) if dst.is_dir() else []:
        if f.is_file() and f.name not in wanted and not any(f.match(p) for p in SKIP) and ".bak-" not in f.name:
            f.unlink()                                  # the pack editor's own files, from an earlier install
    say("ok", "mods: every Power Tools package, pull requests, Linear issues, containers; file-editor is the nvim one"
        + (f" (updated {len(changed)} file(s))" if changed else ""))
    if (home / "mods" / "tabs-pt").is_dir():
        notes.append(f"{home / 'mods' / 'tabs-pt'} is from before this fork (its buttons are in tabs-names now): delete that folder")


def looks(home):
    for f in sorted((TEAM / "themes").glob("*.json")):
        put(f, home / "themes" / f.name)
    say("ok", "themes: noctis-lux, noctis-lilac (light), noctis-uva, noctis-viola (dark): pick one in Settings")
    src, dst = TEAM / "layouts" / f"{LAYOUT}.json", home / "layouts" / f"{LAYOUT}.json"
    if dst.is_file() and dst.read_bytes() != src.read_bytes():
        keep(dst)
    put(src, dst)
    say("ok", f"layout: {dst.name} (\"Power Tools + PRs\")")
    # The layout's options, only where you have set none.
    f = home / "settings.json"
    try:
        s = json.loads(f.read_text())
    except (OSError, ValueError):
        s = None
    if s is not None and LAYOUT not in s.setdefault("layouts", {}):
        s["layouts"][LAYOUT] = {"pane_gaps": "8", "space_marks": "color", "sidebar_button": "rail"}
        f.write_text(json.dumps(s, indent=2) + "\n")


def keys(home):
    f = home / "keys.json"
    want = {"cmd-shift-g": "tabs-names.toggle-prs"}
    try:
        k = json.loads(f.read_text())
    except (OSError, ValueError):
        notes.append(f"{f} could not be read: bind Cmd+Shift+G to tabs-names.toggle-prs yourself if you want it")
        return
    g = k.setdefault("global", {})
    ours = ("tabs-pt.toggle-prs", "layout.toggle:pr-panel")          # what earlier versions of this setup bound
    todo = {key: act for key, act in want.items() if g.get(key) != act and (key not in g or g[key] in ours)}
    taken = [key for key, act in want.items() if key in g and g[key] != act and g[key] not in ours]
    if todo:
        shutil.copy2(f, f.with_name("keys.json.bak-team"))
        g.update(todo)
        f.write_text(json.dumps(k, indent=2) + "\n")
        say("+", "keys: Cmd+Shift+G shows the pull requests panel (your keys.json is now your own: "
                 "Herdr stops adding its new default shortcuts to an edited file)")
    for key in taken:
        notes.append(f"{key} is already bound to {g[key]} in keys.json: left alone")


def statusline(ask, allowed):
    """Claude Code gives its plan limits only to the status line command. The wrapper saves them, then runs your own."""
    settings = HOME / ".claude" / "settings.json"
    folder = HOME / ".claude" / "statusline"
    wrapper = folder / "limits-wrap.py"
    if not shutil.which("claude") or not settings.parent.is_dir():
        return
    try:
        s = json.loads(settings.read_text()) if settings.exists() else {}
    except ValueError:
        notes.append(f"{settings} is not valid JSON: the usage widget's Claude limit was not set up")
        return
    current = (s.get("statusLine") or {}).get("command")
    side = folder / "real-command.json"
    if current == str(wrapper):
        if not side.exists():                         # a wrapper from before this installer: it named the real command itself
            m = re.search(r"^REAL = (\[.*\])$", wrapper.read_text(), re.M) if wrapper.exists() else None
            side.write_text(json.dumps(json.loads(m.group(1)) if m else None) + "\n")
        put(TEAM / "statusline" / "limits-wrap.py", wrapper)
        say("ok", "Claude Code status line: already the wrapper")
        return
    if not allowed:
        return
    if ask:
        print("  The usage widget can show Claude's plan limit only if Claude Code's status line saves it.")
        print(f"  This sets statusLine in {settings} to a wrapper that saves the limits and then runs "
              + (f"your current status line ({current})." if current else "nothing else (you have no status line)."))
        if input("  Set it up? [Y/n] ").strip().lower() not in ("", "y", "yes"):
            notes.append("the usage widget shows no Claude plan limit: run this again to set up the status line wrapper")
            return
    folder.mkdir(parents=True, exist_ok=True)
    side.write_text(json.dumps(current) + "\n")
    put(TEAM / "statusline" / "limits-wrap.py", wrapper)
    wrapper.chmod(0o755)
    if settings.exists():
        keep(settings)
    s["statusLine"] = {"type": "command", "command": str(wrapper)}
    settings.write_text(json.dumps(s, indent=2) + "\n")
    say("+", f"Claude Code status line: {wrapper} (your previous command is in {side.name})")


def switch(home, ask, allowed):
    app = shutil.which("herdr-app")
    env = {**os.environ, "HERDR_APP_HOME": str(home)}          # the window of this home, not of another one
    shipped = json.loads((TEAM / "layouts" / f"{LAYOUT}.json").read_text())
    if app:
        bad = [m for m in ("pr-list", "pr-feed", "linear-issues", "containers", "tabs-names", "agent-usage", "file-editor")
               if subprocess.run([app, "check", str(home / "mods" / m)], capture_output=True, env=env).returncode != 0]
        if bad:
            notes.append("these mods did not pass `herdr-app check` with your Herdr version: " + ", ".join(bad))
    if not app or not allowed:
        notes.append(f"to use it: Settings > Look > \"Power Tools + PRs\", or `herdr-app do layout.switch '{{\"name\":\"{LAYOUT}\"}}'`")
        return
    if ask and input("  Switch Herdr to the \"Power Tools + PRs\" layout now? [Y/n] ").strip().lower() not in ("", "y", "yes"):
        return
    r = subprocess.run([app, "do", "layout.switch", json.dumps({"name": LAYOUT})], capture_output=True, text=True, env=env)
    if r.returncode != 0:
        notes.append(f"could not switch the layout (is Herdr running?): pick \"Power Tools + PRs\" in Settings > Look")
        return
    # Herdr adds a mod it has not seen before to the shown layout as a block of its own, at the root. Take those out.
    time.sleep(3)
    f = home / "layouts" / f"{LAYOUT}.json"
    live = json.loads(f.read_text())
    ids = {c.get("id") for c in shipped["children"]}
    extra = [c for c in live.get("children", []) if c.get("id") not in ids]
    if extra:
        live["children"] = [c for c in live["children"] if c.get("id") in ids]
        f.write_text(json.dumps(live, indent=2) + "\n")
    say("ok", "Herdr shows the \"Power Tools + PRs\" layout")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--home", type=Path, default=Path(os.environ.get("HERDR_APP_HOME") or "~/.config/herdr-app").expanduser())
    p.add_argument("--yes", action="store_true", help="do not ask anything; take the defaults")
    p.add_argument("--no-statusline", action="store_true", help="leave Claude Code's status line alone")
    p.add_argument("--no-switch", action="store_true", help="install the layout but do not switch to it")
    a = p.parse_args()
    ask = sys.stdin.isatty() and not a.yes
    if not a.home.is_dir():
        sys.exit(f"No Herdr home at {a.home}: start Herdr once, then run this again")
    print(f"Herdr Power Tools (team fork) into {a.home}")
    mods_and_editor(a.home)
    looks(a.home)
    keys(a.home)
    statusline(ask, not a.no_statusline)
    switch(a.home, ask, not a.no_switch)
    for cmd, why in (("node", "the usage widget"), ("rg", "search and go to file"), ("gh", "pull requests and the Git panel's GitHub marks"),
                     ("sqlite3", "the Gemini (AGY) row of the usage widget"), ("nvim", "the editor and the Diff button")):
        if not shutil.which(cmd):
            notes.append(f"{cmd} is missing (used for {why})")
    for n in notes:
        print(f"note: {n}")


if __name__ == "__main__":
    main()
