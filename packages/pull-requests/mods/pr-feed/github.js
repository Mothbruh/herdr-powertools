// Fetches the PRs Dopamine Squirrel shows, with the gh CLI, across every repo the gh login can see.
import { shared, setShared, exec, appHome } from "herdr";
import { squirrelSettings } from "./settings.js";
// Tags another mod may have left on pull requests; read here, never written.
const AI_TRIAGE = "squirrel.ai-triage";

const mergedDays = () => squirrelSettings().mergedDays;
// Cuts text without splitting an emoji: Herdr can't store half of one, and setShared throws on it.
const clip = (s, n) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
const mergedSince = () => new Date(Date.now() - mergedDays() * 864e5).toISOString().slice(0, 10);

// My teams' names and my teammates' logins, in the orgs the PRs come from. GitHub is asked once a day for
// every org, so callers asking about different orgs share the answer.
let teamCache = null;
async function myTeams(me, orgs) {
  if (!teamCache || Date.now() - teamCache.at > 864e5) {
    const d = await ghGraphql(`query { viewer { organizations(first: 20) { nodes { login teams(first: 20, userLogins: ["${me}"]) { nodes { name members(first: 100) { nodes { login } } } } } } } }`).catch(() => null);
    if (d) teamCache = { at: Date.now(), orgs: d.viewer.organizations.nodes };
  }
  const teams = (teamCache?.orgs ?? []).filter((o) => orgs.has(o.login)).flatMap((o) => o.teams.nodes);
  return { names: new Set(teams.map((t) => t.name)), mates: new Set(teams.flatMap((t) => t.members.nodes.map((m) => m.login)).filter((l) => l !== me)) };
}

// PRs waiting on my review (directly or through a team), fetched every 5 minutes into
// shared "squirrel.github" for the GitHub view in squirrel-panel and the count badge here.
export const GH_EVERY_MS = 5 * 60 * 1000;
const PR_FIELDS = `number title url isDraft createdAt updatedAt additions deletions reviewDecision baseRefName headRefName
      repository { nameWithOwner defaultBranchRef { name } } author { login }
      commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state } } } }
      reviews(last: 50) { nodes { author { __typename login } state submittedAt bodyText url } }
      comments(last: 30) { nodes { author { __typename login } createdAt bodyText url } }
      timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) { nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { ... on User { login } ... on Team { name } } } } }
      reviewThreads(first: 100) { nodes { isResolved } }
      reviewRequests(first: 30) { nodes { asCodeOwner requestedReviewer { __typename ... on User { login } ... on Team { name } } } }`;
// Three small queries instead of one big one: the combined query took ~10s, GitHub's GraphQL limit, and failed with 502s.
// What My PRs reads for each PR: the shared fields, Trunk's sticky comment and unresolved threads.
const MINE_FIELDS = () => `${PR_FIELDS} trunk: comments(first: 10) { nodes { author { login } body updatedAt } }
      threads: reviewThreads(first: 50) { nodes { isResolved path comments(first: 1) { nodes { author { __typename login } createdAt bodyText url } } } }`;
const SKIPPED_FIELDS = `number title url createdAt mergedAt additions deletions repository { nameWithOwner } author { login } mergedBy { login }
      reviews(last: 20) { nodes { author { __typename login } state submittedAt bodyText url } }
      comments(last: 15) { nodes { author { login } createdAt bodyText url } }
      timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) { nodes { ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } ... on Team { name } } } } }`;
