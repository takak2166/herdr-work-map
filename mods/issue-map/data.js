// Where the map's facts come from: Linear (issues assigned to you, and every issue of the projects
// you lead or added), GitHub (the
// pull requests those issues link to) and the agents' own screens (artifact links).

import { exec, hc, appHome, readTextFile } from "herdr";
import * as fs from "fs/promises";
import { readSecret } from "./secret.js";

// The macOS keychain item that holds the Linear personal API key.
export const KEYCHAIN_SERVICE = "herdr-linear";
// Completed issues stay on the map this long.
const DONE_DAYS = 14;
const PAGE = 100;
const MAX_PAGES = 3;

const QUERY = `
query IssueMap($after: String, $filter: IssueFilter!) {
  issues(first: ${PAGE}, after: $after, orderBy: updatedAt, filter: $filter) {
    nodes {
      id identifier previousIdentifiers title url sortOrder dueDate
      state { name type color }
      assignee { name displayName isMe }
      project { id name color identifier progress }
      projectMilestone { id name targetDate sortOrder }
      inverseRelations(first: 10) { nodes { type issue { id identifier state { type } } } }
      relations(first: 10) { nodes { type relatedIssue { id identifier state { type } } } }
      attachments(first: 5) { nodes { url } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** A pull request's address, on github.com or a company's own GitHub (name.ghe.com): its host, repository and number. */
export const PR_URL = /^https:\/\/(github\.com|[\w-]+\.ghe\.com)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]+/g;

export const prNumber = (url) => PR_URL.exec(url)?.[3] ?? null;

/** The Linear API key (see secret.js), or null when it isn't there. */
export const linearKey = () => readSecret("linear");
/** A second key that may change issues, for a `linear` one that may only read and comment; null: none. */
export const linearWriteKey = () => readSecret("linear-write");

const CLOSED = ["completed", "canceled", "duplicate"];
const related = (i) => ({ id: i.id, key: i.identifier, closed: CLOSED.includes(i.state?.type) });

const slim = (n) => ({
  id: n.id,
  key: n.identifier,
  // The keys it had before it moved to another team (ABC-12 for XYZ-3): folders, branches and
  // Slack threads made then still name it so.
  previous: n.previousIdentifiers ?? [],
  title: n.title,
  url: n.url,
  order: n.sortOrder ?? 0,
  state: n.state,
  project: n.project ?? null,
  // Whose it is: yours, or someone's in a project you lead or added (null: nobody's yet).
  mine: n.assignee?.isMe === true,
  assignee: n.assignee ? n.assignee.displayName || n.assignee.name : null,
  due: n.dueDate ?? null,
  milestone: n.projectMilestone ? { id: n.projectMilestone.id, name: n.projectMilestone.name, date: n.projectMilestone.targetDate ?? null, order: n.projectMilestone.sortOrder ?? 0 } : null,
  // The issues that have to be finished before this one, and the ones waiting for this one; each
  // with whether it is closed (completed, canceled or duplicate), since many of them aren't yours and not on the map.
  blockedBy: (n.inverseRelations?.nodes ?? []).filter((r) => r.type === "blocks").map((r) => related(r.issue)),
  blocking: (n.relations?.nodes ?? []).filter((r) => r.type === "blocks").map((r) => related(r.relatedIssue)),
  prs: (n.attachments?.nodes ?? []).map((a) => a.url).filter((u) => PR_URL.test(u)),
});

/** Your issues, and every issue of the projects you lead or whose ids are in `projects`: not canceled or duplicate,
 *  completed ones for DONE_DAYS. Sub-issues come as plain issues. */
export async function fetchIssues(key, projects = []) {
  const since = new Date(Date.now() - DONE_DAYS * 86400000).toISOString();
  const base = { state: { type: { nin: ["canceled", "duplicate"] } }, or: [{ completedAt: { null: true } }, { completedAt: { gt: since } }] };
  const led = { lead: { isMe: { eq: true } }, status: { type: { nin: ["completed", "canceled"] } } };
  const filters = [{ ...base, assignee: { isMe: { eq: true } } }, { ...base, project: led }, ...(projects.length ? [{ ...base, project: { id: { in: projects } } }] : [])];
  const found = new Map();
  for (const filter of filters) {
    let after = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const { issues } = await linearQuery(key, QUERY, { after, filter });
      for (const n of issues.nodes) found.set(n.id, slim(n));
      if (!issues.pageInfo.hasNextPage) break;
      after = issues.pageInfo.endCursor;
    }
  }
  return [...found.values()];
}

const PROJECT_SEARCH = `query($filter: ProjectFilter) {
  projects(first: 20, orderBy: updatedAt, filter: $filter) {
    nodes { id name identifier color status { name color type } lead { name displayName isMe } }
  }
}`;

/** Projects to add to the map, by a part of their name (the recently updated ones when it is empty);
 *  finished and canceled ones are left out. `led`: you lead it, so its issues are on the map already. */
export async function searchProjects(key, text) {
  const filter = { status: { type: { nin: ["completed", "canceled"] } }, ...(text ? { name: { containsIgnoreCase: text } } : {}) };
  const { projects } = await linearQuery(key, PROJECT_SEARCH, { filter });
  return projects.nodes.map((p) => ({ id: p.id, name: p.name, identifier: p.identifier ?? null, color: p.color, status: p.status ?? null, lead: who(p.lead), led: p.lead?.isMe === true }));
}

const DETAIL = `query($id: String!) {
  issue(id: $id) {
    id identifier title url description createdAt updatedAt dueDate priorityLabel
    state { name color }
    assignee { name displayName }
    creator { name displayName }
    project { name }
    labels { nodes { name color } }
    comments(first: 100) { nodes { id body createdAt editedAt url parent { id } user { name displayName } botActor { name } externalUser { name } } }
  }
}`;

const PROJECT_DETAIL = `query($id: String!) {
  project(id: $id) {
    id name identifier url description content startDate targetDate progress updatedAt
    status { name color }
    lead { name displayName isMe }
    projectMilestones { nodes { id name targetDate } }
    projectUpdates(first: 5) { nodes { id body createdAt health url user { name displayName } } }
  }
}`;

// One query to Linear's GraphQL API: its `data`, or an error saying what Linear said.
async function linearQuery(key, query, variables) {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: key },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (body.errors?.length) throw new Error(`Linear: ${body.errors[0].message}`);
  if (!res.ok) throw new Error(`Linear: HTTP ${res.status}`);
  return body.data;
}
const who = (u) => u?.displayName || u?.name || null;

/** One issue as its drawer shows it: its text, who and when, and its comments oldest first (a reply
 *  carries the id of the comment it answers in `parent`). */
export async function fetchIssueDetail(key, id) {
  const n = (await linearQuery(key, DETAIL, { id })).issue;
  if (!n) throw new Error("Linear: この issue が見つかりません");
  return {
    id: n.id, key: n.identifier, title: n.title, url: n.url, description: n.description ?? "",
    createdAt: n.createdAt, updatedAt: n.updatedAt, due: n.dueDate ?? null, priority: n.priorityLabel ?? null,
    state: n.state, assignee: who(n.assignee), creator: who(n.creator), project: n.project?.name ?? null,
    labels: (n.labels?.nodes ?? []).map((l) => ({ name: l.name, color: l.color })),
    comments: (n.comments?.nodes ?? []).map((c) => ({
      id: c.id, body: c.body ?? "", at: c.createdAt, edited: Boolean(c.editedAt), url: c.url, parent: c.parent?.id ?? null,
      user: who(c.user) ?? c.botActor?.name ?? c.externalUser?.name ?? "（不明）", bot: !c.user && Boolean(c.botActor),
    })).sort((a, b) => a.at.localeCompare(b.at)),
  };
}

/** Where a Linear link points, when the drawer can show it: `{ kind: "issue", key }` for an issue
 *  (a comment's link too), `{ kind: "project", slug }` for a project (its URL ends in the project's
 *  slug id, `…/project/<name>-<slugId>/…`), or null for anything else (documents, views). */
export function linearTarget(url) {
  const m = /^https:\/\/linear\.app\/[^/]+\/(issue|project)\/([^/?#]+)/.exec(url ?? "");
  if (!m) return null;
  if (m[1] === "issue") return /^[A-Za-z][A-Za-z0-9]{0,9}-\d+$/.test(m[2]) ? { kind: "issue", key: m[2].toUpperCase() } : null;
  return { kind: "project", slug: m[2].split("-").pop() };
}

const PROJECT_BY_SLUG = `query($slug: String!) { projects(filter: { slugId: { eq: $slug } }, first: 1) { nodes { id } } }`;
const COMMENT_CREATE = `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`;

/** Writes a comment on an issue, as the person whose key it is; `parent` makes it a reply to that
 *  comment. Throws when Linear says no (a read-only key, say). */
export async function postComment(key, issueId, body, parent) {
  const input = { issueId, body, ...(parent ? { parentId: parent } : {}) };
  const d = await linearQuery(key, COMMENT_CREATE, { input });
  if (!d.commentCreate?.success) throw new Error("Linear: コメントを書けませんでした");
}

const ASSIGN_STATE = `query($id: String!) { viewer { id name displayName } issue(id: $id) { assignee { name displayName isMe } } }`;
const ASSIGN = `mutation($id: String!, $assigneeId: String!) { issueUpdate(id: $id, input: { assigneeId: $assigneeId }) { success } }`;

/** Makes the person whose keys these are an issue's assignee, and resolves with their name: `key` reads,
 *  `writeKey` changes it (they may be the same). Throws when someone else has it by now (the map may be
 *  minutes old): theirs is never taken over. */
export async function assignToMe(key, writeKey, id) {
  const { viewer, issue } = await linearQuery(key, ASSIGN_STATE, { id });
  if (issue.assignee && !issue.assignee.isMe) throw new Error(`すでに ${who(issue.assignee)} さんが担当です`);
  if (!issue.assignee && !(await linearQuery(writeKey, ASSIGN, { id, assigneeId: viewer.id })).issueUpdate?.success) throw new Error("Linear: 担当者を変更できませんでした");
  return who(viewer);
}

/** One project as its drawer shows it: its summary and text, who leads it and when, its milestones
 *  and its latest status updates (newest first). */
export async function fetchProjectDetail(key, id, slug) {
  if (!id) id = (await linearQuery(key, PROJECT_BY_SLUG, { slug })).projects?.nodes?.[0]?.id;
  if (!id) throw new Error("Linear: この Project が見つかりません");
  const p = (await linearQuery(key, PROJECT_DETAIL, { id })).project;
  if (!p) throw new Error("Linear: この Project が見つかりません");
  return {
    id: p.id, name: p.name, identifier: p.identifier ?? null, url: p.url, summary: p.description ?? "", content: p.content ?? "",
    status: p.status ?? null, lead: who(p.lead), led: p.lead?.isMe === true, start: p.startDate ?? null, target: p.targetDate ?? null,
    progress: p.progress ?? 0, updatedAt: p.updatedAt,
    milestones: (p.projectMilestones?.nodes ?? []).map((m) => ({ id: m.id, name: m.name, target: m.targetDate ?? null }))
      .sort((a, b) => (a.target ?? "9999").localeCompare(b.target ?? "9999")),
    updates: (p.projectUpdates?.nodes ?? []).map((u) => ({ id: u.id, body: u.body ?? "", at: u.createdAt, health: u.health ?? null, url: u.url, user: who(u.user) ?? "（不明）" }))
      .sort((a, b) => b.at.localeCompare(a.at)),
  };
}

const INITIATIVES = `{ initiatives(first: 100) { nodes { id name status color sortOrder } } }`;
// Nested lists are capped: Linear refuses a query whose lists multiply past its complexity limit.
const PROJECT_PAGE = `projects(first: 50, after: $after) {
      nodes {
        id name identifier url color priority priorityLabel prioritySortOrder startDate targetDate progress health
        status { name color type }
        lead { name displayName isMe }
        projectMilestones(first: 20) { nodes { id name targetDate } }
        relations(first: 10) { nodes { type anchorType relatedAnchorType relatedProject { id } } }
      }
      pageInfo { hasNextPage endCursor }
    }`;
const INITIATIVE_PROJECTS = `query($id: String!, $after: String) {
  initiative(id: $id) {
    id name
    ${PROJECT_PAGE}
  }
}`;
const ALL_PROJECTS = `query($after: String) { ${PROJECT_PAGE} }`;
/** In place of an initiative's id: every project of the workspace. */
export const EVERY_PROJECT = "every-project";

/** The workspace's initiatives that aren't completed, active ones first: `[{ id, name, status, color }]`. */
export async function fetchInitiatives(key) {
  const { initiatives } = await linearQuery(key, INITIATIVES, {});
  const rank = { Active: 0, Planned: 1 };
  return initiatives.nodes.filter((i) => i.status !== "Completed")
    .sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((i) => ({ id: i.id, name: i.name, status: i.status, color: i.color ?? null }));
}

/** An initiative's projects (or, for `EVERY_PROJECT`, the workspace's) as the timeline draws them (canceled ones left out): dates, health,
 *  priority, milestones, and its dependencies as Linear keeps them on it (`deps`: `{ to, from: "start"|"end", at: "start"|"end", type }`: this project's `from` and the other's `at`; `start → end` means this one waits for the other). */
export async function fetchInitiativeProjects(key, id) {
  // Fifty to a page (more makes the query too complex for Linear), every page read (the workspace has over 400).
  const nodes = [];
  let after = null;
  for (let page = 0; page < 20; page++) {
    const { initiative, projects } = id === EVERY_PROJECT
      ? await linearQuery(key, ALL_PROJECTS, { after })
      : await linearQuery(key, INITIATIVE_PROJECTS, { id, after });
    if (id !== EVERY_PROJECT && !initiative) throw new Error("Linear: この Initiative が見つかりません");
    const list = projects ?? initiative.projects;
    nodes.push(...list.nodes);
    if (!list.pageInfo.hasNextPage) break;
    after = list.pageInfo.endCursor;
  }
  return nodes.filter((p) => p.status?.type !== "canceled").map((p) => ({
    id: p.id, name: p.name, identifier: p.identifier ?? null, url: p.url, color: p.color ?? null,
    priority: p.priority ?? 0, priorityLabel: p.priorityLabel ?? "No priority", order: p.prioritySortOrder ?? 0,
    start: p.startDate ?? null, target: p.targetDate ?? null, progress: p.progress ?? 0, health: p.health ?? null,
    status: p.status ?? null, lead: who(p.lead), whose: !p.lead ? "none" : p.lead.isMe ? "me" : "other",
    milestones: (p.projectMilestones?.nodes ?? []).filter((m) => m.targetDate).map((m) => ({ id: m.id, name: m.name, target: m.targetDate }))
      .sort((a, b) => a.target.localeCompare(b.target)),
    deps: (p.relations?.nodes ?? []).filter((r) => r.relatedProject?.id)
      .map((r) => ({ to: r.relatedProject.id, from: r.anchorType === "start" ? "start" : "end", at: r.relatedAnchorType === "end" ? "end" : "start", type: r.type })),
  }));
}

// The GitHubs `gh` is signed in to.
const ghHosts = async () => (await exec("gh", ["auth", "status", "--json", "hosts", "--jq", ".hosts | keys[]"])).stdout.split("\n").filter(Boolean);

// The state of pull requests `urls`, in one request to each GitHub: url → what it gave (one it won't give is left out).
async function askPrs(urls) {
  const prs = urls.flatMap((url) => { const m = PR_URL.exec(url); return m ? [{ url, host: m[1], repo: m[2].split("/"), number: m[3] }] : []; });
  const got = await Promise.all([...new Set(prs.map((p) => p.host))].map(async (host) => {
    const its = prs.filter((p) => p.host === host);
    const r = await exec("gh", ["api", "graphql", "--hostname", host, "-f", `query={ ${its.map((p, i) => `p${i}: repository(owner: "${p.repo[0]}", name: "${p.repo[1]}") { pullRequest(number: ${p.number}) { number state isDraft reviewDecision headRefName createdAt repository { isArchived } } }`).join(" ")} }`]);
    // With one it won't give, gh fails but still prints the others.
    const data = r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout).data : null;
    if (!data) throw new Error(`gh api graphql（${host}）: ${r.stderr.trim().split("\n")[0]}`);
    return its.flatMap((p, i) => { const pr = data[`p${i}`]?.pullRequest; return pr ? [[p.url, pr]] : []; });
  }));
  return Object.fromEntries(got.flat());
}

/** Each of pull requests `urls`' number, state and review decision (url → them; one GitHub won't give is left out). One
 *  whose repository moved to another GitHub is still open in the archived copy left behind, for good: it is told as it
 *  is in the new place, with that address in `moved`. The new place may have given its number to another one, so only
 *  the same branch opened at the same moment counts. */
export async function fetchPrs(urls) {
  const got = await askPrs(urls), left = urls.filter((u) => got[u]?.state === "OPEN" && got[u].repository.isArchived);
  for (const host of left.length ? await ghHosts() : []) {
    const there = (u) => u.replace(/^https:\/\/[^/]+/, `https://${host}`), asks = left.filter((u) => there(u) !== u);
    const found = await askPrs(asks.map(there));
    for (const u of asks) { const pr = found[there(u)]; if (pr?.headRefName === got[u].headRefName && pr.createdAt === got[u].createdAt) got[u] = { ...pr, moved: there(u) }; }
  }
  return Object.fromEntries(Object.entries(got).map(([url, { number, state, isDraft, reviewDecision, moved }]) => [url, { number, state, isDraft, reviewDecision, moved }]));
}

