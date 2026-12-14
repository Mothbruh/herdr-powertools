// Your open Linear issues, as a list in the sidebar.
//
// The issues assigned to me that are not completed or canceled, under one foldable header per status
// (In Progress, In Review, Todo, Backlog, ...: the team's own names, in board order). A click
// shows the issue in a pane beside the terminals (this same mod, split into the tab with
// props { tab, issue }): description, sub-issues and comments, with buttons for its space (a space
// or space folder named after the ticket, as `hrd` makes them) and for Linear in the browser. One
// such pane a tab: the next issue asked for (shared `linear-issues.open`) replaces what it shows.
// The arrow at the right of a row opens Linear in the browser.
//
// The API key is a Linear personal key: $LINEAR_API_KEY from the user's environment, else the
// file ~/.config/herdr-app/linear-api-key (or ~/.config/orchestra/linear-api-key) holding the key alone. Only the shell below reads it:
// it goes to curl on stdin, never in a command line.
import { View, div } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { exec, run, spaces, panes, focused, props, shared, setShared, theme, appHome, nextCommand, checking } from "herdr";

const MOD = "linear-issues", OPEN = `${MOD}.open`, FOLDED = `${MOD}.folded`;

const KEY_FILE = `${appHome()}/linear-api-key`;
const EVERY_MS = 5 * 60 * 1000;
const QUERY = `{ viewer { assignedIssues(first: 100, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled"] } } }) {
  nodes { identifier title url priority state { name type color position } } } } }`;
// $1 key file, $2 request body. Exit 4: no key file.
const FETCH = `
key=\${LINEAR_API_KEY:-}
for f in "$1" "$HOME/.config/orchestra/linear-api-key"; do [ -z "$key" ] && [ -s "$f" ] && key=$(tr -d '[:space:]' < "$f"); done
[ -n "$key" ] || exit 4
curl -sS --max-time 20 -X POST https://api.linear.app/graphql -H 'Content-Type: application/json' --data "$2" -K - <<EOF
header = "Authorization: $key"
EOF
`;
const ISSUE = `query($id: String!) { issue(id: $id) {
  identifier title url priority description updatedAt createdAt
  state { name type color } assignee { displayName } creator { displayName } project { name } cycle { number name }
  labels { nodes { name } } parent { identifier title }
  children { nodes { identifier title state { name type color } } }
  comments(first: 100) { nodes { body createdAt user { displayName } } } } }`;
// Asks Linear; returns the `data` of the answer or throws what went wrong ("nokey": no API key).
async function ask(query, variables = {}) {
  const r = await exec("sh", ["-c", FETCH, "sh", KEY_FILE, JSON.stringify({ query, variables })], { timeout: 30000 });
  if (r.code === 4) throw new Error("nokey");
  if (r.code !== 0) throw new Error((r.stderr || "curl failed").trim().slice(0, 200));
  const d = JSON.parse(r.stdout);
  if (d.errors?.length) throw new Error(String(d.errors[0].message).slice(0, 200));
  return d.data;
}
const ago = (iso) => {
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.round(m)}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
// The space of a ticket: named after it, or on a folder that ends with it.
const spaceOf = (id) => {
  const k = id.toLowerCase();
  return spaces().find((s) => s.name.toLowerCase().startsWith(k) || (s.folder ?? "").toLowerCase().endsWith(`/${k}`)) ?? null;
};
const browse = (url) => exec("open", [url]).catch(() => null);
const dot = (state) => div().flex_none().w(8).h(8).rounded(4).when(state.type === "started", (el) => el.bg(state.color))
  .when(state.type !== "started", (el) => el.border(1).border_color(state.color));
// Shows an issue in the focused tab's issue pane, splitting one in beside the focused pane if there is none.
function showIssue(id) {
  const f = focused(), tab = f?.tab;
  if (!tab) return;
  const here = panes().filter((p) => p.tab === tab), existing = here.find((p) => p.mod === MOD);
  const beside = here.find((p) => p.pane === f.pane) ?? here[0];
  if (!existing && !beside) return;
  setShared(OPEN, { tab, id, at: Date.now() });
  if (existing) run("pane.focus", { pane: existing.pane });
  else run("pane.split", { pane: beside.pane, direction: "right", mod: MOD, props: { tab, issue: id } });
}

const ORDER = { started: 0, unstarted: 1, triage: 2, backlog: 3 };
const PRIORITY = ["", "Urgent", "High", "Medium", "Low"];