const GH_QUERIES = {
  // Paged (ghPages): 100 of these with every field in one query times out with 502s.
  reviews: (after) => `query { viewer { login } list: search(query: "is:pr is:open archived:false review-requested:@me", type: ISSUE, first: 20${after ? `, after: "${after}"` : ""}) {
    issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${PR_FIELDS} } } } }`,
  // GitHub drops my request (and my team's) as soon as I review at all. A PR that asked me or my team stays
  // on my list until I approve it; fetchGh picks those out of the PRs I've reviewed.
  reviewed: (after) => `query { viewer { login } list: search(query: "is:pr is:open archived:false reviewed-by:@me -author:@me", type: ISSUE, first: 20${after ? `, after: "${after}"` : ""}) {
    issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${PR_FIELDS} } } } }`,
  mine: (after) => `query { viewer { login } list: search(query: "is:pr is:open archived:false author:@me", type: ISSUE, first: 20${after ? `, after: "${after}"` : ""}) {
    issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${MINE_FIELDS()} } } } }`,
  merged: () => `query { viewer { login } list: search(query: "is:pr is:merged author:@me merged:>=${new Date(Date.now() - mergedDays() * 864e5).toISOString().slice(0, 10)}", type: ISSUE, first: 30) {
    issueCount nodes { ... on PullRequest { number title url createdAt mergedAt additions deletions repository { nameWithOwner } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } } }`,
  // Merged while still waiting on me or one of my teams: GitHub drops a request once I (or, for a team, a
  // teammate) review, so these landed without any of us. Teammate-reviewed ones are added in fetchGh.
  // 25 a page: these fields make a big page time out.
  skipped: (after) => `query { viewer { login } list: search(query: "is:pr is:merged -author:@me review-requested:@me merged:>=${mergedSince()}", type: ISSUE, first: 25${after ? `, after: "${after}"` : ""}) {
    issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${SKIPPED_FIELDS} } } } }`,
};

// GitHub's 502/504s and cut-off replies are transient: try up to three times with a short pause.
async function ghGraphql(query) {
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await exec("/bin/sleep", [String(2 * attempt)]).catch(() => null);
    const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
    if (r.code === 0) {
      try { return JSON.parse(r.stdout).data; } catch { last = "GitHub sent back a cut-off reply"; continue; }
    }
    last = r.stderr.split("\n").filter((l) => l && !l.startsWith("*")).pop() || `gh exited ${r.code}`;
    if (!/50[234]|timeout|timed out|EOF|connection|unexpected end of JSON/i.test(last)) break;
  }
  throw new Error(last);
}

// Every page of a paged query, up to `max` pages, joined into one list. A failed page fails the whole list.
async function ghPages(build, max) {
  const first = await ghGraphql(build());
  for (let page = first.list, n = 1; page.pageInfo?.hasNextPage && n < max; n++) {
    const more = await ghGraphql(build(page.pageInfo.endCursor));
    first.list.nodes.push(...more.list.nodes);
    page = more.list;
  }
  return first;
}

// Drops <!-- … --> blocks. An unclosed one drops the rest, so no partial marker is left behind.
// Repeats until nothing changes, since removing one block can join two halves into a new marker.
function withoutComments(body) {
  for (;;) {
    let out = "", i = 0;
    for (;;) {
      const start = body.indexOf("<!--", i);
      if (start < 0) { out += body.slice(i); break; }
      out += body.slice(i, start);
      const end = body.indexOf("-->", start + 4);
      if (end < 0) break;
      i = end + 3;
    }
    if (out === body) return out;
    body = out;
  }
}

// Trunk's merge-queue bot keeps one comment per PR up to date; its first line is the queue state.
function trunkState(n) {
  const c = (n.trunk?.nodes ?? []).find((x) => x.author?.login === "trunk-io");
  if (!c) return null;
  const text = withoutComments(c.body).trim();
  const first = text.split("\n")[0].replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
  const state = /managed by Trunk/.test(first) ? "none"
    : /Merged successfully/i.test(first) ? "merged"
    : /Running tests/i.test(first) ? "testing"
    : /Waiting to start tests/i.test(first) ? "queued"
    : /Submitted to Merge/i.test(first) ? "waiting"
    : /fail|removed|cancel|kicked/i.test(first) ? "failed" : "other";
  return {
    state, at: c.updatedAt,
    url: /https:\/\/app\.trunk\.io\/[^\s)]+/.exec(text)?.[0] ?? null,
    by: /Submitted to Merge by ([^.(]+?)\s*(\(@[\w-]+\))?\./.exec(first)?.[1]?.trim() ?? null,
    text: clip(first.replace(/^[^\p{L}]+/u, ""), 200),
  };
}