/** The artifact links on an agent's screen and recent scrollback. */
export async function artifactLinks(address) {
  const r = await hc(["read", address, "--lines", "400"]);
  if (r.code !== 0) return [];
  return [...new Set(r.stdout.match(ARTIFACT_URL) ?? [])];
}

/** The headless agent sessions of the last `days` days, newest first -- Claude Code (`claude -p`),
 *  Codex (`codex exec`) and the Cursor agent CLI, which is how Grok Bot's bots start them:
 *  `{ tool, id, file, cwd, branch, at, live, first, last }`. */
export async function headlessSessions(days) {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/sessions.sh`, String(days), `${appHome()}/data/issue-map/sessions-kept.tsv`], { timeout: 120000 });
  if (r.code !== 0) throw new Error(`sessions.sh: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout || "[]");
}

/** The last turns of one headless session's transcript: `{ role, text }`, oldest first. */
export async function transcript(tool, file) {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/transcript.sh`, tool, file]);
  if (r.code !== 0) throw new Error(`transcript.sh: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout || "[]");
}

// The mark a bot puts at the top of its request to say who it is: [bot: 調査係].
const BOT_MARK = /\[bot:\s*([^\]\n]{1,40}?)\s*\]/i;

/** bots.json, ready to use: `botOf(session, project)` names the Grok Bot a session belongs to --
 *  the one its opening request is marked with, else the first rule that fits. `project` is the
 *  Linear project name of the session's issue, or null. `botOf.unknown` is the name for no match. */