export default class LinearIssues extends View {
  init(_props, cx) {
    // As a pane (props { tab, issue }): one issue in full. As the sidebar block: the list.
    this.tab = props()?.tab ?? null;
    if (this.tab) { this.id = props()?.issue ?? null; this.seen = shared(OPEN)?.tab === this.tab ? shared(OPEN).at : null; if (!checking()) cx.spawn((cx) => this.loadIssue(cx)); return; }
    this.issues = null;
    this.error = null;
    this.loading = false;
    if (checking()) return;
    cx.spawn(async (cx) => { for (;;) { await this.load(cx); await cx.sleep(EVERY_MS); } });
    cx.spawn(async (cx) => { for (;;) { const c = await nextCommand(); if (c === "refresh" || c?.name === "refresh") this.load(cx); } });
  }

  async load(cx) {
    if (this.loading) return;
    this.loading = true; cx.notify();
    try {
      const d = await ask(QUERY);
      this.error = null;
      this.issues = (d?.viewer?.assignedIssues?.nodes ?? [])
        .sort((a, b) => (ORDER[a.state.type] ?? 9) - (ORDER[b.state.type] ?? 9) || (a.priority || 9) - (b.priority || 9));
    } catch (e) { this.error = String(e?.message ?? e).slice(0, 200); if (this.error === "nokey") this.issues = null; }
    this.loading = false; cx.notify();
  }

  async loadIssue(cx) {
    const id = this.id;
    if (!id) return;
    this.loading = true; cx.notify();
    try { const d = await ask(ISSUE, { id }); if (this.id === id) { this.issue = d?.issue ?? null; this.error = this.issue ? null : `${id} was not found`; } }
    catch (e) { if (this.id === id) this.error = String(e?.message ?? e).slice(0, 200); }
    this.loading = false; cx.notify();
  }