function toPr(n, me, notes) {
  const reviewers = n.reviewRequests.nodes.map((x) => x.requestedReviewer).filter(Boolean);
  const reviews = n.reviews.nodes.filter((r) => r.author?.login && r.state !== "PENDING");
  const myLast = reviews.filter((r) => r.author.login === me).at(-1);
  const head = n.commits.nodes[0]?.commit;
  const latestBy = new Map(reviews.filter((r) => r.author.login !== n.author?.login).map((r) => [r.author.login, r.state]));
  const waiting = reviewers.map((x) => x.login ?? x.name);
  // When the still-open request (to me or one of my teams) was last made.
  const requests = n.timelineItems.nodes.filter((e) => waiting.includes(e.requestedReviewer?.login ?? e.requestedReviewer?.name));
  const requestedAt = requests.at(-1)?.createdAt ?? n.createdAt;
  // Activity from others: issue comments plus reviews with a body, newest last.
  const activity = [
    ...n.comments.nodes.map((c) => ({ bot: c.author?.__typename === "Bot", who: c.author?.login ?? "ghost", at: c.createdAt, text: c.bodyText, url: c.url })),
    ...reviews.filter((r) => r.bodyText).map((r) => ({ bot: r.author.__typename === "Bot", who: r.author.login, at: r.submittedAt, text: r.bodyText, url: r.url, state: r.state })),
  ].filter((a) => !a.bot && a.who !== me).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const note = notes.get(`${n.repository.nameWithOwner}#${n.number}`);
  // Each person's latest say, other than the author and me. An approval or change request stands over later
  // comments, as on GitHub; a dismissed review counts as a comment.
  const said = new Map();
  [...n.comments.nodes.map((c) => ({ who: c.author?.login, bot: c.author?.__typename === "Bot", state: "COMMENTED", at: c.createdAt, url: c.url })),
    ...reviews.map((r) => ({ who: r.author.login, bot: r.author.__typename === "Bot", state: r.state === "DISMISSED" ? "COMMENTED" : r.state, at: r.submittedAt, url: r.url }))]
    .filter((x) => x.who && !x.bot && x.who !== me && x.who !== n.author?.login).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .forEach((x) => { const was = said.get(x.who); if (!was || x.state !== "COMMENTED" || was.state === "COMMENTED") said.set(x.who, x); });
  const mineAt = (s) => (n.author?.login === me && s ? Date.parse(s) : 0);
  // On my own PRs, anything before my last push, comment, reply or view on GitHub is already seen.
  const since = Math.max(myLast ? Date.parse(myLast.submittedAt) : Date.parse(requestedAt), mineAt(head?.committedDate), mineAt(note?.readAt),
    mineAt(n.comments.nodes.filter((c) => c.author?.login === me).at(-1)?.createdAt));
  return {
    headAt: head?.committedDate ?? n.createdAt, headSha: head?.oid ?? null, requestedAt,
    // My PRs only (the query asks for threads there): comments still waiting on an answer or a resolve.
    threads: (n.threads?.nodes ?? []).filter((x) => !x.isResolved && x.comments.nodes[0]).map((x) => {
      const c = x.comments.nodes[0];
      return { who: c.author?.login ?? "ghost", at: c.createdAt, text: clip(c.bodyText.replace(/\s+/g, " "), 200), url: c.url, path: x.path };
    }),
    commentCount: activity.length,
    activity: activity.slice(-4).map((a) => ({ ...a, text: clip(a.text.replace(/\s+/g, " "), 200), mentionsMe: a.text.includes(`@${me}`) })),
    newActivity: activity.filter((a) => Date.parse(a.at) > since).length,
    mentioned: activity.some((a) => a.text.includes(`@${me}`)),
    said: [...said.values()].map(({ who, state, at, url }) => ({ who, state, at, url })),
    // Still waiting on these as code owners: GitHub won't merge it until one of each approves.
    owners: n.reviewRequests.nodes.filter((x) => x.asCodeOwner && x.requestedReviewer).map((x) => x.requestedReviewer.login ?? x.requestedReviewer.name),
    notification: note?.unread ? { reason: note.reason, unread: true } : null,
    number: n.number, title: n.title, url: n.url, draft: n.isDraft, repo: n.repository.nameWithOwner,
    // Stacked PRs: based on another PR's branch rather than the repo's default branch.
    base: n.baseRefName, head: n.headRefName, stacked: Boolean(n.baseRefName && n.baseRefName !== n.repository.defaultBranchRef?.name),
    author: n.author?.login ?? "ghost", created: n.createdAt, updated: n.updatedAt,
    additions: n.additions, deletions: n.deletions, review: n.reviewDecision,
    ci: head?.statusCheckRollup?.state ?? null,
    mine: reviewers.some((x) => x.login === me),
    waiting,
    // My review state: null = never reviewed; "stale" = new commits since my last review.
    // My approval still stands: a later plain comment doesn't lift it, a dismissal does.
    approvedByMe: reviews.filter((r) => r.author.login === me && r.state !== "COMMENTED").at(-1)?.state === "APPROVED",
    myReview: !myLast ? null : head && Date.parse(head.committedDate) > Date.parse(myLast.submittedAt) ? "stale" : myLast.state,
    approvals: [...latestBy.values()].filter((s) => s === "APPROVED").length,
    openThreads: (n.reviewThreads?.nodes ?? []).filter((x) => !x.isResolved).length,
    trunk: trunkState(n),
  };
}