export async function botRules() {
  const text = await readTextFile(`${appHome()}/mods/issue-map/bots.json`);
  // Without bots.json the sessions aren't anyone's bot's: they are named for what they are.
  const { rules = [], unknown = text ? "Bot 不明" : "ヘッドレス" } = text ? JSON.parse(text) : {};
  const re = (x) => (x ? new RegExp(x, "i") : null);
  const ready = rules.map((r) => ({ ...r, cwd: re(r.cwd), first: re(r.first), project: re(r.project) }));
  const botOf = (s, project) => {
    const mark = BOT_MARK.exec(s.first ?? "");
    if (mark) return mark[1];
    for (const r of ready) {
      if (r.tool && r.tool !== s.tool) continue;
      if (r.first && !r.first.test(s.first ?? "")) continue;
      if (r.project && !r.project.test(project ?? "")) continue;
      const m = r.cwd ? r.cwd.exec(s.cwd ?? "") : [];
      if (!m) continue;
      return r.bot.replace("$1", m[1] ?? "");
    }
    return unknown;
  };
  botOf.unknown = unknown;
  return botOf;
}

/** Usage per provider as CodexBar reports it (its own toggles decide which), slimmed to the
 *  rate windows: `[{ provider, error, windows: [{ label, used, resetsAt, note }] }]`. No account details are kept. */
