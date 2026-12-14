// This fork's replacement for Power Tools' `file-editor` mod: a file opens in nvim.
//
// Every Power Tools opener (Files, Go to File, Search, the Git panel, the diff viewer, a
// Cmd-click on a path in a terminal) asks for a file the same way: the request in shared
// `file-editor.open`, then a pane of this mod split into the tab. This pane takes the request,
// hands the file to the tab's nvim and closes itself:
//   - the tab has a live nvim started here: the file opens in it (`nvim --server ... --remote`)
//     and its pane takes the keyboard;
//   - otherwise an nvim pane is split in where this one stood, listening on the tab's socket.
// The nvim pane closes itself when nvim quits.
//
// The original is in ~/.local/share/herdr-gallery/herdr-powertools/packages/file-editor/mods/.
// Running the pack's sync-mods.py again puts it back over this one.
import { View, div } from "gpui-kit";
import { props, shared, setShared, panes, run, exec, notify, home } from "herdr";

const MOD = "file-editor", OPEN = `${MOD}.open`;
const NVIM = "/opt/homebrew/bin/nvim";
const DIR = `${home()}/.cache/herdr-nvim`;

// $1 socket, $2 file, $3 line or "", $4 column or "". Prints the nvim terminal's id; exit 3: no live nvim.
const HAND_OVER = `
"$0" --server "$1" --remote-expr 1 >/dev/null 2>&1 || exit 3
"$0" --server "$1" --remote "$2" >/dev/null 2>&1 || exit 3
[ -n "$3" ] && "$0" --server "$1" --remote-expr "cursor($3, \${4:-1})" >/dev/null 2>&1
cat "$1.term" 2>/dev/null
`;

// The same arguments. nvim starts in the file's repo (or its folder), and the pane goes with it.
const START = `
mkdir -p "$(dirname "$1")"; rm -f "$1"; printf %s "$HC_TERMINAL_ID" > "$1.term"
d=$(dirname "$2"); cd "$(git -C "$d" rev-parse --show-toplevel 2>/dev/null || echo "$d")" 2>/dev/null
if [ -n "$3" ]; then nvim --listen "$1" "+call cursor($3, \${4:-1})" "$2"; else nvim --listen "$1" "$2"; fi
rm -f "$1" "$1.term"
exec hc kill "$HC_TERMINAL_ID"
`;

export default class NvimEditor extends View {
  init(_props, cx) {
    this.tab = props()?.tab ?? null;
    cx.spawn(async (cx) => {
      await cx.sleep(30); // the pane is in panes() only after its first draw
      try { await this.handOver(); } catch (e) { notify({ title: "Could not open the file in nvim", body: String(e?.message ?? e) }); }
      this.leave();
    });
  }

  me() {
    return panes().find((p) => p.tab === this.tab && p.mod === MOD) ?? null;
  }

  async handOver() {
    // props.open: the same request given with the split itself (`pane.split {mod, props}`), for scripts.
    const given = props()?.open, o = given ? { ...given, tab: this.tab } : shared(OPEN);
    if (!o || o.tab !== this.tab || typeof o.path !== "string") return;
    if (!given) setShared(OPEN, null);
    if (o.on) return notify({ title: "nvim opens local files only", body: `${o.path} is on ${o.on}.` });
    const line = o.select?.line ? String(o.select.line) : "", col = line ? String((o.select.start ?? 0) + 1) : "";
    const args = [`${DIR}/${this.tab}.sock`, o.path, line, col];
    const r = await exec("sh", ["-c", HAND_OVER, NVIM, ...args], { timeout: 5000 });
    const terminal = r.stdout.trim();
    if (r.code === 0 && terminal) return run("pane.focus", { terminal });
    // Split from this pane, so nvim stands where the editor would have.
    const from = this.me() ?? panes().find((p) => p.tab === this.tab);
    if (from) run("pane.split", { pane: from.pane, direction: "right", argv: ["sh", "-c", START, "sh", ...args] });
  }

  // Not when it is the tab's only pane: closing that one would close the tab.
  leave() {
    const here = panes().filter((p) => p.tab === this.tab), me = here.find((p) => p.mod === MOD);
    if (me && here.length > 1) run("pane.close", { pane: me.pane });
  }

  render() {
    return div();
  }
}