function toSkipped(n, me) {
  const asks = n.timelineItems.nodes;
  return { number: n.number, title: n.title, url: n.url, repo: n.repository.nameWithOwner, author: n.author?.login ?? "ghost",
    created: n.createdAt, mergedAt: n.mergedAt, additions: n.additions, deletions: n.deletions,
    mergedBy: n.mergedBy?.login ?? null,
    askedMe: asks.filter((e) => e.requestedReviewer?.login === me).map((e) => ({ by: e.actor?.login ?? "ghost", at: e.createdAt })),
    askedTeams: asks.filter((e) => e.requestedReviewer?.name).map((e) => ({ team: e.requestedReviewer.name, by: e.actor?.login ?? "ghost", at: e.createdAt })),
    // Comments and review bodies that @-mention me: usually what I was asked.
    mentions: [...n.comments.nodes.map((c) => ({ who: c.author?.login ?? "ghost", at: c.createdAt, text: c.bodyText, url: c.url })),
      ...n.reviews.nodes.filter((r) => r.bodyText).map((r) => ({ who: r.author?.login ?? "ghost", at: r.submittedAt, text: r.bodyText, url: r.url }))]
      .filter((m) => m.text.includes(`@${me}`)).map((m) => ({ ...m, text: clip(m.text.replace(/\s+/g, " "), 200) })),
    reviews: n.reviews.nodes.filter((r) => r.author?.login && r.author.__typename !== "Bot" && r.author.login !== n.author?.login && r.state !== "PENDING").map((r) => ({ who: r.author.login, state: r.state, at: r.submittedAt })) };
}

const logError = (text) => exec("/bin/sh", ["-c", 'printf "%s\\n\\n" "$1" >> "$2"', "sh", text, `${appHome()}/squirrel-errors.log`]).catch(() => null);
const REFRESH_LIMIT_MS = 5 * 60 * 1000;
let running = null;

// One refresh at a time. A failure or a hang clears "refreshing…", shows in the header (click it for the
// full error) and goes to ~/.config/herdr-app/squirrel-errors.log, and the next refresh starts clean.
// A cheap check between full refreshes: true when one of my open PRs has a new head commit, a new CI
// state, or opened or closed, so the panel isn't minutes behind a push.
export async function myPrsChanged() {
  const d = await ghGraphql(`query { viewer { login } list: search(query: "is:pr is:open archived:false author:@me", type: ISSUE, first: 100) {
    nodes { ... on PullRequest { url commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } } } } } }`);
  const live = new Map(d.list.nodes.filter((n) => n?.url).map((n) => [n.url, n.commits.nodes[0]?.commit]));
  const known = new Map(((shared("squirrel.github") ?? {}).mine ?? []).map((p) => [p.url, p]));
  // Cloud-task PRs a bot opened aren't in this search, so only mine count as closed.
  if ([...known.values()].some((p) => !live.has(p.url) && !(p.cloud && p.author !== d.viewer.login))) return true;
  for (const [url, c] of live) {
    const p = known.get(url);
    if (!p || p.headSha !== (c?.oid ?? null) || p.ci !== (c?.statusCheckRollup?.state ?? null)) return true;
  }
  return false;
}

export function fetchGh(cx) {
  running ??= Promise.race([
    fetchGhOnce(),
    cx.sleep(REFRESH_LIMIT_MS).then(() => { throw new Error(`no answer after ${REFRESH_LIMIT_MS / 60000} minutes`); }),
  ]).catch(async (e) => {
    const at = new Date().toISOString(), detail = `${e?.message ?? e}\n${e?.stack ?? ""}`.trim();
    setShared("squirrel.github", { ...(shared("squirrel.github") ?? {}), loading: false,
      error: `Refresh failed: ${clip(String(e?.message ?? e), 100)}`, errorDetail: `${at}\n${detail}` });
    await logError(`${at} refresh failed\n${detail}`);
  }).finally(() => { running = null; });
  return running;
}