export async function usage() {
  const r = await exec("codexbar", ["usage", "--json"], { timeout: 90000 });
  if (r.code !== 0) throw new Error(`codexbar: ${(r.stderr.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 160)}`);
  return JSON.parse(r.stdout).map((p) => {
    const named = ["primary", "secondary", "tertiary"].filter((k) => p.usage?.[k])
      .map((k) => ({ label: p.rateWindowLabels?.[k] ?? k, w: p.usage[k], note: p.pace?.[k]?.summary ?? null }));
    const extra = (p.usage?.extraRateWindows ?? []).map((x) => ({ label: x.title, w: x.window, note: null }));
    return {
      provider: p.provider,
      error: p.error ? String(p.error.message ?? p.error).slice(0, 160) : null,
      windows: [...named, ...extra].map((x) => ({ label: x.label, used: x.w.usedPercent, resetsAt: x.w.resetsAt ?? null, note: x.note })),
    };
  });
}

const WINDOW_ORDER = ["weekly", "session", "monthly"];
const WINDOW_LABEL = { weekly: "Weekly", session: "Session", monthly: "Monthly" };
const SAMPLES = "data/issue-map/usage-samples.json";
const SAMPLE_DAYS = 35;
// A value that hasn't moved is written again only this often.
const SAMPLE_GAP_MS = 30 * 60000;

async function samples() {
  const text = await readTextFile(`${appHome()}/${SAMPLES}`);
  return text ? JSON.parse(text) : {};
}

