# Agent Usage

See which subscription will run out first and where your tokens went. The sidebar shows the most urgent limit for each subscription. The dashboard adds forecasts, project and session breakdowns, model costs and a year of activity across machines.

![Agent Usage](preview.png)

## What you see

- Above Spaces, start at 62 px for up to two rows. Grow to 84 px for three, then add 20 px per row through six. Scroll extra rows and respect a custom height. In the collapsed sidebar, keep the icons and percentages.
- Open a 1280 px dashboard at 93% of the window height. The header shows the working-agent count, Settings, Hide names, refresh time and close button. Use the theme’s text colors and Geist Mono for figures.
- Give weekly and monthly forecasts a left border in the risk color. Give each limit a ruler with an even-pace marker and hatched projection. Include shorter limits such as five hours. Show Copilot Free Chat and Completions separately.
- Fit two charts side by side from 900 px and three from 1200 px. Otherwise stack forecasts and switch charts. Show project segments and **Burning now** where usage can be attributed. Keep imported, online and linked readings free of project estimates.
- Below the limits, show range totals, projects, sessions, models, machines and a calendar of daily usage. When every available limit is hidden, show one **Manage subscriptions** link above the totals. Leave out empty forecasts and charts.

## How it behaves

When `shared("powertools.features")?.agent_usage` is false, hide the widget, cancel polling, close the dashboard and block new collections, remote copies and quota checks. Preserve history and individual preferences. Resume a single poller when the widget returns.

In Collection, offer **Simple mode**, off by default. Keep the widget and open a compact, scrollable list of all live windows with percentages, forecasts and resets. Include Settings, refresh and close. Share the widget’s local checks or run them only while the list is open if there is no widget. Skip full scans and connected machines. Keep history and preferences. Close only the usage view when the mode changes.

By default, click the widget or press Cmd+Shift+U to open the dashboard. Use 1 through 4 for 24 hours, 7 days, 30 days or all history. Click a project row to filter or its linked name to open the space. Press R to refresh and H to disguise names. Escape clears a filter before closing.

Show the next forecast to run dry in the widget footer. Keep exhausted bars at 100%. Leave the forecast blank if all are dry. Hover a row to preview its reading and restore the summary on exit. When all readings are fresh, comfortable and without a surge, use “both will last” or “all will last”. Keep the working count and refresh button at the right. Only working agents increase the count and shorten the refresh interval.

Start all machines together and give each 120 seconds including remote setup. On first load, show local figures as soon as possible and add replies as they arrive. Mark totals **Partial** while waiting. On refresh, keep the previous compatible figures visible. Mark timed-out machines unreachable and offer **Try again** for a local failure. Ignore late replies. Save and publish only the final figures.

While Herdr is active, refresh the dashboard every five minutes, or every two while an agent works. Publish results to the widget. Poll local Claude and Copilot caches and imported files every minute, Codex every five. The widget’s refresh button requests an immediate local poll. Treat 0% as a reading. Show **Awaiting reading** after the last known window expires.

**Settings** opens Agent Usage inside Power Tools Settings. If the integrated section is unavailable, open the same tabs in a standalone dialog. Tab and Shift-Tab move focus. Enter or Space activates a control. Escape backs out of setup or confirmation before closing Settings.

- **Subscriptions** separates visibility from online permission. Show the machine, check progress, result, last success and retry guidance. Always list **Additional sources**, with refresh instructions when empty. Offer separate setup paths for a new Claude statusline and an existing display. Show both Pi paths, profile guidance and reload steps.
- **Link…** opens a confirmation page. Require explicit verification of the account. Warn before linking to a hidden destination and offer **Same account · link and show**. List included sources under the destination. Its **Show** switch governs the combined reading. Allow unlinking even when a source is missing.
- **Collection** controls agents and devcontainers. Link a Docker warning directly to that switch.
- **Models** offers Auto, Other and the original agent, named and wildcard rules, and USD prices per million tokens. Blank cached input uses the input rate. An unpriced third-party model opens its price editor. Keep unsaved prices under **Resume draft** until the dialog closes.

## Built from

Install `mods/agent-usage/` and merge the package keys. Use `mod.open:agent-usage` for the dashboard or a 510 px dialog with `role: "limits"` when shared `agent-usage.simpleMode` is true and `{"mod":"agent-usage","props":{"role":"side"}}` in the `usage-side` block. Use `openOverlay` at width 880 with `section: "usage"` for `powertools-settings` or `role: "settings"` for the standalone view. Both use the same controls and shared preferences.

Run `collect.mjs` with Node.js 18+ via Herdr’s `exec` here and on connected machines. Use `sh` to reuse a remote copy. Keep history in `~/.local/state/herdr-usage/` on each machine. The widget uses lightweight polls. Settings reads shared results without launching a collector.