// For a stacked PR whose parent isn't in the queue: the open or merged PR behind its base branch, in one query.
async function findStackParents(prs) {
  const need = [...new Map(prs.filter((p) => p.stacked && !prs.some((q) => q.repo === p.repo && q.head === p.base))
    .map((p) => [`${p.repo}:${p.base}`, p])).values()];
  if (!need.length) return;
  const d = await ghGraphql(`query { ${need.map((p, i) => {
    const [owner, name] = p.repo.split("/");
    return `s${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequests(headRefName: ${JSON.stringify(p.base)}, first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number url state } } }`;
  }).join("\n")} }`).catch(() => null);
  need.forEach((p, i) => {
    const parent = d?.[`s${i}`]?.pullRequests?.nodes?.[0];
    if (!parent) return;
    for (const q of prs) if (q.repo === p.repo && q.base === p.base) q.stackParent = { number: parent.number, url: parent.url, state: parent.state };
  });
}

// Teammate reviews before these times don't bring a PR back, so the backlog from before this rule stays gone:
// for You care PRs, the start of the day it shipped; for Not important ones, the moment they were added to it.
const TEAMMATE_SINCE = { needs: Date.parse("2026-12-02T00:00:00-05:00"), skip: Date.parse("2026-12-02T13:35:00Z") };
const closedUrls = new Set();
let lastKept = new Map();

// A teammate's review drops my team's request, so GitHub stops listing the PR for me. A team PR the AI tagged
// stays, with the teammate's chip, until I approve it, tick it off, or it closes.
async function keepTeammateReviewed(prs, me, notes, teams) {
  const have = new Set(prs.map((p) => p.url));
  const tags = shared(AI_TRIAGE) ?? {};
  const urls = Object.entries(tags).filter(([url, t]) => t.sha !== "merged" && !have.has(url) && !closedUrls.has(url)).map(([url]) => url);
  const keep = [];
  for (let i = 0; i < urls.length; i += 50) {
    const part = urls.slice(i, i + 50);
    const light = await ghGraphql(`query { ${part.map((u, j) => `p${j}: resource(url: ${JSON.stringify(u)}) { ... on PullRequest { state author { login }
      reviews(last: 50) { nodes { author { login } state submittedAt } } } }`).join("\n")} }`).catch(() => null);
    if (!light) { keep.push(...part.filter((u) => lastKept.has(u))); continue; }
    part.forEach((u, j) => {
      const n = light[`p${j}`];
      if (n && n.state !== "OPEN") closedUrls.add(u);
      if (n?.state === "OPEN" && n.author?.login !== me && n.reviews.nodes.some((r) => teams.mates.has(r.author?.login)
        && r.state !== "PENDING" && Date.parse(r.submittedAt) >= (TEAMMATE_SINCE[tags[u].verdict] ?? Infinity))) keep.push(u);
    });
  }
  const kept = new Map();
  if (!keep.length) { lastKept = kept; return; }
  const full = await ghGraphql(`query { ${keep.map((u, i) => `p${i}: resource(url: ${JSON.stringify(u)}) { ... on PullRequest { ${PR_FIELDS} } }`).join("\n")} }`).catch(() => null);
  if (!full) {
    for (const u of keep) if (lastKept.has(u)) kept.set(u, lastKept.get(u));
    prs.push(...kept.values());
    lastKept = kept;
    return;
  }
  keep.forEach((u, i) => {
    const n = full[`p${i}`];
    const asks = (n?.timelineItems.nodes ?? []).filter((e) => teams.names.has(e.requestedReviewer?.name));
    if (!asks.length) return;
    const p = toPr(n, me, notes);
    if (!p.approvedByMe) kept.set(u, { ...p, rereview: p.myReview === "stale", requestedAt: asks.at(-1).createdAt });
  });
  prs.push(...kept.values());
  lastKept = kept;
}

