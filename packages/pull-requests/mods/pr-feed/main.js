// Headless: fetches the pull request lists for pr-list into shared "squirrel.github".
// It is the GitHub loop of Dopamine Squirrel's top bar and nothing else: no AI tagging, devboxes or reminders.
import { View, div } from "gpui-kit";
import { nextCommand } from "herdr";
import { fetchGh, GH_EVERY_MS, myPrsChanged } from "./github.js";
import { loadSettings } from "./settings.js";

export default class PrFeed extends View {
  init(_props, cx) {
    cx.spawn(async (cx) => { for (;;) { await loadSettings().catch(() => null); await fetchGh(cx); await cx.sleep(GH_EVERY_MS); } });
    cx.spawn(async (cx) => { for (;;) { await cx.sleep(60000); if (await myPrsChanged().catch(() => false)) await fetchGh(cx); } });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "gh_refresh" || c?.name === "gh_refresh") fetchGh(cx);
      }
    });
  }
  render() { return div(); }
}
