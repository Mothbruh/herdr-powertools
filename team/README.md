# Team fork of Herdr Power Tools

Everything in upstream Power Tools, plus what this fork adds. Install or update:

```sh
python3 team/install.py          # asks before touching Claude Code's status line and before switching the layout
```

Run it again after `git pull`. To take upstream's updates: `git fetch upstream && git merge upstream/main`.

## What the fork adds

| What | Where | Notes |
|---|---|---|
| Pull requests side panel and PR pane (comment, reply, resolve, approve, request changes) | `packages/pull-requests` | needs `gh`; Cmd+Shift+G |
| Linear issues side panel, grouped by status, and an issue pane | `packages/linear-issues` | needs a Linear API key file |
| Containers side panel (shell, logs, stop) | `packages/containers` | docker / OrbStack |
| Tab bar buttons for those three panels | `packages/hide-names/mods/tabs-names` | edited in place |
| Usage widget: an estimated cost for Gemini (Antigravity CLI) usage | `packages/agent-usage` (`collect.mjs`, `AGY_PRICES`) | upstream reads the tokens; this adds the price table |
| Files open in nvim, in a pane beside the terminals | `team/file-editor-nvim` | replaces Power Tools' editor; see below |
| "Power Tools + PRs" layout | `team/layouts/powertools-prs.json` | |
| Noctis themes: lux, lilac (light), uva, viola (dark) | `team/themes` | |
| Claude Code status line wrapper | `team/statusline/limits-wrap.py` | saves the plan limits, then runs your own status line |

## Things to know

- **The editor.** Upstream's `packages/file-editor` is left untouched so it keeps merging cleanly. The
  installer skips it and installs `team/file-editor-nvim` under the same mod name. To use Power Tools'
  own editor instead, run `python3 docs/sync-mods.py` once after installing.
- **Gemini prices** in `collect.mjs` are Google's list prices as read on 2026-12-12 and are marked as
  estimates (≈); an account billed through Vertex AI may pay other rates. A model missing from the
  table shows tokens without a cost.
- **Not included:** the old pull-request bar under the tab bar (replaced by the side panel).
- Verified on Herdr 0.1.21, macOS. Nothing here has been tried on Linux or Windows.