  // The pane: one issue in full.
  renderIssue(cx) {
    const t = theme(), o = shared(OPEN);
    // Another issue was asked for in this tab. Begun in the draw, so it waits one step.
    if (o && o.tab === this.tab && o.at !== this.seen) {
      this.seen = o.at;
      if (o.id !== this.id) { this.id = o.id; this.issue = null; this.error = null; cx.spawn(async (cx) => { await cx.sleep(1); await this.loadIssue(cx); }); }
    }
    const p = this.issue, space = spaceOf(this.id ?? "");
    const button = (id, label, tip, act) => div().id(id).flex_none().h(22).px(7).flex().items_center().rounded(4).text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(act).child(label);
    const close = () => { const here = panes().filter((x) => x.tab === this.tab), me = here.find((x) => x.mod === MOD); if (me && here.length > 1) run("pane.close", { pane: me.pane }); };
    const head = h_flex().flex_none().h(32).px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.accent).child(this.id ?? "Linear"))
      .when(Boolean(p), (el) => el.child(dot(p.state)).child(div().flex_none().text_size(11.5).text_color(t.muted).child(p.state.name))
        .when(Boolean(PRIORITY[p.priority]), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`· ${PRIORITY[p.priority]}`))))
      .child(div().flex_1())
      .when(Boolean(space), (el) => el.child(button("to-space", "Go to space", `Show the ${space.name} space`, () => run("space.select", { id: space.id }))))
      .when(Boolean(p), (el) => el.child(button("to-linear", "Open in Linear ↗", "Open in the browser", () => browse(p.url))))
      .child(button("reload", this.loading ? "…" : "↻", "Refresh", (_e, cx) => this.loadIssue(cx)))
      .child(button("close", "✕", "Close this pane", close));
    const label = (text) => div().mt(18).mb(6).text_size(11).font_semibold().text_color(t.dim).child(text);
    const md = (id, text) => TextView.markdown(id, text).raw_html(false).selectable(true);
    const body = v_flex().id("issue-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(14).text_size(13).text_color(t.foreground)
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(this.error === "nokey" ? "No Linear API key" : this.error)))
      .when(!p && !this.error, (el) => el.child(div().text_size(12).text_color(t.dim).child("Loading…")))
      .when(Boolean(p), (el) => {
        const meta = [p.project?.name, p.cycle ? `Cycle ${p.cycle.name ?? p.cycle.number}` : null, ...(p.labels?.nodes ?? []).map((l) => l.name),
          p.assignee ? `Assigned to ${p.assignee.displayName}` : "Unassigned", `updated ${ago(p.updatedAt)}`].filter(Boolean).join("  ·  ");
        const kids = p.children?.nodes ?? [], comments = (p.comments?.nodes ?? []).slice().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
        const link = (q) => h_flex().id(`rel-${q.identifier}`).h(24).px(6).gap(7).items_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => showIssue(q.identifier)).when(Boolean(q.state), (el) => el.child(dot(q.state)))
          .child(div().flex_none().text_size(11).text_color(t.muted).child(q.identifier)).child(div().flex_1().min_w(0).truncate().text_size(12).child(q.title));
        return el
          .child(div().text_size(17).font_semibold().child(p.title))
          .child(div().mt(4).text_size(11.5).text_color(t.dim).child(meta))
          .when(Boolean(p.parent), (el) => el.child(label("PARENT")).child(link(p.parent)))
          .child(label("DESCRIPTION"))
          .child(p.description?.trim() ? md(`desc-${p.identifier}`, p.description) : div().text_size(12).text_color(t.dim).child("No description"))
          .when(kids.length > 0, (el) => el.child(label(`SUB-ISSUES (${kids.length})`)).children(kids.map(link)))
          .child(label(`COMMENTS (${comments.length})`))
          .children(comments.map((c, i) => v_flex().mb(10).p(10).rounded(6).bg(t.chrome)
            .child(div().mb(4).text_size(11).text_color(t.muted).child(`${c.user?.displayName ?? "Someone"}  ·  ${ago(c.createdAt)}`))
            .child(md(`comment-${p.identifier}-${i}`, c.body ?? ""))));
      });
    return v_flex().id("linear-issue").size_full().min_h(0).bg(t.background).child(head).child(body);
  }

  render(cx) {
    if (this.tab) return this.renderIssue(cx);
    const t = theme(), list = this.issues ?? [], folded = shared(FOLDED) ?? {};
    const open = browse;
    const note = (text) => div().px(14).py(6).text_size(11.5).text_color(t.dim).child(text);
    const row = (p) => {
      const space = spaceOf(p.identifier);
      const tip = `${p.state.name}${PRIORITY[p.priority] ? ` · ${PRIORITY[p.priority]}` : ""} · ${p.title}`;
      return h_flex().id(`issue-${p.identifier}`).h(26).flex_none().mx(4).px(6).gap(7).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(tip)
        .on_click(() => showIssue(p.identifier))
        .child(dot(p.state))
        .child(div().flex_none().text_size(11).text_color(space ? t.accent : t.muted).child(p.identifier))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(p.title))
        .child(div().id(`open-${p.identifier}`).flex_none().px(3).rounded(3).text_size(11).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Open in the browser")
          .on_click((_e, cx) => { cx?.stop_propagation?.(); open(p.url); }).child("↗"));
    };
    return v_flex().id("linear").size_full().min_h(0).bg(t.chrome)
      .child(h_flex().flex_none().h(28).px(14).gap(6).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_1().child(this.issues ? `Linear (${list.length})` : "Linear"))
        .child(div().id("linear-refresh").px(4).rounded(4).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Refresh").on_click((_e, cx) => this.load(cx)).child(this.loading ? "…" : "↻")))
      .child(v_flex().id("linear-list").flex_1().min_h(0).overflow_y_scrollbar()
        .when(this.error === "nokey", (el) => el.child(note("No API key: set LINEAR_API_KEY, or put the key in ~/.config/herdr-app/linear-api-key (chmod 600), then refresh.")))
        .when(Boolean(this.error) && this.error !== "nokey", (el) => el.child(div().px(10).py(4).text_size(11).text_color(t.ansi1).child(this.error)))
        .when(!this.error && this.issues && list.length === 0, (el) => el.child(note("Nothing assigned to you")))
        .children(this.groups(list).flatMap((g) => {
          const shut = Boolean(folded[g.name]);
          return [h_flex().id(`group-${g.name}`).flex_none().h(24).mt(6).mx(4).px(6).gap(6).items_center().rounded(5).cursor_pointer()
            .hover((s) => s.bg(t.hover)).tooltip(shut ? "Show these issues" : "Hide these issues")
            .on_click((_e, cx) => { setShared(FOLDED, { ...folded, [g.name]: !shut }); cx.notify(); })
            .child(div().flex_none().w(8).text_size(9).text_color(t.dim).child(shut ? "▸" : "▾"))
            .child(dot(g.state))
            .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.muted).child(g.name.toUpperCase()))
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(g.issues.length))),
            ...(shut ? [] : g.issues.map(row))];
        })));
  }

  // One group per workflow status, in the order of the board: In Progress, In Review, Todo, Triage, Backlog.
  // Teams name their statuses themselves, so the groups are the names Linear returns, not a fixed list.
  groups(list) {
    const by = new Map();
    for (const p of list) {
      const g = by.get(p.state.name) ?? { name: p.state.name, state: p.state, issues: [] };
      g.issues.push(p);
      by.set(p.state.name, g);
    }
    return [...by.values()].sort((a, b) => (ORDER[a.state.type] ?? 9) - (ORDER[b.state.type] ?? 9) || (a.state.position ?? 0) - (b.state.position ?? 0) || a.name.localeCompare(b.name));
  }
}
