// The running containers (OrbStack's docker), from a button in the status bar.
//
// The button (the block with props { part: "status" }) shows how many are running and opens the
// list as a dialog; "Containers" in the command palette opens it too. Each row has:
//   Shell  a tab in the space on screen, in a shell inside the container (bash if it has one)
//   Logs   a tab following its logs (the last 500 lines, then live; Ctrl-C ends it)
//   Stop   `docker stop`, after a second click to confirm
// The tabs close themselves when the shell or the log ends.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, run, spaces, props, theme, openOverlay, closeOverlay, notify, checking } from "herdr";

const MOD = "containers";
// Homebrew on Apple silicon, Homebrew on Intel and Docker Desktop, else whatever the PATH has.
let DOCKER = "docker";
const found = exec("sh", ["-c", "for d in /opt/homebrew/bin/docker /usr/local/bin/docker; do [ -x $d ] && { echo $d; exit; }; done; command -v docker"], { timeout: 5000 })
  .then((r) => { if (r.stdout.trim()) DOCKER = r.stdout.trim().split("\n")[0]; }, () => null);
const SHELL = `
docker exec -it "$1" sh -c 'command -v bash >/dev/null 2>&1 && exec bash || exec sh' || { echo; echo "The shell in $2 ended with an error, or the container has none. Enter closes this tab."; read _; }
exec hc kill "$HC_TERMINAL_ID"
`;
const LOGS = `
docker logs -f --tail 500 "$1"
echo; echo "The log of $2 ended. Enter closes this tab."; read _
exec hc kill "$HC_TERMINAL_ID"
`;

async function running() {
  await found;
  const r = await exec(DOCKER, ["ps", "--format", "{{json .}}"], { timeout: 10000 });
  if (r.code !== 0) throw new Error((r.stderr || "docker ps failed").trim().split("\n")[0].slice(0, 160));
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.Names.localeCompare(b.Names));
}

export default class Containers extends View {
  init(_props, cx) {
    this.status = props()?.part === "status";
    // As a side panel (props { part: "panel" }): the same list without the dialog's close button.
    this.panel = props()?.part === "panel";
    this.list = null; this.error = null; this.confirm = null; this.stopping = {};
    if (checking()) return;
    cx.spawn(async (cx) => { for (;;) { await this.load(cx); await cx.sleep(this.status ? 20000 : 5000); } });
  }

  async load(cx) {
    try { this.list = await running(); this.error = null; }
    catch (e) { this.error = String(e?.message ?? e); this.list = null; }
    cx.notify();
  }

  close() { const id = props()?.overlay; if (id) closeOverlay(id); }

  tab(c, what, script) {
    const space = spaces().find((s) => s.active);
    run("tab.new", { name: `${what} ${c.Names}`, ...(space ? { space: space.id } : {}), focus: true, argv: ["sh", "-c", script, "sh", c.ID, c.Names] });
    this.close();
  }

  async stop(c, cx) {
    this.confirm = null; this.stopping[c.ID] = true; cx.notify();
    const r = await exec(DOCKER, ["stop", c.ID], { timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e) }));
    delete this.stopping[c.ID];
    if (r.code !== 0) notify({ title: `Could not stop ${c.Names}`, body: (r.stderr || "").trim().slice(0, 200) });
    await this.load(cx);
  }

  render() {
    const t = theme(), list = this.list ?? [];
    if (this.status) return h_flex().id("containers-button").size_full().px(6).gap(4).items_center().justify_center().rounded(4).cursor_pointer()
      .text_size(11).text_color(this.error ? t.dim : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(this.error ? `Containers: ${this.error}` : `${list.length} running container${list.length === 1 ? "" : "s"}`)
      .on_click(() => openOverlay({ mod: MOD, kind: "dialog", width: 760, height: 460 }))
      .child("▣").child(this.error ? "–" : String(list.length));
    const button = (id, label, color, act) => div().id(id).flex_none().h(22).px(8).flex().items_center().rounded(4).border(1).border_color(t.border)
      .text_size(11).text_color(color).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(act).child(label);
    const row = (c) => h_flex().id(`c-${c.ID}`).flex_none().h(40).px(12).gap(10).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().w(8).h(8).rounded(4).bg(t.ansi2))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12.5).text_color(t.foreground).child(c.Names))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child([c.Image, c.Status, c.Ports].filter(Boolean).join("  ·  "))))
      .child(button(`sh-${c.ID}`, "Shell", t.foreground, () => this.tab(c, "sh", SHELL)))
      .child(button(`log-${c.ID}`, "Logs", t.foreground, () => this.tab(c, "logs", LOGS)))
      .child(this.stopping[c.ID] ? div().flex_none().w(64).text_size(11).text_color(t.dim).child("stopping…")
        : this.confirm === c.ID ? button(`stop-${c.ID}`, "Stop it?", t.ansi1, (_e, cx) => this.stop(c, cx)).w(64).justify_center()
        : button(`stop-${c.ID}`, "Stop", t.muted, (_e, cx) => { this.confirm = c.ID; cx.notify(); }).w(64).justify_center());
    return v_flex().id("containers").size_full().min_h(0).bg(t.background)
      .child(h_flex().flex_none().h(36).px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(12.5).font_semibold().text_color(t.foreground).child(this.list ? `${this.panel ? "Containers" : "Running containers"} (${list.length})` : "Containers"))
        .child(button("orbstack", this.panel ? "OrbStack ↗" : "Open OrbStack", t.muted, () => { exec("open", ["-a", "OrbStack"]).catch(() => null); this.close(); }))
        .child(button("refresh", "↻", t.muted, (_e, cx) => this.load(cx)))
        .when(!this.panel, (el) => el.child(button("close", "✕", t.muted, () => this.close()))))
      .child(v_flex().id("containers-list").flex_1().min_h(0).overflow_y_scrollbar()
        .when(Boolean(this.error), (el) => el.child(div().p(12).text_size(12).text_color(t.ansi1).child(this.error)))
        .when(!this.error && !this.list, (el) => el.child(div().p(12).text_size(12).text_color(t.dim).child("Loading…")))
        .when(Boolean(this.list) && list.length === 0, (el) => el.child(div().p(12).text_size(12).text_color(t.dim).child("Nothing is running")))
        .children(list.map(row)));
  }
}