/** Adds what `usage()` just returned to the mod's own record, `{ provider: { window: [[ms, used]] } }`:
 *  the only history there is for providers CodexBar keeps none for. */
export async function recordUsage(providers) {
  const all = await samples();
  const now = Date.now(), since = now - SAMPLE_DAYS * 86400000;
  for (const p of providers) {
    const mine = (all[p.provider] ??= {});
    for (const w of p.windows) {
      const points = (mine[w.label] ??= []);
      const last = points.at(-1);
      if (!last || last[1] !== w.used || now - last[0] >= SAMPLE_GAP_MS) points.push([now, w.used]);
      while (points.length && points[0][0] < since) points.shift();
    }
  }
  await fs.mkdir(`${appHome()}/data/issue-map`, { recursive: true });
  await fs.writeFile(`${appHome()}/${SAMPLES}`, JSON.stringify(all));
}

/** How usage moved over the last `days` days: CodexBar's history where it keeps one, the mod's
 *  own samples for the other providers. `[{ provider, series: [{ label, slot, points: [[ms, usedPercent]] }] }]`;
 *  a series' slot is its fixed place among its provider's windows. */
export async function usageHistory(days) {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/history.sh`, String(days)]);
  if (r.code !== 0) throw new Error(`history.sh: ${r.stderr.trim().split("\n")[0]}`);
  const kept = JSON.parse(r.stdout || "[]").map((p) => ({
    provider: p.provider,
    series: p.series.filter((s) => WINDOW_ORDER.includes(s.name)).map((s) => ({ label: WINDOW_LABEL[s.name], slot: WINDOW_ORDER.indexOf(s.name), points: s.points })).sort((a, b) => a.slot - b.slot),
  }));
  const since = Date.now() - days * 86400000;
  const own = Object.entries(await samples()).filter(([provider]) => !kept.some((p) => p.provider === provider)).map(([provider, windows]) => ({
    provider,
    series: Object.entries(windows).map(([label, points], slot) => ({ label, slot, points: points.filter(([ms]) => ms >= since) })).filter((s) => s.points.length > 1),
  }));
  return [...kept, ...own].filter((p) => p.series.length > 0);
}

/** Grok Bot's own list of bots, from the cache its app keeps on this Mac: `{ at, bots: [{ name, at,
 *  unread, awaiting, talkAt, pending: [{ summary, status, at }] }] }`, or null when there is no cache.
 *  As fresh as Grok Bot last wrote it (`at`; `talkAt` for a bot's approval requests). */
export async function grokBots() {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/grokbot-roster.sh`]);
  if (r.code !== 0) throw new Error(`grokbot-roster.sh: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout || "null");
}

/** What each Grok Bot said and was told in the last `hours` hours, from Grok Bot's cached
 *  conversations: `{ botId: [{ at, who: "user" | "bot" | "slack" | "approval", text }] }`, oldest first. */
export async function grokRecent(hours) {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/grokbot-recent.sh`, String(hours)]);
  if (r.code !== 0) throw new Error(`grokbot-recent.sh: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout || "{}");
}

/** One Grok Bot's conversation as Grok Bot keeps it cached (its latest entries), oldest first:
 *  `[{ at, who, text, name?, status?, target? }]` (grokbot-talk.sh says what each `who` is). */
export async function grokTalk(id) {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/grokbot-talk.sh`, id]);
  if (r.code !== 0) throw new Error(`grokbot-talk.sh: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout || "[]");
}

/** The Slack threads each Grok Bot posted in, from its cached conversation:
 *  `[{ bot, channel, ts, started }]` (`started`: it posted the parent; else it replied). */
export async function grokSlack() {
  const r = await exec("sh", [`${appHome()}/mods/issue-map/grokbot-slack.sh`]);
  if (r.code !== 0) throw new Error(`grokbot-slack.sh: ${r.stderr.trim().split("\n")[0]}`);
  return JSON.parse(r.stdout || "[]");
}

const BOT_WORDS = JSON.stringify({
  type: "object", required: ["results"],
  properties: { results: { type: "array", items: { type: "object", required: ["tag", "summary", "points"],
    properties: { tag: { type: "string" }, summary: { type: "string" }, points: { type: "array", items: { type: "string" } } } } } },
});

/** What each bot did lately, in words, by Claude (Haiku): `bots` are `[{ id, name, talk, sessions }]`,
 *  `talk` grokRecent's for that bot, `sessions` the headless sessions it ran (`{ at, tool, first,
 *  last, live }`). `{ botId: { summary, points: [text] } }`. One call for all; the session isn't saved. */
export async function summarizeBots(bots, hours) {
  const short = (s, n) => { const one = String(s ?? "").replace(/\s+/g, " ").trim(); return one.length > n ? `${one.slice(0, n)}…` : one; };
  const time = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const WHO = { user: "依頼・返事", bot: "Bot の発言", slack: "Bot が Slack に投稿", approval: "Bot の承認依頼" };
  const tags = bots.map((_, i) => `B${i + 1}`);
  const facts = bots.map((b, i) => [
    `## ${tags[i]} ${b.name}`,
    `会話（新しい方から最大 40 件を古い順に）:`, ...(b.talk.length ? b.talk.slice(-40).map((x) => `- ${time(x.at)} ${WHO[x.who] ?? x.who}: ${short(x.text, 240)}`) : ["- なし"]),
    `この Bot が動かしたヘッドレスのセッション（新しい方から最大 12 件）:`, ...(b.sessions.length ? b.sessions.slice(0, 12).map((x) => `- ${time(x.at)} ${x.tool}${x.live ? "（実行中）" : ""} 依頼: ${short(x.first, 150)} / 最後の出力: ${short(x.last, 220)}`) : ["- なし"]),
  ].join("\n"));
  const ask = [
    `次の Grok Bot それぞれについて、直近 ${hours} 時間に何をしたかを下の事実だけからまとめて。`,
    "- summary: 何に取り組み、何が終わり、何が途中か・誰の何を待っているかを 2〜3 文、160 字以内の日本語（です・ます調）で。当てはまらないもの（途中の作業がない、など）には触れない",
    "- points: 具体的な成果や動きを最大 3 件、1 件 40 字以内。PR は #123、Issue は ABC-123 のように指す",
    "- 事実にないことを推測で足さない。良い悪いの評価はしない。tag は見出しの B1 などをそのまま返す",
    "",
    ...facts,
  ].join("\n");
  const r = await exec("claude", ["-p", "--model", "haiku", "--no-session-persistence", "--tools", "", "--strict-mcp-config",
    "--output-format", "json", "--json-schema", BOT_WORDS, ask], { cwd: "/tmp", timeout: 300000 });
  if (r.code !== 0) throw new Error(`claude: ${(r.stderr.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 160)}`);
  const out = JSON.parse(r.stdout);
  if (out.is_error || !Array.isArray(out.structured_output?.results)) throw new Error(`claude: ${String(out.result ?? "答えの形が違います").slice(0, 160)}`);
  const tagOf = (v) => /B\d+/.exec(String(v.tag))?.[0];
  return Object.fromEntries(out.structured_output.results.filter((v) => tags.includes(tagOf(v)))
    .map((v) => [bots[tags.indexOf(tagOf(v))].id, {
      summary: String(v.summary ?? "").trim().replace(/。$/, ""),
      points: (v.points ?? []).map((x) => String(x).trim().replace(/。$/, "")).filter(Boolean).slice(0, 3),
    }]));
}