async function fetchGhOnce() {
  const prev = shared("squirrel.github") ?? {};
  setShared("squirrel.github", { ...prev, loading: true });
  const [notesResult, ...results] = await Promise.allSettled([
    exec("gh", ["api", "notifications?participating=true&all=true&per_page=100"], { timeout: 60000 }),
    ghPages(GH_QUERIES.reviews, 5), ghPages(GH_QUERIES.reviewed, 2), ghPages(GH_QUERIES.mine, 5),
    ghGraphql(GH_QUERIES.merged()), ghGraphql(GH_QUERIES.skipped()),
  ]);
  const [reviews, reviewed, mine, merged, skipped] = results;
  // GitHub inbox threads I'm part of, keyed "owner/repo#number" (reason: mention, comment, review_requested…).
  const notes = new Map();
  let threads = [];
  try { if (notesResult.status === "fulfilled" && notesResult.value.code === 0) threads = JSON.parse(notesResult.value.stdout); } catch { /* cut-off reply: no inbox reasons this round */ }
  for (const t of threads) {
    const m = /\/pulls\/(\d+)$/.exec(t.subject?.url ?? "");
    if (m) notes.set(`${t.repository.full_name}#${m[1]}`, { reason: t.reason, unread: t.unread, readAt: t.last_read_at });
  }
  const next = { ...prev, loading: false };
  const failed = [];
  const take = (res, name, map) => {
    if (res.status !== "fulfilled") { failed.push(`${name}: ${String(res.reason?.message ?? res.reason)}`); return; }
    next[name] = map(res.value);
    next[`${name}At`] = Date.now();
  };
  take(reviews, "prs", (d) => d.list.nodes.filter((n) => n?.number).map((n) => toPr(n, d.viewer.login, notes)));
  if (reviewed.status === "fulfilled" && reviews.status === "fulfilled") {
    const d = reviewed.value, me = d.viewer.login, have = new Set(next.prs.map((p) => p.url));
    const teams = await myTeams(me, new Set(d.list.nodes.filter((n) => n?.number).map((n) => n.repository.nameWithOwner.split("/")[0])));
    for (const n of d.list.nodes.filter((n) => n?.number && !have.has(n.url))) {
      const asks = n.timelineItems.nodes.filter((e) => e.requestedReviewer?.login === me || teams.names.has(e.requestedReviewer?.name));
      if (!asks.length) continue;
      const p = toPr(n, me, notes);
      if (p.approvedByMe) continue;
      next.prs.push({ ...p, mine: asks.some((e) => e.requestedReviewer?.login === me), rereview: p.myReview === "stale", requestedAt: asks.at(-1).createdAt });
    }
  }
  if (next.prs && reviews.status === "fulfilled") {
    const me = reviews.value.viewer.login;
    const orgs = new Set([...next.prs.map((p) => p.repo.split("/")[0]), ...Object.keys(shared(AI_TRIAGE) ?? {}).map((u) => new URL(u).pathname.split("/")[1])]);
    const teams = await myTeams(me, orgs);
    await keepTeammateReviewed(next.prs, me, notes, teams);
    // Teammates who approved, asked for changes or commented, for the chips in Reviews.
    for (const p of next.prs) {
      p.mates = p.said.filter((x) => teams.mates.has(x.who));
      p.needsUs = p.owners.some((o) => o === me || teams.names.has(o));
    }
  }
  if (next.prs) await findStackParents(next.prs);
  take(mine, "mine", (d) => d.list.nodes.filter((n) => n?.number).map((n) => toPr(n, d.viewer.login, notes)));
  take(merged, "merged", (d) => d.list.nodes.filter((n) => n?.number)
    .map((n) => ({ number: n.number, title: n.title, url: n.url, repo: n.repository.nameWithOwner, created: n.createdAt, mergedAt: n.mergedAt,
      additions: n.additions, deletions: n.deletions, ci: n.commits.nodes[0]?.commit?.statusCheckRollup?.state ?? null }))
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt)));
  if (skipped.status === "fulfilled") {
    for (let page = skipped.value.list, n = 1; page.pageInfo.hasNextPage && n < 6; n++) {
      const more = await ghGraphql(GH_QUERIES.skipped(page.pageInfo.endCursor)).catch(() => null);
      if (!more) break;
      skipped.value.list.nodes.push(...more.list.nodes);
      page = more.list;
    }
  }
  take(skipped, "skipped", (d) => d.list.nodes.filter((n) => n?.number).map((n) => toSkipped(n, d.viewer.login))
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt)));
  // PRs that asked me or my team and merged after a teammate reviewed (which drops the team request), still without
  // my review. They're marked with who approved.
  if (skipped.status === "fulfilled") {
    const me = skipped.value.viewer.login;
    const teams = await myTeams(me, new Set([...(next.prs ?? []), ...next.skipped].map((p) => p.repo.split("/")[0])));
    const mates = [...teams.mates];
    // A light pass finds them; the full fields come after, a few at a time, since big pages time out.
    const light = mates.length ? await ghGraphql(`query { ${mates.map((m, i) => `m${i}: search(query: "is:pr is:merged -author:@me reviewed-by:${m} merged:>=${mergedSince()}", type: ISSUE, first: 100) { nodes { ... on PullRequest { url reviews(last: 30) { nodes { author { login } } }
      timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) { nodes { ... on ReviewRequestedEvent { requestedReviewer { ... on User { login } ... on Team { name } } } } } } } }`).join("\n")} }`).catch(() => null) : null;
    const have = new Set(next.skipped.map((p) => p.url));
    const found = [...new Set(Object.values(light ?? {}).flatMap((x) => x?.nodes ?? []).filter((n) => n?.url && !have.has(n.url)
      && !n.reviews.nodes.some((r) => r.author?.login === me)
      && n.timelineItems.nodes.some((e) => e.requestedReviewer?.login === me || teams.names.has(e.requestedReviewer?.name))).map((n) => n.url))];
    for (let i = 0; i < found.length; i += 15) {
      const parts = found.slice(i, i + 15).map((url, j) => {
        const [, owner, name, number] = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url) ?? [];
        return owner ? `p${j}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { ${SKIPPED_FIELDS} } }` : "";
      }).filter(Boolean);
      const d = await ghGraphql(`query { ${parts.join("\n")} }`).catch(() => null);
      for (const x of Object.values(d ?? {})) if (x?.pullRequest?.number) next.skipped.push(toSkipped(x.pullRequest, me));
    }
    for (const p of next.skipped) p.coveredBy = [...new Set(p.reviews.filter((r) => r.state === "APPROVED" && teams.mates.has(r.who)).map((r) => r.who))];
    next.skipped.sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
  }
  // Team requests the AI tag said likely need me, that merged without my review: they join the same section.
  const tags = shared(AI_TRIAGE) ?? {}, since = Date.now() - mergedDays() * 864e5;
  const seen = new Set([...(next.prs ?? []), ...(next.skipped ?? [])].map((p) => p.url));
  const gone = Object.entries(tags).filter(([url, v]) => v.verdict === "needs" && !seen.has(url) && v.at > since).map(([url]) => url).slice(0, 30);
  if (gone.length && skipped.status === "fulfilled") {
    const parts = gone.map((url, i) => {
      const [, owner, name, number] = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url) ?? [];
      return owner ? `p${i}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { merged ${SKIPPED_FIELDS} } }` : "";
    }).filter(Boolean);
    const d = await ghGraphql(`query { viewer { login } ${parts.join("\n")} }`).catch(() => null);
    for (const key of Object.keys(d ?? {}).filter((k) => /^p\d+$/.test(k))) {
      const n = d[key]?.pullRequest;
      if (!n?.merged || Date.parse(n.mergedAt) < since || n.reviews.nodes.some((r) => r.author?.login === d.viewer.login)) continue;
      next.skipped.push({ ...toSkipped(n, d.viewer.login), aiReason: tags[n.url]?.reason });
    }
    next.skipped.sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
  }
  next.mergedDays = mergedDays();
  const capped = (reviews.status === "fulfilled" && reviews.value.list.issueCount > 100) || (mine.status === "fulfilled" && mine.value.list.issueCount > 100);
  if (!failed.length) next.at = Date.now();
  next.error = failed.length ? `GitHub failed (${failed.join("; ")}), showing older data` : capped ? "more than 100 PRs, list is cut off" : null;
  next.errorDetail = failed.length ? `${new Date().toISOString()}\n${failed.join("\n")}` : null;
  if (failed.length) await logError(`${new Date().toISOString()} refresh partly failed\n${failed.join("\n")}`);
  // Triage marks outlive a PR dropping off the list (a team re-request brings it back), so prune by age only.
  const triaged = shared("squirrel.triaged") ?? {}, cutoff = Date.now() - 60 * 24 * 3600 * 1000;
  const kept = Object.fromEntries(Object.entries(triaged).filter(([, at]) => (at?.at ?? at) > cutoff));
  if (Object.keys(kept).length !== Object.keys(triaged).length) setShared("squirrel.triaged", kept);
  setShared("squirrel.github", next);
}