| Source | Read and preserve |
|---|---|
| Claude Code | Transcripts and costs in `~/.claude/projects`. Read limits from `~/.claude/statusline/.usage-cache.json`. Supply `claude-statusline.mjs` to save percentages and reset times and optionally forward stdin to the previous display command after `--`. |
| Codex | Sessions and account limits in `~/.codex/sessions`. Exclude copied subagent and model-specific readings. Mark estimated costs with ≈ and leave unknown prices unpriced. |
| GitHub Copilot CLI | Deduplicate calls by usage ID in `~/.copilot/session-state/*/events.jsonl`. Use the newest quota from `copilot-user-cache.json` or session snapshots. Show its age. Use AI Credits when the plan bills by tokens and records contain credits, otherwise premium requests. |
| OpenCode | Read `~/.local/share/opencode/opencode.db` through read-only `node:sqlite` or `sqlite3`. Include assistant replies, compaction and older sessions. Keep reported costs and a separate model group. |
| Antigravity CLI | Count planner responses once per step under `~/.gemini/antigravity-cli/brain`. Enrich from SQLite and history where available. Keep daily totals by conversation and weekly samples by model group, bucket and reset. |
| Pi and other local writers | Read weekly and five-hour snapshots under `~/.local/state/herdr-usage/quotas/` on this computer only. Supply `pi-quotas.js` for `~/.pi/agent/extensions/`. Capture limits already present in replies. Keep direct Claude and Claude Bridge separate. Use `PI_HERDR_ACCOUNT` to distinguish profiles. Allow 1–24 lowercase letters, digits or dashes starting with a letter or digit. |

Preserve shared `agent-usage.<id>` switches, `agent-usage.collectDevcontainers`, `agent-usage.modelRules` and `agent-usage.modelPrices`. Agents and Docker discovery for Claude Code and Codex default to on. Keep third-party models in **Other models**. Flag non-Claude names used only in Claude sessions with `hasUnknownModelCost`, and unpriced Codex models used only through other providers. Match explicit rules case-insensitively, preferring the exact name and then the most specific wildcard. Price only eligible Other models. Preserve history when collection is disabled.

## Watch out

- Default both online switches to off. Require an enabled agent and separate explicit permission for `agy usage --json` or Copilot CLI’s `account.getQuota`. Full scans can contact providers on connected machines. Automatic widget checks run locally every five minutes while active. A cached result cannot establish that an online check succeeded. On Windows, use Windows PowerShell and a kill-on-close job for the optional quota commands. Launch custom Claude displays directly with a native executable or Node script.
- Bind each Copilot confirmation to one CLI host, the cache host and a digest of the cache entry key. Require confirmation again for a different source. Never link to a session snapshot alone. Keep trails separate by cache entry and reset. The CLI response lacks an account ID, so warn users to unlink before changing logins.
- Extract only the quota snapshot from long Copilot session lines. Tint the monochrome Copilot icon with the text color. A missing credit field must never turn a premium request multiplier into credits.
- Choose the freshest live reading per window. Never add percentages. Preserve separate source histories and Codex windows of other lengths. Order file scans by scan time, including deletions. Read up to 32 regular JSON files of at most 8 KiB each.
- Local quota files use `v: 1`, `provider`, `source`, optional `account` and observation time `at`. Supply `week` or `fiveHour` or both, each with `pct` used (0–100) and `resets`. Use Unix milliseconds for both timestamps. Keep histories separate by provider, source and account.
- Never edit a user’s Claude configuration or install a Pi extension automatically. Mask account labels, remote machine names and private paths with Hide Names. Copy full paths to the clipboard.
- Reserve “pace” for the even line and “heading for” for the projection, which counts at least one usable day. Add a second dashed line for a recent surge projected to reach 100% within eight hours and before reset.

## Done when

- A fresh install reads sessions without contacting quota providers. A failed Docker scan leaves host totals visible. An unavailable remote machine leaves the others usable.
- In Simple mode, the compact list and widget share projections. A late full scan cannot publish after a mode change.
- The widget and dashboard agree after refresh. Hiding every limit keeps totals available. Switching off an agent leaves imported readings usable.
- Claude and Pi appear separately until linked. Linking 38% to a newer 42% shows 42%. Unlinking restores both sources. A change of Copilot cache leaves the CLI separate.
- A failed online check reports the failure and the age of the previous success when available. Disabling checks leaves cached Copilot readings and Antigravity transcripts usable.
- Settings links work with and without Power Tools Settings. Switching price editors preserves drafts. Saving a price changes estimated totals and leaves the reported quota unchanged.