/** Where each issue is talked about in Slack: a Map from the issue's key (upper case) to its
 *  thread's URL. Read from `data/issue-map/slack-threads.jsonl`, one `{"issue": "...", "thread": "..."}`
 *  per line (a later line for the same issue wins); the bots append to it. Other lines are skipped. */
export async function slackThreads() {
  const text = await readTextFile(`${appHome()}/data/issue-map/slack-threads.jsonl`);
  const map = new Map();
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let row = null;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row?.issue === "string" && /^https:\/\/[\w.-]+\.slack\.com\/archives\//.test(row?.thread ?? "")) map.set(row.issue.toUpperCase(), row.thread);
  }
  return map;
}

// What Claude answers for each thread it reads.
const VERDICTS = JSON.stringify({
  type: "object", required: ["results"],
  properties: { results: { type: "array", items: { type: "object", required: ["key", "waiting", "reason", "latest"],
    properties: { key: { type: "string" }, waiting: { type: "boolean" }, reason: { type: "string" }, latest: { type: "string" } } } } },
});
const JUDGE_BATCH = 8;

/** Whether each issue's Slack thread is stopped waiting for `me`'s decision or answer, judged by
 *  Claude (Haiku) reading it through Claude's Slack connector: `{ KEY: { waiting, reason, latest } }`.
 *  Waiting means the work can't go on without the answer: an offer left to the person, or a next
 *  step already set, isn't. `latest` is the ts of the thread's last post, "" when Claude gave none.
 *  `threads` is `[{ key, url }]`, read eight to a call, the calls side by side (about 40 s and
 *  $0.014 a thread). The session isn't saved, so it never shows on the map as a headless session. */
export async function judgeWaiting(threads, me) {
  const batches = [];
  for (let i = 0; i < threads.length; i += JUDGE_BATCH) batches.push(threads.slice(i, i + JUDGE_BATCH));
  const answers = await Promise.all(batches.map(async (list) => {
    const ask = `次の Slack スレッドをそれぞれ slack_read_thread で読み、最新の流れが ${me} さん本人の判断・返事を待って止まっているかを判定して。`
      + `Bot や他の人が ${me} さんに確認・承認・選択を求めていて、${me} さんが答えないと次の作業が進まないときだけ waiting=true。`
      + `「お任せします」のような任意の提案や、答えなくても次の予定（リマインドや作業の続き）が決まっているものは waiting=false。`
      + `reason は 40 字以内の日本語。latest はそのスレッドの最後の投稿の Message TS（返信がなければ親投稿のもの）をそのまま。\n`
      + list.map((x) => `- ${x.key}: ${x.url}`).join("\n");
    const r = await exec("claude", ["-p", "--model", "haiku", "--no-session-persistence", "--allowedTools", "mcp__claude_ai_Slack__slack_read_thread",
      "--output-format", "json", "--json-schema", VERDICTS, ask], { cwd: "/tmp", timeout: 600000 });
    if (r.code !== 0) throw new Error(`claude: ${(r.stderr.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 160)}`);
    const out = JSON.parse(r.stdout);
    if (out.is_error || !Array.isArray(out.structured_output?.results)) throw new Error(`claude: ${String(out.result ?? "答えの形が違います").slice(0, 160)}`);
    return out.structured_output.results;
  }));
  // Only the threads asked about count, by the key as asked.
  const asked = new Set(threads.map((x) => x.key));
  return Object.fromEntries(answers.flat().filter((v) => asked.has(String(v.key).toUpperCase()))
    .map((v) => [String(v.key).toUpperCase(), { waiting: v.waiting === true, reason: String(v.reason ?? ""), latest: String(v.latest ?? "") }]));
}

