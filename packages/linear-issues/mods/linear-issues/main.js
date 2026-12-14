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
// The pane also writes: a click on the issue's status lists the team's statuses, and a click on one
// moves the issue there; the box at the bottom adds a comment. The + in the list's header opens the
// pane as a form for a new issue (team, title, description, assigned to you unless unticked).
//
// The API key is a Linear personal key: $LINEAR_API_KEY from the user's environment, else the
// file ~/.config/herdr-app/linear-api-key (or ~/.config/orchestra/linear-api-key) holding the key alone. Only the shell below reads it:
// it goes to curl on stdin, never in a command line.
import { View, div } from "gpui-kit";
import { h_flex, v_flex, TextView, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { exec, run, spaces, panes, focused, props, shared, setShared, theme, appHome, nextCommand, checking } from "herdr";

const MOD = "linear-issues", OPEN = `${MOD}.open`, FOLDED = `${MOD}.folded`, TEAM = `${MOD}.team`;
// The id the pane is given to show the new-issue form instead of an issue.
const NEW = "new";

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
  id identifier title url priority description updatedAt createdAt
  team { key states { nodes { id name type color position } } }
  state { id name type color } assignee { displayName } creator { displayName } project { name } cycle { number name }
  labels { nodes { name } } parent { identifier title }
  children { nodes { identifier title state { name type color } } }
  comments(first: 100) { nodes { body createdAt user { displayName } } } } }`;
// Every team the API key can reach, and which of them you are a member of. Linear lets you file an issue
// in any team you can see, so all of them are offered, yours first.
const TEAMS = "{ viewer { id teams(first: 250) { nodes { id } } } teams(first: 250) { nodes { id key name retiredAt } } }";
const MOVE = "mutation($id: String!, $s: String!) { issueUpdate(id: $id, input: { stateId: $s }) { success } }";
const COMMENT = "mutation($i: String!, $b: String!) { commentCreate(input: { issueId: $i, body: $b }) { success } }";
const CREATE = "mutation($i: IssueCreateInput!) { issueCreate(input: $i) { success issue { identifier } } }";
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
    if (this.tab) {
      this.id = props()?.issue ?? null; this.seen = shared(OPEN)?.tab === this.tab ? shared(OPEN).at : null;
      this.busy = null; this.sendError = null; this.pickState = false;
      this.teams = null; this.viewer = null; this.team = shared(TEAM) ?? null; this.mine = true;
      this.comment = TextareaState.new({ placeholder: "Write a comment (Markdown)", rows: 3 });
      this.title = InputState.new({ placeholder: "Title" });
      this.desc = TextareaState.new({ placeholder: "Description (Markdown, optional)", rows: 10 });
      if (!checking()) cx.spawn((cx) => this.loadIssue(cx));
      return;
    }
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

  async loadTeams(cx) {
    this.loading = true; cx.notify();
    try {
      const d = await ask(TEAMS);
      this.viewer = d?.viewer?.id ?? null;
      const mine = new Set((d?.viewer?.teams?.nodes ?? []).map((x) => x.id));
      this.teams = (d?.teams?.nodes ?? []).filter((x) => !x.retiredAt).map((x) => ({ ...x, mine: mine.has(x.id) }))
        .sort((a, b) => (b.mine - a.mine) || a.key.localeCompare(b.key));
      if (!this.teams.some((x) => x.id === this.team)) this.team = this.teams.length === 1 ? this.teams[0].id : null;
      this.error = null;
    } catch (e) { this.error = String(e?.message ?? e).slice(0, 200); }
    this.loading = false; cx.notify();
  }

  // Changes something in Linear, then reads the issue again and has the list refresh. `work` throws on failure.
  async send(what, cx, work) {
    if (this.busy) return false;
    this.busy = what; this.sendError = null; cx.notify();
    try { await work(); }
    catch (e) { this.sendError = String(e?.message ?? e).slice(0, 200); this.busy = null; cx.notify(); return false; }
    this.busy = null;
    run(`${MOD}.refresh`);
    return true;
  }

  async move(state, cx) {
    const p = this.issue;
    this.pickState = false;
    if (!p || state.id === p.state.id) { cx.notify(); return; }
    if (await this.send("state", cx, async () => { const d = await ask(MOVE, { id: p.id, s: state.id }); if (!d?.issueUpdate?.success) throw new Error("Linear did not move the issue"); }))
      await this.loadIssue(cx);
  }

  async addComment(cx) {
    const p = this.issue, body = this.comment.value().trim();
    if (!p) return;
    if (!body) { this.sendError = "Write the comment first."; cx.notify(); return; }
    if (await this.send("comment", cx, async () => { const d = await ask(COMMENT, { i: p.id, b: body }); if (!d?.commentCreate?.success) throw new Error("Linear did not save the comment"); })) {
      this.comment.set_value("");
      await this.loadIssue(cx);
    }
  }

  async create(cx) {
    const title = this.title.value().trim(), description = this.desc.value().trim();
    if (!this.team) { this.sendError = "Pick a team."; cx.notify(); return; }
    if (!title) { this.sendError = "Give it a title."; cx.notify(); return; }
    let made = null;
    const ok = await this.send("create", cx, async () => {
      const d = await ask(CREATE, { i: { teamId: this.team, title, ...(description ? { description } : {}), ...(this.mine && this.viewer ? { assigneeId: this.viewer } : {}) } });
      made = d?.issueCreate?.issue?.identifier ?? null;
      if (!d?.issueCreate?.success || !made) throw new Error("Linear did not create the issue");
    });
    if (!ok) return;
    setShared(TEAM, this.team);
    this.title.set_value(""); this.desc.set_value("");
    setShared(OPEN, { tab: this.tab, id: made, at: Date.now() });      // show what was made, in this same pane
    cx.notify();
  }

  async loadIssue(cx) {
    const id = this.id;
    if (!id) return;
    if (id === NEW) return this.loadTeams(cx);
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
      if (o.id !== this.id) {
        this.id = o.id; this.issue = null; this.error = null; this.sendError = null; this.pickState = false;
        cx.spawn(async (cx) => { await cx.sleep(1); this.comment.set_value(""); await this.loadIssue(cx); });
      }
    }
    const fresh = this.id === NEW;
    const p = fresh ? null : this.issue, space = fresh ? null : spaceOf(this.id ?? "");
    const button = (id, label, tip, act) => div().id(id).flex_none().h(22).px(7).flex().items_center().rounded(4).text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(act).child(label);
    const close = () => { const here = panes().filter((x) => x.tab === this.tab), me = here.find((x) => x.mod === MOD); if (me && here.length > 1) run("pane.close", { pane: me.pane }); };
    const head = h_flex().flex_none().h(32).px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.accent).child(fresh ? "New issue" : this.id ?? "Linear"))
      .when(Boolean(p), (el) => el.child(h_flex().id("state").flex_none().h(22).px(6).gap(6).items_center().rounded(4).cursor_pointer()
          .when(this.pickState, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).tooltip("Move to another status")
          .on_click((_e, cx) => { this.pickState = !this.pickState; cx.notify(); })
          .child(dot(p.state)).child(div().text_size(11.5).text_color(t.muted).child(this.busy === "state" ? "Moving…" : p.state.name))
          .child(div().text_size(9).text_color(t.dim).child(this.pickState ? "▴" : "▾")))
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
    const field = (el) => el.w_full().px(8).py(6).rounded(5).border(1).border_color(t.input ?? t.border).bg(t.background).text_size(12.5).text_color(t.foreground);
    const solid = (id, text, tip, act, off) => div().id(id).flex_none().h(26).px(10).flex().items_center().rounded(5).border(1).border_color(off ? t.border : t.accent)
      .text_size(11.5).text_color(off ? t.dim : t.accent).when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(act)).tooltip(tip).child(text);
    const note = () => div().flex_1().min_w(0).truncate().text_size(11).text_color(this.sendError ? t.ansi1 : t.dim).child(this.sendError ?? "Saved to Linear as you.");

    // The form for a new issue.
    if (fresh) {
      const teams = this.teams ?? [];
      const form = v_flex().id("new-issue").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(14).gap(8).text_size(13).text_color(t.foreground)
        .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(this.error === "nokey" ? "No Linear API key" : this.error)))
        .when(!this.teams && !this.error, (el) => el.child(div().text_size(12).text_color(t.dim).child("Loading teams…")))
        .when(teams.length > 0, (el) => el
          .child(div().text_size(11).font_semibold().text_color(t.dim).child("TEAM"))
          .child(h_flex().flex_wrap().gap(6).children(teams.map((x) => div().id(`team-${x.key}`).flex_none().h(22).px(8).flex().items_center().rounded(4).border(1)
            .border_color(this.team === x.id ? t.accent : t.border).text_size(11.5).text_color(this.team === x.id ? t.accent : t.muted).cursor_pointer()
            .hover((s) => s.bg(t.hover)).tooltip(x.mine ? `${x.name} (your team)` : x.name).on_click((_e, cx) => { this.team = x.id; this.sendError = null; cx.notify(); })
            .child(x.mine ? `${x.key} ·` : x.key))))
          // A Linear API key can be limited to some teams when it is made: then only those are listed here.
          .child(div().text_size(11).text_color(t.dim).child(`${teams.length} team${teams.length === 1 ? "" : "s"} this API key can reach; yours are marked with a dot. `
            + "A team is missing? The key was made for selected teams: make one with access to all teams in Linear (Settings › Security & access) and put it in the key file."))
          .child(div().mt(8).text_size(11).font_semibold().text_color(t.dim).child("TITLE"))
          .child(field(Input.new(this.title).h(30)))
          .child(div().mt(8).text_size(11).font_semibold().text_color(t.dim).child("DESCRIPTION"))
          .child(field(Textarea.new(this.desc)))
          .child(h_flex().id("mine").mt(4).gap(8).items_center().cursor_pointer().on_click((_e, cx) => { this.mine = !this.mine; cx.notify(); })
            .child(div().size(14).rounded(3).border(1).border_color(this.mine ? t.accent : t.input ?? t.border).when(this.mine, (el) => el.bg(t.accent)))
            .child(div().text_size(12).text_color(t.muted).child("Assign to me")))
          .child(h_flex().mt(8).gap(8).items_center()
            .child(solid("create", this.busy === "create" ? "Creating…" : "Create issue", "Create this issue in Linear", (_e, cx) => this.create(cx), Boolean(this.busy)))
            .child(note())));
      return v_flex().id("linear-issue").size_full().min_h(0).bg(t.background).child(head).child(form);
    }

    // The statuses of the issue's team, in board order, shown after a click on the status in the head.
    const states = (p?.team?.states?.nodes ?? []).slice().sort((a, b) => (ORDER[a.type] ?? (a.type === "completed" ? 4 : 5)) - (ORDER[b.type] ?? (b.type === "completed" ? 4 : 5)) || a.position - b.position);
    const picker = h_flex().flex_none().flex_wrap().px(12).py(8).gap(6).border_b(1).border_color(t.border).bg(t.chrome)
      .children(states.map((x) => h_flex().id(`to-${x.id}`).flex_none().h(22).px(8).gap(6).items_center().rounded(4).border(1)
        .border_color(x.id === p.state.id ? t.accent : t.border).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(x.id === p.state.id ? "The current status" : `Move ${p.identifier} to ${x.name}`).on_click((_e, cx) => this.move(x, cx))
        .child(dot(x)).child(div().text_size(11.5).text_color(x.id === p.state.id ? t.foreground : t.muted).child(x.name))));
    const foot = v_flex().flex_none().px(12).py(8).gap(6).border_t(1).border_color(t.border).bg(t.chrome)
      .child(field(Textarea.new(this.comment)))
      .child(h_flex().gap(8).items_center()
        .child(solid("send-comment", this.busy === "comment" ? "Sending…" : "Comment", "Add this comment to the issue", (_e, cx) => this.addComment(cx), Boolean(this.busy)))
        .child(note()));
    return v_flex().id("linear-issue").size_full().min_h(0).bg(t.background).child(head)
      .when(Boolean(p) && this.pickState, (el) => el.child(picker)).child(body).when(Boolean(p), (el) => el.child(foot));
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
        .child(div().id("linear-new").px(5).rounded(4).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("New issue").on_click(() => showIssue(NEW)).child("+"))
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
