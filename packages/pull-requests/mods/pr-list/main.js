// Pull requests as a side panel, and one pull request in full as a pane.
//
// The panel (a child of the right side panel, next to Files, Git, Linear and Containers) lists the
// pull requests waiting on my review, my own open ones and my recently merged ones, each under a
// foldable header. It reads the lists `pr-feed` keeps in shared "squirrel.github" (fetched with
// `gh` every 5 minutes) and, like the old panel, shows only the repo of the space on screen unless
// "all repos" is on.
//
// A click on a row shows the pull request in a pane beside the focused pane (this same mod, split
// into the tab with props { tab, pr }): description, checks, changed files, the conversation and
// the review threads. One such pane a tab: the next one asked for (shared `pr-list.open`) replaces
// what it shows. From the pane you can comment, reply to a review thread, resolve it, and submit a
// review (comment, approve, request changes). Everything is sent with the `gh` CLI as you.
// Approve and Request changes ask for a second click. Comments on a new line of the diff are not
// here: "Diff" opens the whole change in nvim (Diffview), and "GitHub ↗" the page.
import { View, div } from "gpui-kit";
import { h_flex, v_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { exec, run, spaces, panes, focused, props, shared, setShared, theme, nextCommand, checking } from "herdr";

const MOD = "pr-list", OPEN = `${MOD}.open`, FOLDED = `${MOD}.folded`, ALL = `${MOD}.all`, GITHUB = "squirrel.github";

const DETAIL = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  id number title url state isDraft body createdAt updatedAt additions deletions changedFiles mergeable reviewDecision viewerDidAuthor
  baseRefName headRefName author { login }
  labels(first: 20) { nodes { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 60) { nodes { __typename
    ... on CheckRun { name conclusion status detailsUrl } ... on StatusContext { context state targetUrl } } } } } } }
  files(first: 100) { nodes { path additions deletions } }
  comments(first: 100) { nodes { author { login } body createdAt } }
  reviews(first: 100) { nodes { author { login } state body submittedAt } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { name } } } }
  reviewThreads(first: 100) { nodes { id isResolved isOutdated path line viewerCanReply viewerCanResolve viewerCanUnresolve
    comments(first: 50) { nodes { author { login } body createdAt diffHunk } } } }
} } }`;
const REPLY = "mutation($t: ID!, $b: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $t, body: $b }) { comment { id } } }";
const RESOLVE = "mutation($t: ID!) { resolveReviewThread(input: { threadId: $t }) { thread { id } } }";
const UNRESOLVE = "mutation($t: ID!) { unresolveReviewThread(input: { threadId: $t }) { thread { id } } }";
// The text goes to gh on stdin, never through a shell word. $1 url, $2 text, $3 the review flag.
const COMMENT = 'printf %s "$2" | gh pr comment "$1" --body-file -';
const REVIEW = 'if [ -n "$2" ]; then printf %s "$2" | gh pr review "$1" "$3" --body-file -; else gh pr review "$1" "$3"; fi';
// The whole change in nvim's Diffview, from the local checkout of the repo; without one, the plain diff.
const DIFF = `
url=$1; num=\${url##*/pull/}; num=\${num%%[!0-9]*}
repo=\${url%/pull/*}; repo=\${repo##*/}
dir=$2
if [ -n "$dir" ] && git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 &&
   base=$(gh pr view "$url" --json baseRefName -q .baseRefName) &&
   git -C "$dir" fetch -q origin "$base" && b=$(git -C "$dir" rev-parse FETCH_HEAD) &&
   git -C "$dir" fetch -q origin "pull/$num/head" && h=$(git -C "$dir" rev-parse FETCH_HEAD); then
  cd "$dir" && nvim -c "DiffviewOpen $b...$h"
else
  echo "No local checkout of $repo to open in nvim: this is the plain diff."
  gh pr diff "$url" --color always | less -R
fi
exec hc kill "$HC_TERMINAL_ID"
`;

const fail = (r, what) => new Error(((r.stderr || r.stdout || what).trim().split("\n").filter((l) => l && !l.startsWith("*")).pop() ?? what).slice(0, 240));
async function gql(query, vars) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  const r = await exec("gh", args, { timeout: 60000 });
  if (r.code !== 0) throw fail(r, "gh failed");
  const d = JSON.parse(r.stdout);
  if (d.errors?.length) throw new Error(String(d.errors[0].message).slice(0, 240));
  return d.data;
}
const parse = (url) => { const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url ?? ""); return m ? { owner: m[1], name: m[2], number: Number(m[3]) } : null; };
const ago = (iso) => {
  const m = Math.max(0, (Date.now() - (typeof iso === "number" ? iso : Date.parse(iso))) / 60000);
  return m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const browse = (url) => exec("open", [url]).catch(() => null);
// GitHub's templates leave <!-- notes --> in the text; Markdown here shows HTML as text, so drop them.
const clean = (text) => (text ?? "").replace(/<!--[\s\S]*?-->/g, "").trim();
const short = (repo) => (repo ?? "").split("/").pop();

// Shows a pull request in the focused tab's PR pane, splitting one in beside the focused pane if there is none.
function showPr(url) {
  const f = focused(), tab = f?.tab;
  if (!tab) return;
  const here = panes().filter((p) => p.tab === tab), existing = here.find((p) => p.mod === MOD);
  const beside = here.find((p) => p.pane === f.pane) ?? here[0];
  if (!existing && !beside) return;
  setShared(OPEN, { tab, url, at: Date.now() });
  if (existing) run("pane.focus", { pane: existing.pane });
  else run("pane.split", { pane: beside.pane, direction: "right", mod: MOD, props: { tab, pr: url } });
}

export default class PrList extends View {
  init(_props, cx) {
    // As a pane (props { tab, pr }): one pull request in full. As the side panel: the lists.
    this.tab = props()?.tab ?? null;
    if (this.tab) {
      this.url = props()?.pr ?? null;
      this.seen = shared(OPEN)?.tab === this.tab ? shared(OPEN).at : null;
      this.pr = null; this.error = null; this.loading = false;
      this.busy = null; this.sendError = null; this.confirm = null; this.reply = null; this.showResolved = false; this.showFiles = false;
      this.text = TextareaState.new({ placeholder: "Write a comment, or the summary of your review (Markdown)", rows: 4 });
      this.text.on("change", (_e, cx) => { if (this.confirm || this.sendError) { this.confirm = null; this.sendError = null; cx.notify(); } });
      if (!checking()) cx.spawn((cx) => this.load(cx));
      return;
    }
    this.repos = {};
    if (checking()) return;
    // The repo of each space's folder ("owner/name", or null when it is not a GitHub checkout), asked once.
    cx.spawn(async (cx) => {
      for (;;) {
        for (const s of spaces()) {
          if (!s.folder || s.machine || s.folder in this.repos) continue;
          const r = await exec("git", ["-C", s.folder, "remote", "get-url", "origin"], { timeout: 5000 }).catch(() => null);
          const m = r?.code === 0 ? /github\.com[:/]([^/]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(r.stdout) : null;
          this.repos[s.folder] = m ? m[1] : null;
          cx.notify();
        }
        await cx.sleep(15000);
      }
    });
    cx.spawn(async (cx) => { for (;;) { await cx.sleep(60000); cx.notify(); } });      // keeps "updated … ago" moving
    cx.spawn(async () => { for (;;) { const c = await nextCommand(); if (c === "refresh" || c?.name === "refresh") run("pr-feed.gh_refresh"); } });
  }

  // ---------------------------------------------------------------- the pane: one pull request

  async load(cx) {
    const url = this.url, at = parse(url);
    if (!at) { this.error = "Not a pull request link"; cx.notify(); return; }
    this.loading = true; cx.notify();
    try {
      const d = await gql(DETAIL, at);
      if (this.url === url) { this.pr = d?.repository?.pullRequest ?? null; this.error = this.pr ? null : "The pull request was not found"; }
    } catch (e) { if (this.url === url) this.error = String(e?.message ?? e).slice(0, 240); }
    this.loading = false; cx.notify();
  }

  // Sends something to GitHub, then reads the pull request again. `work` returns nothing or throws.
  async send(what, cx, work) {
    if (this.busy) return;
    this.busy = what; this.sendError = null; this.confirm = null; cx.notify();
    try { await work(); }
    catch (e) { this.sendError = String(e?.message ?? e).slice(0, 240); this.busy = null; cx.notify(); return false; }
    this.busy = null;
    await this.load(cx);
    return true;
  }

  async post(kind, cx) {
    const body = this.text.value().trim(), url = this.url;
    if (kind === "comment" && !body) { this.sendError = "Write the comment first."; cx.notify(); return; }
    if (kind === "request-changes" && !body) { this.sendError = "Say what should change: GitHub needs text for this."; cx.notify(); return; }
    if (kind !== "comment" && this.confirm !== kind) { this.confirm = kind; this.sendError = null; cx.notify(); return; }
    const ok = await this.send(kind, cx, async () => {
      const r = kind === "comment" ? await exec("sh", ["-c", COMMENT, "sh", url, body], { timeout: 60000 })
        : await exec("sh", ["-c", REVIEW, "sh", url, body, `--${kind}`], { timeout: 60000 });
      if (r.code !== 0) throw fail(r, "gh failed");
    });
    if (ok) { this.text.set_value(""); cx.notify(); }
  }

  async postReply(cx) {
    const r = this.reply, body = r?.state.value().trim();
    if (!r || !body) return;
    const ok = await this.send(`reply-${r.id}`, cx, () => gql(REPLY, { t: r.id, b: body }));
    if (ok) { this.reply = null; cx.notify(); }
  }

  openDiff() {
    const at = parse(this.url), repo = at ? `${at.owner}/${at.name}`.toLowerCase() : "";
    // The repo's own space first: a ticket's worktree would also do, but its checkout may be mid-change.
    const all = spaces().filter((s) => s.folder && !s.machine);
    const dir = all.find((s) => s.folder.toLowerCase().endsWith(`/${at?.name.toLowerCase()}`))?.folder ?? "";
    const space = spaces().find((s) => s.active);
    run("tab.new", { name: `diff #${at?.number ?? ""} ${short(repo)}`, ...(space ? { space: space.id } : {}), focus: true, argv: ["sh", "-c", DIFF, "sh", this.url, dir] });
  }

  renderPr(cx) {
    const t = theme(), o = shared(OPEN);
    // Another pull request was asked for in this tab. Begun in the draw, so it waits one step.
    if (o && o.tab === this.tab && o.at !== this.seen) {
      this.seen = o.at;
      if (o.url !== this.url) {
        this.url = o.url; this.pr = null; this.error = null; this.reply = null; this.confirm = null; this.sendError = null;
        cx.spawn(async (cx) => { await cx.sleep(1); this.text.set_value(""); await this.load(cx); });
      }
    }
    const p = this.pr, at = parse(this.url);
    const green = t.ansi2, yellow = t.ansi3, red = t.ansi1, purple = t.ansi5;
    const button = (id, label, tip, act, color = t.muted) => div().id(id).flex_none().h(22).px(7).flex().items_center().rounded(4).text_size(11).text_color(color).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(act).child(label);
    const solid = (id, label, tip, color, act, off) => div().id(id).flex_none().h(26).px(10).flex().items_center().rounded(5).border(1).border_color(off ? t.border : color)
      .text_size(11.5).text_color(off ? t.dim : color).when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(act)).tooltip(tip).child(label);
    const chip = (label, color) => div().flex_none().h(18).px(6).flex().items_center().rounded(4).border(1).border_color(color).text_size(10.5).text_color(color).child(label);
    const close = () => { const here = panes().filter((x) => x.tab === this.tab), me = here.find((x) => x.mod === MOD); if (me && here.length > 1) run("pane.close", { pane: me.pane }); };
    const state = !p ? null : p.state === "MERGED" ? chip("Merged", purple) : p.state === "CLOSED" ? chip("Closed", red) : p.isDraft ? chip("Draft", t.dim) : chip("Open", green);
    const decision = !p || p.state !== "OPEN" ? null : p.reviewDecision === "APPROVED" ? chip("Approved", green)
      : p.reviewDecision === "CHANGES_REQUESTED" ? chip("Changes requested", red) : p.reviewDecision === "REVIEW_REQUIRED" ? chip("Review required", yellow) : null;
    const roll = p?.commits?.nodes?.[0]?.commit?.statusCheckRollup ?? null;
    const ciColor = (s) => ({ SUCCESS: green, NEUTRAL: t.dim, SKIPPED: t.dim, PENDING: yellow, EXPECTED: yellow, IN_PROGRESS: yellow, QUEUED: yellow })[s] ?? (s ? red : t.dim);

    const head = h_flex().flex_none().h(32).px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12).font_semibold().text_color(t.accent).child(at ? `${at.name} #${at.number}` : "Pull request"))
      .when(Boolean(state), (el) => el.child(state))
      .when(Boolean(decision), (el) => el.child(decision))
      .when(Boolean(roll), (el) => el.child(chip({ SUCCESS: "Checks passed", PENDING: "Checks running", EXPECTED: "Checks running" }[roll.state] ?? "Checks failed", ciColor(roll.state))))
      .child(div().flex_1())
      .child(button("diff", "Diff", "The whole change in nvim (Diffview), in a new tab", () => this.openDiff()))
      .child(button("to-github", "GitHub ↗", "Open in the browser", () => browse(this.url)))
      .child(button("reload", this.loading ? "…" : "↻", "Refresh", (_e, cx) => this.load(cx)))
      .child(button("close", "✕", "Close this pane", close));

    const label = (text) => div().mt(18).mb(6).text_size(11).font_semibold().text_color(t.dim).child(text);
    const md = (id, text) => TextView.markdown(id, text).raw_html(false).selectable(true);
    const card = (who, when, tag, tagColor, child) => v_flex().mb(10).p(10).rounded(6).bg(t.chrome)
      .child(h_flex().mb(4).gap(6).items_center().text_size(11).text_color(t.muted)
        .child(div().child(`${who ?? "Someone"}  ·  ${when ? `${ago(when)} ago` : ""}`))
        .when(Boolean(tag), (el) => el.child(div().text_color(tagColor).font_semibold().child(tag))))
      .when(Boolean(child), (el) => el.child(child));
    const fold = (id, on, text, act) => h_flex().id(id).mt(18).mb(6).gap(6).items_center().cursor_pointer().text_size(11).font_semibold().text_color(t.dim)
      .hover((s) => s.text_color(t.foreground)).on_click(act).child(div().w(8).text_size(9).child(on ? "▾" : "▸")).child(text);

    const body = v_flex().id("pr-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(14).text_size(13).text_color(t.foreground)
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(red).child(this.error)))
      .when(!p && !this.error, (el) => el.child(div().text_size(12).text_color(t.dim).child("Loading…")))
      .when(Boolean(p), (el) => {
        const waiting = (p.reviewRequests?.nodes ?? []).map((r) => r.requestedReviewer?.login ?? r.requestedReviewer?.name).filter(Boolean);
        const meta = [`${p.author?.login ?? "someone"} wants to merge ${p.headRefName} into ${p.baseRefName}`, `+${p.additions} −${p.deletions} in ${p.changedFiles} file${p.changedFiles === 1 ? "" : "s"}`,
          p.mergeable === "CONFLICTING" ? "has conflicts" : null, ...(p.labels?.nodes ?? []).map((l) => l.name),
          waiting.length ? `waiting on ${waiting.join(", ")}` : null, `updated ${ago(p.updatedAt)} ago`].filter(Boolean).join("  ·  ");
        const checks = (roll?.contexts?.nodes ?? []).map((c) => c.__typename === "CheckRun"
          ? { name: c.name, state: c.status === "COMPLETED" ? c.conclusion : c.status, url: c.detailsUrl }
          : { name: c.context, state: c.state, url: c.targetUrl });
        const failed = checks.filter((c) => ciColor(c.state) === red);
        const files = p.files?.nodes ?? [];
        const REVIEWED = { APPROVED: ["approved", green], CHANGES_REQUESTED: ["requested changes", red], COMMENTED: ["reviewed", t.muted], DISMISSED: ["review dismissed", t.dim] };
        // The conversation: plain comments and submitted reviews, oldest first. A review with no text and no verdict is only its threads.
        const talk = [
          ...(p.comments?.nodes ?? []).map((c) => ({ at: c.createdAt, who: c.author?.login, body: c.body })),
          ...(p.reviews?.nodes ?? []).filter((r) => r.state !== "PENDING" && (r.body?.trim() || r.state !== "COMMENTED"))
            .map((r) => ({ at: r.submittedAt, who: r.author?.login, body: r.body, tag: REVIEWED[r.state]?.[0], color: REVIEWED[r.state]?.[1] })),
        ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        const threads = p.reviewThreads?.nodes ?? [], open = threads.filter((x) => !x.isResolved), done = threads.filter((x) => x.isResolved);
        const thread = (x, i) => {
          const first = x.comments?.nodes?.[0], hunk = (first?.diffHunk ?? "").split("\n").slice(-6).join("\n");
          const replying = this.reply?.id === x.id, sending = this.busy === `reply-${x.id}` || this.busy === `resolve-${x.id}`;
          return v_flex().mb(12).rounded(6).border(1).border_color(t.border)
            .child(h_flex().px(10).h(26).gap(8).items_center().bg(t.chrome).text_size(11).text_color(t.muted)
              .child(div().flex_1().min_w(0).truncate().child(`${x.path}${x.line ? `:${x.line}` : ""}`))
              .when(x.isOutdated, (el) => el.child(div().text_color(t.dim).child("outdated")))
              .when(x.isResolved, (el) => el.child(div().text_color(green).child("resolved"))))
            .when(Boolean(hunk), (el) => el.child(div().px(10).pt(6).child(md(`hunk-${x.id}`, "```diff\n" + hunk + "\n```"))))
            .children((x.comments?.nodes ?? []).map((c, j) => v_flex().px(10).py(6)
              .child(div().mb(2).text_size(11).text_color(t.muted).child(`${c.author?.login ?? "Someone"}  ·  ${ago(c.createdAt)} ago`))
              .child(md(`thread-${x.id}-${j}`, clean(c.body)))))
            .when(replying, (el) => el.child(div().px(10).pb(4).child(Textarea.new(this.reply.state).w_full().px(8).py(6).rounded(5).border(1).border_color(t.input ?? t.border).bg(t.background).text_size(12.5).text_color(t.foreground))))
            .child(h_flex().px(6).pb(6).gap(4).items_center()
              .when(replying, (el) => el
                .child(button(`send-${i}`, sending ? "Sending…" : "Send reply", "Post this reply on GitHub", (_e, cx) => this.postReply(cx), t.accent))
                .child(button(`cancel-${i}`, "Cancel", "Discard the reply", (_e, cx) => { this.reply = null; cx.notify(); })))
              .when(!replying && x.viewerCanReply, (el) => el.child(button(`reply-${i}`, "Reply", "Reply in this thread", (_e, cx) => {
                const s = TextareaState.new({ placeholder: "Reply (Markdown)", rows: 3 });
                this.reply = { id: x.id, state: s }; s.focus(); cx.notify();
              })))
              .when(!replying && !x.isResolved && x.viewerCanResolve, (el) => el.child(button(`resolve-${i}`, sending ? "…" : "Resolve", "Mark this thread resolved",
                (_e, cx) => this.send(`resolve-${x.id}`, cx, () => gql(RESOLVE, { t: x.id })))))
              .when(!replying && x.isResolved && x.viewerCanUnresolve, (el) => el.child(button(`unresolve-${i}`, sending ? "…" : "Unresolve", "Open this thread again",
                (_e, cx) => this.send(`resolve-${x.id}`, cx, () => gql(UNRESOLVE, { t: x.id }))))));
        };
        return el
          .child(div().text_size(17).font_semibold().child(p.title))
          .child(div().mt(4).text_size(11.5).text_color(t.dim).child(meta))
          .child(label("DESCRIPTION"))
          .child(clean(p.body) ? md(`desc-${p.number}`, clean(p.body)) : div().text_size(12).text_color(t.dim).child("No description"))
          .when(checks.length > 0, (el) => el.child(label(`CHECKS (${checks.length - failed.length}/${checks.length} passing)`))
            .children(checks.map((c, i) => h_flex().id(`check-${i}`).h(22).px(6).gap(8).items_center().rounded(4)
              .when(Boolean(c.url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open this check in the browser").on_click(() => browse(c.url)))
              .child(div().flex_none().w(8).h(8).rounded(4).bg(ciColor(c.state)))
              .child(div().flex_1().min_w(0).truncate().text_size(12).child(c.name ?? "check"))
              .child(div().flex_none().text_size(11).text_color(t.dim).child(String(c.state ?? "").toLowerCase().replace(/_/g, " "))))))
          .child(fold("files-fold", this.showFiles, `FILES (${p.changedFiles})`, (_e, cx) => { this.showFiles = !this.showFiles; cx.notify(); }))
          .when(this.showFiles, (el) => el.children(files.map((f) => h_flex().h(20).px(6).gap(8).items_center().text_size(12)
              .child(div().flex_1().min_w(0).truncate().child(f.path))
              .child(div().flex_none().text_size(11).text_color(green).child(`+${f.additions}`))
              .child(div().flex_none().text_size(11).text_color(red).child(`−${f.deletions}`))))
            .when(p.changedFiles > files.length, (el) => el.child(div().px(6).text_size(11).text_color(t.dim).child(`and ${p.changedFiles - files.length} more`))))
          .child(label(`CONVERSATION (${talk.length})`))
          .when(talk.length === 0, (el) => el.child(div().text_size(12).text_color(t.dim).child("Nothing yet")))
          .children(talk.map((c, i) => card(c.who, c.at, c.tag, c.color, clean(c.body) ? md(`talk-${p.number}-${i}`, clean(c.body)) : null)))
          .when(open.length > 0, (el) => el.child(label(`OPEN REVIEW THREADS (${open.length})`)).children(open.map(thread)))
          .when(done.length > 0, (el) => el
            .child(fold("resolved-fold", this.showResolved, `RESOLVED THREADS (${done.length})`, (_e, cx) => { this.showResolved = !this.showResolved; cx.notify(); }))
            .when(this.showResolved, (el) => el.children(done.map((x, i) => thread(x, open.length + i)))));
      });

    // The box at the bottom: one text, sent as a comment or as the summary of a review.
    const canReview = Boolean(p) && p.state === "OPEN" && !p.viewerDidAuthor;
    const sending = (kind, idle) => this.busy === kind ? "Sending…" : this.confirm === kind ? `${idle}: click again to send` : idle;
    const foot = v_flex().flex_none().px(12).py(8).gap(6).border_t(1).border_color(t.border).bg(t.chrome)
      .child(Textarea.new(this.text).w_full().px(8).py(6).rounded(5).border(1).border_color(t.input ?? t.border).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(h_flex().gap(6).items_center()
        .child(solid("send-comment", sending("comment", "Comment"), "Post the text as a comment on the pull request", t.foreground, (_e, cx) => this.post("comment", cx), Boolean(this.busy)))
        .when(canReview, (el) => el
          .child(solid("send-approve", sending("approve", "Approve"), "Submit an approving review; the text, if any, is its summary", green, (_e, cx) => this.post("approve", cx), Boolean(this.busy)))
          .child(solid("send-changes", sending("request-changes", "Request changes"), "Submit a review that asks for changes; needs text", red, (_e, cx) => this.post("request-changes", cx), Boolean(this.busy))))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.sendError ? red : t.dim)
          .child(this.sendError ?? (p?.viewerDidAuthor ? "Your own pull request: you can comment, not review." : p && p.state !== "OPEN" ? "This pull request is no longer open." : "Sent to GitHub as you."))));

    return v_flex().id("pr-pane").size_full().min_h(0).bg(t.background).child(head).child(body).when(Boolean(p), (el) => el.child(foot));
  }

  // ---------------------------------------------------------------- the side panel: the lists

  render(cx) {
    if (this.tab) return this.renderPr(cx);
    const t = theme(), all = shared(GITHUB) ?? {}, folded = shared(FOLDED) ?? { merged: true }, everywhere = Boolean(shared(ALL));
    const here = this.repos[spaces().find((x) => x.active)?.folder] ?? null, repo = everywhere ? null : here;
    const only = (list) => (list ?? []).filter((p) => !repo || p.repo?.toLowerCase() === repo.toLowerCase());
    const green = t.ansi2, yellow = t.ansi3, red = t.ansi1;
    const ci = (p) => ({ SUCCESS: green, PENDING: yellow, EXPECTED: yellow, FAILURE: red, ERROR: red })[p.ci] ?? t.dim;
    const verdict = (p) => p.draft ? ["Draft", t.dim] : p.review === "APPROVED" ? ["Approved", green] : p.review === "CHANGES_REQUESTED" ? ["Changes requested", red]
      : p.mergedAt ? ["Merged", t.ansi5] : ["Needs review", yellow];
    const row = (p, kind) => {
      const [word, color] = verdict(p);
      const sub = [repo ? null : short(p.repo), kind === "review" ? p.author : null, p.additions != null ? `+${p.additions} −${p.deletions}` : null,
        `${ago(p.mergedAt ?? p.updated ?? p.created)} ago`].filter(Boolean).join("  ·  ");
      return h_flex().id(`pr-${kind}-${p.url}`).flex_none().h(40).mx(4).px(6).gap(8).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`${p.title} · ${p.ci ? `CI ${String(p.ci).toLowerCase()}` : "no CI"}`)
        .on_click(() => showPr(p.url))
        .child(div().flex_none().w(8).h(8).rounded(4).bg(ci(p)))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_none().text_size(11).text_color(t.accent).child(`#${p.number}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(p.draft ? t.muted : t.foreground).child(p.title)))
          .child(h_flex().gap(6).items_center().text_size(10.5)
            .child(div().flex_none().text_color(color).child(word))
            .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(sub))))
        .child(div().id(`open-${kind}-${p.url}`).flex_none().px(3).rounded(3).text_size(11).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Open in the browser")
          .on_click((_e, cx) => { cx?.stop_propagation?.(); browse(p.url); }).child("↗"));
    };
    const section = (key, title, list, kind, empty) => {
      const shut = Boolean(folded[key]);
      return [h_flex().id(`sec-${key}`).flex_none().h(24).mt(6).mx(4).px(6).gap(6).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { setShared(FOLDED, { ...folded, [key]: !shut }); cx.notify(); })
        .child(div().flex_none().w(8).text_size(9).text_color(t.dim).child(shut ? "▸" : "▾"))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.muted).child(title.toUpperCase()))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(list.length))),
        ...(shut ? [] : list.length ? list.map((p) => row(p, kind)) : [div().px(22).py(4).text_size(11.5).text_color(t.dim).child(empty)])];
    };
    const newest = (a, b) => Date.parse(b.mergedAt ?? b.updated ?? b.created) - Date.parse(a.mergedAt ?? a.updated ?? a.created);
    const reviews = only(all.prs).sort((a, b) => (a.draft - b.draft) || newest(a, b)), mine = only(all.mine).sort(newest), merged = only(all.merged).sort(newest);
    const small = (id, label, tip, act) => div().id(id).flex_none().px(5).h(20).flex().items_center().rounded(4).text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(act).child(label);
    return v_flex().id("pr-list").size_full().min_h(0).bg(t.background)
      .child(h_flex().flex_none().h(36).px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child("Pull requests"))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(all.loading ? "refreshing…" : all.at ? `${ago(all.at)} ago` : "loading…"))
        .when(Boolean(here), (el) => el.child(small("scope", everywhere ? "all repos" : short(here), everywhere ? `Show only ${short(here)}` : "Show every repo", (_e, cx) => { setShared(ALL, !everywhere); cx.notify(); })))
        .child(small("refresh", "↻", "Fetch the lists from GitHub now", () => run("pr-feed.gh_refresh"))))
      .child(v_flex().id("pr-rows").flex_1().min_h(0).overflow_y_scrollbar().pb(8)
        .when(Boolean(all.error), (el) => el.child(div().px(12).py(6).text_size(11).text_color(red).child(String(all.error))))
        .children(section("review", "Needs my review", reviews, "review", "Nothing is waiting on you"))
        .children(section("mine", "My pull requests", mine, "mine", "You have none open"))
        .children(section("merged", `Merged, last ${all.mergedDays ?? 14} days`, merged, "merged", "Nothing merged")));
  }
}