/** me.json: who the person is, kept out of the repository. `name` is how Slack threads name
 *  them (for judging what waits on them); `personalProjects` are the starts of project names that
 *  go on the personal sheet; `botChannels` the Slack channels (`{ id, name }`) the bots post to,
 *  whose threads the bots view lists, opened at `slackWorkspace` (`<it>.slack.com`); `customize` the
 *  `{ tab, session }` the bar's カスタマイズ opens (a tab of that name, else that Claude Code session
 *  resumed in a new one, started in the home folder). Missing file:
 *  none of them. */
export async function personalSettings() {
  const text = await readTextFile(`${appHome()}/mods/issue-map/me.json`);
  const { name = "", personalProjects = [], botChannels = [], slackWorkspace = "", customize = null } = text ? JSON.parse(text) : {};
  return {
    name: String(name),
    customize: typeof customize?.tab === "string" && typeof customize?.session === "string" ? { tab: customize.tab, session: customize.session } : null,
    slackWorkspace: /^[a-z0-9-]+$/.test(slackWorkspace) ? slackWorkspace : "",
    personalProjects: personalProjects.filter((x) => typeof x === "string"),
    botChannels: botChannels.filter((c) => /^[CG][A-Z0-9]+$/.test(c?.id ?? "")).map((c) => ({ id: c.id, name: String(c.name ?? c.id) })),
  };
}

const CHANNEL_THREADS = JSON.stringify({
  type: "object", required: ["results"],
  properties: { results: { type: "array", items: { type: "object", required: ["channel", "ts", "author", "user", "text", "replies", "latest", "reactions"],
    properties: { channel: { type: "string" }, ts: { type: "string" }, author: { type: "string" }, user: { type: "string" }, text: { type: "string" },
      replies: { type: "integer" }, latest: { type: "string" }, reactions: { type: "array", items: { type: "string" } } } } } },
});

/** The latest posts of Slack channels `channels` (`[{ id, name }]`) and their threads, read by Claude
 *  (Haiku) through Claude's Slack connector, newest first: `[{ channel, ts, author, user, text,
 *  replies, latestAt, reactions }]`. `channel` is its id, `user` the poster's Slack user id, `text`
 *  the post's start (Claude cuts it), `latestAt` the last reply's time (ms; the post's own without
 *  replies), `reactions` the names of the reactions on the post (no colons). A call a channel, side by side (about 40 s). */
export async function channelThreads(channels, perChannel = 25) {
  const lists = await Promise.all(channels.map((c) => channelPosts(c, perChannel)));
  return lists.flat().sort((a, b) => Number(b.ts) - Number(a.ts));
}

// One channel's posts, for channelThreads.
async function channelPosts(c, perChannel) {
  const ask = `次の Slack チャンネルを slack_read_channel（limit ${perChannel}）で読み、親投稿を 1 件 1 行で返して。`
    + `channel はチャンネル ID、ts は Message TS をそのまま、author は投稿者の表示名、user は投稿者のユーザー ID（"(U...)" の U...）、text は投稿の本文の最初の 120 字ほど（Slack の記法 <url|文字> は文字だけに、改行は空白に）、`
    + `replies はスレッドの返信数（なければ 0）、latest は最後の返信の時刻（"Thread: N replies (latest: ...)" の ... をそのまま。返信がなければ ""）、`
    + `reactions は "Reactions:" に並ぶリアクションの名前（コロンと件数は付けない。なければ []）。\n`
    + `- ${c.id}（#${c.name}）`;
  const r = await exec("claude", ["-p", "--model", "haiku", "--no-session-persistence", "--allowedTools", "mcp__claude_ai_Slack__slack_read_channel",
    "--output-format", "json", "--json-schema", CHANNEL_THREADS, ask], { cwd: "/tmp", timeout: 600000 });
  if (r.code !== 0) throw new Error(`claude: ${(r.stderr.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 160)}`);
  const out = JSON.parse(r.stdout);
  if (out.is_error || !Array.isArray(out.structured_output?.results)) throw new Error(`claude: ${String(out.result ?? "答えの形が違います").slice(0, 160)}`);
  // "2026-12-03 22:52:24 JST" → ms; anything else falls back to the post's own time.
  const jst = (s) => { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s ?? ""); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5], +m[6]) : null; };
  return out.structured_output.results
    .filter((x) => x.channel === c.id && /^\d+\.\d+$/.test(x.ts))
    // Slack's emoji codes and bold marks are left out of the text.
    .map((x) => ({ channel: x.channel, ts: x.ts, author: String(x.author ?? ""), user: String(x.user ?? ""), text: String(x.text ?? "").replace(/:[a-z0-9_+-]+:/g, "").replace(/\*/g, "").trim(),
      replies: Math.max(0, x.replies | 0), latestAt: jst(x.latest) ?? Math.round(Number(x.ts) * 1000),
      reactions: [...new Set((Array.isArray(x.reactions) ? x.reactions : []).map((r) => String(r).replace(/^:|:$/g, "").replace(/\s*\(\d+\)$/, "")).filter(Boolean))] }));
}

const POSTERS = JSON.stringify({
  type: "object", required: ["results"],
  properties: { results: { type: "array", items: { type: "object", required: ["post", "user"], properties: { post: { type: "string" }, user: { type: "string" } } } } },
});

/** Who posted each of `posts` (`[{ channel, thread, post }]`, a reply's ts and its thread's), as
 *  Slack shows it: `{ post: userId }`, read by Claude (Haiku) through Claude's Slack connector, one
 *  reply a read. A bot's own posts tell which Slack user it posts as. */
export async function slackPosters(posts) {
  // The thread read from just before the post: the parent, then that post.
  const before = (ts) => { const [s, u] = ts.split("."); return Number(u) > 0 ? `${s}.${String(Number(u) - 1).padStart(u.length, "0")}` : `${Number(s) - 1}.999999`; };
  const ask = `次の Slack の投稿それぞれについて、slack_read_thread を channel_id・message_ts（スレッド）・oldest・limit 2 で呼び、`
    + `Message TS が post の投稿の投稿者ユーザー ID（"(U...)" の U...）を返して。見つからなければ user は ""。\n`
    + posts.map((x) => `- post ${x.post}: channel_id ${x.channel}, message_ts ${x.thread}, oldest ${before(x.post)}`).join("\n");
  const r = await exec("claude", ["-p", "--model", "haiku", "--no-session-persistence", "--allowedTools", "mcp__claude_ai_Slack__slack_read_thread",
    "--output-format", "json", "--json-schema", POSTERS, ask], { cwd: "/tmp", timeout: 300000 });
  if (r.code !== 0) throw new Error(`claude: ${(r.stderr.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 160)}`);
  const out = JSON.parse(r.stdout);
  if (out.is_error || !Array.isArray(out.structured_output?.results)) throw new Error(`claude: ${String(out.result ?? "答えの形が違います").slice(0, 160)}`);
  const asked = new Set(posts.map((x) => x.post));
  return Object.fromEntries(out.structured_output.results.filter((x) => asked.has(x.post) && /^[UW][A-Z0-9]+$/.test(x.user)).map((x) => [x.post, x.user]));
}

const THREAD_NOTE = JSON.stringify({
  type: "object", required: ["summary", "next", "waiting"],
  properties: { summary: { type: "string" }, next: { type: "array", items: { type: "string" } }, waiting: { type: "boolean" } },
});

/** One Slack thread in Claude's (Haiku's) words, read through Claude's Slack connector:
 *  `{ summary, next, waiting }`. `summary` what the replies came to, `next` what `me` should do
 *  next (empty: nothing), `waiting` whether the thread stops on `me`'s answer or decision. */
export async function threadNote(channel, ts, me) {
  const who = me || "このワークスペースの持ち主";
  const ask = `Slack のスレッド（チャンネル ${channel}、親投稿の Message TS ${ts}）を slack_read_thread で読み、日本語で答えて。`
    + `summary: 親投稿と返信で何が話され、どこまで進み、今どうなっているか（3〜5 文、新しい流れを中心に）。`
    + `next: ${who} さんが次にやるべきこと（具体的に 1 件 1 文、最大 3 件。やることがなければ []）。`
    + `waiting: Bot や他の人が ${who} さんに確認・承認・選択を求めていて、答えないと先に進まないときだけ true。`;
  const r = await exec("claude", ["-p", "--model", "haiku", "--no-session-persistence", "--allowedTools", "mcp__claude_ai_Slack__slack_read_thread",
    "--output-format", "json", "--json-schema", THREAD_NOTE, ask], { cwd: "/tmp", timeout: 300000 });
  if (r.code !== 0) throw new Error(`claude: ${(r.stderr.trim().split("\n").pop() || `exit ${r.code}`).slice(0, 160)}`);
  const out = JSON.parse(r.stdout);
  const o = out.structured_output;
  if (out.is_error || typeof o?.summary !== "string") throw new Error(`claude: ${String(out.result ?? "答えの形が違います").slice(0, 160)}`);
  return { summary: o.summary, next: (Array.isArray(o.next) ? o.next : []).map(String).filter(Boolean), waiting: o.waiting === true };
}

// Where the colors fixed for projects are kept: in data/, since the map writes it and a write in
// the mod's own folder reloads the mod. A file made by hand in that folder counts until then.
const PROJECT_COLORS_FILE = "data/issue-map/project-colors.json";
const projectColorsText = async () => (await readTextFile(`${appHome()}/${PROJECT_COLORS_FILE}`)) ?? readTextFile(`${appHome()}/mods/issue-map/project-colors.json`);

/** project-colors.json, ready to use: `colorOf(projectName)` is the color the person fixed for
 *  that project (#rrggbb), or null when it has none and keeps its automatic one. */
export async function projectColors() {
  const text = await projectColorsText();
  const rows = ((text ? JSON.parse(text) : {}).colors ?? [])
    .filter((r) => typeof r?.project === "string" && /^#[0-9a-f]{6}$/i.test(r?.color ?? ""))
    .map((r) => ({ project: new RegExp(r.project, "i"), color: r.color }));
  return (name) => rows.find((r) => r.project.test(name ?? ""))?.color ?? null;
}

/** Fixes project `name`'s color (`hex` null: its automatic color again). The entries that fit the
 *  name now give way to one for this name alone, first, so it wins. */
export async function setProjectColor(name, hex) {
  const text = await projectColorsText();
  const file = text ? JSON.parse(text) : {};
  const rest = (file.colors ?? []).filter((r) => typeof r?.project !== "string" || !new RegExp(r.project, "i").test(name));
  const exact = `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
  file.colors = hex ? [{ project: exact, color: hex }, ...rest] : rest;
  await fs.mkdir(`${appHome()}/data/issue-map`, { recursive: true });
  await fs.writeFile(`${appHome()}/${PROJECT_COLORS_FILE}`, JSON.stringify(file, null, 2));
}
