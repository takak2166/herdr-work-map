// Where the map's projects and issues come from: one source per install, chosen in the guide the
// map shows first (setup.js) and kept in shared state as `issue-map.source`:
//   { kind: "linear" }
//   { kind: "github", owner, ownerType: "organization" | "user" }   GitHub Projects of that owner
//   { kind: "notion", projects, tasks, me, columns? }                 a Project DB and a Task DB
// Every source gives the map issues of one shape (see `slim` in data.js), so the map draws them
// alike; what a source doesn't have (milestones, project updates, comments to write) stays empty.

import { exec, shared } from "herdr";
import { linearKey, linearWriteKey, assignToMe, fetchIssues as linearIssues, searchProjects as linearProjects, fetchIssueDetail as linearIssue,
  fetchProjectDetail as linearProject, postComment as linearComment, linearTarget } from "./data.js";
import { readSecret } from "./secret.js";

export const SOURCES = {
  linear: { name: "Linear", note: "自分の Issue と、自分が Lead の Project・足した Project の Issue を出します。API キーが要ります" },
  github: { name: "GitHub", note: "GitHub Projects の Issue を出します。gh のログインを使います" },
  notion: { name: "Notion", note: "Project の DB と、それにつながる Task の DB を出します。インテグレーションのトークンが要ります" },
};

export const sourceNow = () => shared("issue-map.source") ?? null;
/** What the map reads by: a different one means its issues and added projects are another source's. */
export const sourceKey = (s = sourceNow()) => (!s ? "" : s.kind === "github" ? `github:${s.owner}` : s.kind === "notion" ? `notion:${s.tasks}` : s.kind);
/** How the source is named on the map: "Linear", "GitHub（owner）", "Notion". */
export const sourceLabel = (s = sourceNow()) => (!s ? "" : s.kind === "github" ? `GitHub（${s.owner}）` : SOURCES[s.kind]?.name ?? s.kind);

// Completed issues stay on the map this long (as Linear's do).
const DONE_DAYS = 14;
const since = () => new Date(Date.now() - DONE_DAYS * 86400000).toISOString();
const PR_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/;

/** The source's reader: `issues(extra)`, `projects(text)`, `issue(id)`, `project(id, slug)`, `target(url)`,
 *  and `comment(issueId, body, parent)` and `assign(issueId)` (to the person; their name) where the map
 *  can write them (Linear only). */
export function sourceApi(s = sourceNow()) {
  if (s?.kind === "github") return github(s);
  if (s?.kind === "notion") return notion(s);
  return linear;
}

// ---- Linear -----------------------------------------------------------------

async function linearKeyOrThrow() {
  const key = await linearKey();
  if (!key) throw new Error("Linear の API キーが見つかりません。マップの右上「データの元」から入れ直してください。");
  return key;
}

const linear = {
  issues: async (extra) => linearIssues(await linearKeyOrThrow(), extra.map((p) => p.id)),
  projects: async (text) => linearProjects(await linearKeyOrThrow(), text),
  issue: async (id) => linearIssue(await linearKeyOrThrow(), id),
  project: async (id, slug) => linearProject(await linearKeyOrThrow(), id, slug),
  comment: async (id, body, parent) => linearComment(await linearKeyOrThrow(), id, body, parent),
  assign: async (id) => {
    const key = await linearKeyOrThrow();
    return assignToMe(key, (await linearWriteKey()) ?? key, id);
  },
  target: linearTarget,
};

// ---- GitHub -----------------------------------------------------------------

async function gql(query, vars = {}) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === "string" ? "-f" : "-F", `${k}=${v}`);
  const r = await exec("gh", args, { timeout: 60000 });
  const body = (() => { try { return JSON.parse(r.stdout); } catch { return null; } })();
  const message = body?.errors?.[0]?.message ?? (r.code !== 0 ? r.stderr.trim().split("\n")[0] : null);
  if (message) throw new Error(/read:project|INSUFFICIENT_SCOPES/i.test(message)
    ? "GitHub: gh に Projects を読む権限がありません。ターミナルで gh auth refresh -s read:project を実行してください"
    : `GitHub: ${message}`);
  return body.data;
}

// The single-select colors GitHub names, as the map draws them.
const GH_COLORS = { GRAY: "#8b949e", BLUE: "#4493f8", GREEN: "#3fb950", YELLOW: "#d29922", ORANGE: "#db6d28", RED: "#f85149", PINK: "#db61a2", PURPLE: "#a371f7" };
const GH_ISSUE = `
  id number title url state stateReason closedAt
  repository { name }
  assignees(first: 5) { nodes { login name } }
  milestone { id title dueOn number }
  blockedBy(first: 10) { nodes { id number state repository { name } } }
  blocking(first: 10) { nodes { id number state repository { name } } }
  closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { url } }
  projectItems(first: 5) { nodes { project { id title closed }
    fieldValues(first: 20) { nodes {
      ... on ProjectV2ItemFieldSingleSelectValue { name color optionId field { ... on ProjectV2SingleSelectField { name options { id } } } }
      ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } } } } } }`;
const ghKey = (i) => `${i.repository.name}#${i.number}`;
const ghRelated = (i) => ({ id: i.id, key: ghKey(i), closed: i.state === "CLOSED" });

// An open issue's state is its project's Status: named like one, else placed by its option's
// position (the first is not started, the last done, the rest under way).
function ghState(issue, item) {
  if (issue.state === "CLOSED") return issue.stateReason === "COMPLETED" ? { name: "Closed", type: "completed", color: GH_COLORS.PURPLE } : { name: "Not planned", type: "canceled", color: GH_COLORS.GRAY };
  const status = item?.fieldValues.nodes.find((v) => v.field?.name === "Status" && v.optionId);
  if (!status) return { name: "Open", type: "unstarted", color: GH_COLORS.GREEN };
  const options = status.field.options ?? [];
  const at = options.findIndex((o) => o.id === status.optionId);
  const type = /backlog|icebox/i.test(status.name) ? "backlog"
    : /done|完了|closed/i.test(status.name) ? "completed"
    : /progress|review|doing|進行|作業中|レビュー/i.test(status.name) ? "started"
    : at <= 0 ? "unstarted" : at === options.length - 1 ? "completed" : "started";
  return { name: status.name, type, color: GH_COLORS[status.color] ?? GH_COLORS.GRAY };
}

// A project's date field that reads as a due date, else the milestone's.
const DUE_FIELD = /target|due|end|期日|締切|期限|終了/i;

function ghSlim(issue, me, prefer) {
  const items = (issue.projectItems?.nodes ?? []).filter((x) => x.project && !x.project.closed);
  const item = items.find((x) => prefer.has(x.project.id)) ?? items[0] ?? null;
  const due = item?.fieldValues.nodes.find((v) => v.date && DUE_FIELD.test(v.field?.name ?? ""))?.date ?? issue.milestone?.dueOn?.slice(0, 10) ?? null;
  const assignees = issue.assignees?.nodes ?? [];
  return {
    id: issue.id,
    key: ghKey(issue),
    // `#12` alone finds it too (a tab named "#12", a branch "12-fix-login").
    previous: [`#${issue.number}`],
    title: issue.title,
    url: issue.url,
    order: issue.number,
    state: ghState(issue, item),
    project: item ? { id: item.project.id, name: item.project.title, color: null, identifier: null } : null,
    mine: assignees.some((a) => a.login === me),
    assignee: assignees[0] ? assignees[0].name || assignees[0].login : null,
    due,
    milestone: issue.milestone ? { id: issue.milestone.id, name: issue.milestone.title, date: issue.milestone.dueOn?.slice(0, 10) ?? null, order: issue.milestone.number ?? 0 } : null,
    blockedBy: (issue.blockedBy?.nodes ?? []).map(ghRelated),
    blocking: (issue.blocking?.nodes ?? []).map(ghRelated),
    prs: (issue.closedByPullRequestsReferences?.nodes ?? []).map((p) => p.url).filter((u) => PR_URL.test(u)),
  };
}

// Left off the map: not planned, and closed before DONE_DAYS ago.
const ghShown = (i) => i.state === "OPEN" || (i.stateReason === "COMPLETED" && (i.closedAt ?? "") > since());

function github(s) {
  const owner = s.ownerType === "user" ? "user" : "organization";
  return {
    async issues(extra) {
      const prefer = new Set(extra.map((p) => p.id));
      const found = new Map();
      const { viewer } = await gql("{ viewer { login } }");
      const add = (i) => { if (i?.__typename === "Issue" && ghShown(i)) found.set(i.id, ghSlim(i, viewer.login, prefer)); };
      // Every issue of the projects added.
      for (const p of extra) {
        let after = null;
        for (let page = 0; page < 3; page++) {
          const d = await gql(`query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { items(first: 100, after: $after) {
            nodes { content { __typename ... on Issue { ${GH_ISSUE} } } } pageInfo { hasNextPage endCursor } } } } }`, after ? { id: p.id, after } : { id: p.id });
          const items = d.node?.items;
          if (!items) break;
          for (const it of items.nodes) add(it.content);
          if (!items.pageInfo.hasNextPage) break;
          after = items.pageInfo.endCursor;
        }
      }
      // Yours under the owner: open, and closed of late.
      const scope = `${owner === "user" ? "user" : "org"}:${s.owner}`;
      for (const q of [`is:issue is:open assignee:@me ${scope}`, `is:issue is:closed reason:completed assignee:@me ${scope} closed:>=${since().slice(0, 10)}`]) {
        const d = await gql(`query($q: String!) { search(query: $q, type: ISSUE, first: 100) { nodes { __typename ... on Issue { ${GH_ISSUE} } } } }`, { q });
        for (const i of d.search.nodes) add(i);
      }
      return [...found.values()];
    },
    async projects(text) {
      const d = await gql(`query($o: String!, $q: String!) { ${owner}(login: $o) { projectsV2(first: 30, query: $q, orderBy: { field: UPDATED_AT, direction: DESC }) {
        nodes { id title closed shortDescription } } } }`, { o: s.owner, q: text });
      return (d[owner]?.projectsV2?.nodes ?? []).filter((p) => !p.closed)
        .map((p) => ({ id: p.id, name: p.title, identifier: null, color: null, status: null, lead: null }));
    },
    // By its id, or by its URL (a link in the drawer).
    async issue(id) {
      const fields = `... on Issue { id number title url body createdAt updatedAt repository { name } author { login }
        assignees(first: 3) { nodes { login name } } labels(first: 20) { nodes { name color } } state stateReason
        projectItems(first: 5) { nodes { project { id title closed } fieldValues(first: 20) { nodes {
          ... on ProjectV2ItemFieldSingleSelectValue { name color optionId field { ... on ProjectV2SingleSelectField { name options { id } } } } } } } }
        comments(first: 100) { nodes { id body createdAt lastEditedAt url author { login } } } }`;
      const d = /^https:/.test(id) ? await gql(`query($u: URI!) { resource(url: $u) { ${fields} } }`, { u: id }) : await gql(`query($id: ID!) { node(id: $id) { ${fields} } }`, { id });
      const n = d.resource ?? d.node;
      if (!n?.number) throw new Error("GitHub: この Issue が見つかりません");
      const item = (n.projectItems?.nodes ?? []).find((x) => x.project && !x.project.closed) ?? null;
      const assignee = n.assignees.nodes[0];
      return {
        id: n.id, key: ghKey(n), title: n.title, url: n.url, description: n.body ?? "",
        createdAt: n.createdAt, updatedAt: n.updatedAt, due: null, priority: null,
        state: ghState(n, item), assignee: assignee ? assignee.name || assignee.login : null, creator: n.author?.login ?? null,
        project: item?.project.title ?? null,
        labels: n.labels.nodes.map((l) => ({ name: l.name, color: `#${l.color}` })),
        comments: n.comments.nodes.map((c) => ({ id: c.id, body: c.body ?? "", at: c.createdAt, edited: Boolean(c.lastEditedAt), url: c.url, parent: null, user: c.author?.login ?? "（不明）", bot: false })),
      };
    },
    async project(id, slug) {
      const fields = `... on ProjectV2 { id title url shortDescription readme updatedAt }`;
      const m = /^https:\/\/github\.com\/(orgs|users)\/([^/]+)\/projects\/(\d+)/.exec(slug ?? "");
      const d = id ? await gql(`query($id: ID!) { node(id: $id) { ${fields} } }`, { id })
        : m ? await gql(`query($o: String!, $n: Int!) { ${m[1] === "users" ? "user" : "organization"}(login: $o) { projectV2(number: $n) { ${fields} } } }`, { o: m[2], n: Number(m[3]) })
        : null;
      const p = d?.node ?? d?.organization?.projectV2 ?? d?.user?.projectV2;
      if (!p?.title) throw new Error("GitHub: この Project が見つかりません");
      return {
        id: p.id, name: p.title, identifier: null, url: p.url, summary: p.shortDescription ?? "", content: p.readme ?? "",
        status: null, lead: null, start: null, target: null, progress: null, updatedAt: p.updatedAt, milestones: [], updates: null,
      };
    },
    target(url) {
      if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(url ?? "")) {
        const [, repo, n] = /\/([^/]+)\/issues\/(\d+)$/.exec(url);
        return { kind: "issue", key: `${repo}#${n}`, id: url };
      }
      if (/^https:\/\/github\.com\/(orgs|users)\/[^/]+\/projects\/\d+/.test(url ?? "")) return { kind: "project", slug: url };
      return null;
    },
  };
}

// ---- Notion -----------------------------------------------------------------

const NOTION_VERSION = "2022-06-28";
const bare = (id) => String(id ?? "").replace(/-/g, "");

/** One call to Notion's API; waits and tries again when Notion asks to slow down (three a second). */
export async function notionCall(token, path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://api.notion.com/v1/${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 429 && attempt < 3) { await exec("sleep", [String(Number(res.headers.get("retry-after")) || 1)]); continue; }
    const out = await res.json();
    if (!res.ok) throw new Error(`Notion: ${out?.message ?? `HTTP ${res.status}`}`);
    return out;
  }
}

async function notionToken() {
  const token = await readSecret("notion");
  if (!token) throw new Error("Notion のトークンが見つかりません。マップの右上「データの元」から入れ直してください。");
  return token;
}

// Notion's option colors, as the map draws them.
const NOTION_COLORS = { default: "#8b949e", gray: "#9b9a97", brown: "#a27763", orange: "#d9730d", yellow: "#cb912f", green: "#448361", blue: "#337ea9", purple: "#9065b0", pink: "#c14c8a", red: "#d44c47" };
const notionColor = (c) => NOTION_COLORS[c] ?? NOTION_COLORS.default;

/** Which columns of the two databases the map reads: found by their type, or by the name the
 *  person gave in `columns` (`{ status, assignee, due, project, id }`). `id` is null when the Task DB
 *  has no unique ID column, which the map needs to tie agents to tasks. */
export function notionColumns(tasks, projects, columns = {}) {
  const pick = (db, type, name, test) => {
    const props = Object.entries(db.properties).map(([key, p]) => ({ ...p, key }));
    if (name) return props.find((p) => p.key === name) ?? null;
    const typed = props.filter((p) => (Array.isArray(type) ? type.includes(p.type) : p.type === type));
    return (test && typed.find((p) => test(p))) ?? typed[0] ?? null;
  };
  const isStatus = (p) => p.type === "status" || /status|状態|ステータス/i.test(p.key);
  const toSelf = (re) => (p) => bare(p.relation?.database_id) === bare(tasks.id) && re.test(p.key);
  return {
    title: pick(tasks, "title"),
    status: pick(tasks, ["status", "select"], columns.status, isStatus),
    assignee: pick(tasks, "people", columns.assignee),
    due: pick(tasks, "date", columns.due, (p) => /due|期日|締切|期限|deadline/i.test(p.key)),
    project: pick(tasks, "relation", columns.project, (p) => bare(p.relation?.database_id) === bare(projects.id)),
    id: pick(tasks, "unique_id", columns.id),
    blockedBy: pick(tasks, "relation", null, toSelf(/blocked|ブロックされ/i)),
    blocking: pick(tasks, "relation", null, toSelf(/blocking|ブロック中|ブロックして/i)),
    projectTitle: pick(projects, "title"),
    projectStatus: pick(projects, ["status", "select"], null, isStatus),
    projectLead: pick(projects, "people"),
    projectDate: pick(projects, "date"),
  };
}
// Keeps the column only when it really is one of the right kind (a name given in `columns` may
// point at another type).
const ok = (col, ...types) => (col && types.includes(col.type) ? col : null);

const plain = (rich) => (rich ?? []).map((r) => r.plain_text).join("");
const titleOf = (page, col) => plain(page.properties?.[col?.key]?.title) || "（無題）";

// A status option's state: Notion's status groups are To-do, In progress and Complete, in that order.
function notionState(value, col) {
  const option = value?.status ?? value?.select ?? null;
  if (!option) return { name: "未設定", type: "unstarted", color: NOTION_COLORS.default };
  const groups = col?.status?.groups ?? [];
  const at = groups.findIndex((g) => g.option_ids?.includes(option.id));
  const type = at === -1 ? (/done|完了/i.test(option.name) ? "completed" : /progress|進行|作業中|レビュー/i.test(option.name) ? "started" : "unstarted")
    : at === 0 ? "unstarted" : at === groups.length - 1 ? "completed" : "started";
  return { name: option.name, type, color: notionColor(option.color) };
}

function notionKey(page, col) {
  const u = page.properties?.[col?.key]?.unique_id;
  if (!u || u.number == null) return null;
  return u.prefix ? `${u.prefix}-${u.number}` : `#${u.number}`;
}

async function notionSchemas(token, s) {
  const [tasks, projects] = await Promise.all([notionCall(token, `databases/${s.tasks}`), notionCall(token, `databases/${s.projects}`)]);
  return { tasks, projects, cols: notionColumns(tasks, projects, s.columns) };
}

// The text of a page as Markdown: its first hundred blocks, the kinds a task's text is made of.
async function notionMarkdown(token, id) {
  const { results } = await notionCall(token, `blocks/${id}/children?page_size=100`);
  const line = (b) => {
    const v = b[b.type] ?? {};
    const text = plain(v.rich_text);
    switch (b.type) {
      case "heading_1": return `# ${text}`;
      case "heading_2": return `## ${text}`;
      case "heading_3": return `### ${text}`;
      case "bulleted_list_item": return `- ${text}`;
      case "numbered_list_item": return `1. ${text}`;
      case "to_do": return `- [${v.checked ? "x" : " "}] ${text}`;
      case "quote": case "callout": return `> ${text}`;
      case "code": return `\`\`\`${v.language ?? ""}\n${text}\n\`\`\``;
      case "divider": return "---";
      case "bookmark": case "embed": case "link_preview": return v.url ?? "";
      default: return text;
    }
  };
  return results.map(line).join("\n\n");
}

function notion(s) {
  return {
    async issues(extra) {
      const token = await notionToken();
      const { cols } = await notionSchemas(token, s);
      if (!cols.id) throw new Error("Notion: Task の DB に ID の列（unique ID）がありません。Notion で足してください。");
      const assignee = ok(cols.assignee, "people"), project = ok(cols.project, "relation");
      const or = [
        ...(assignee && s.me ? [{ property: assignee.key, people: { contains: s.me } }] : []),
        ...(project ? extra.map((p) => ({ property: project.key, relation: { contains: p.id } })) : []),
      ];
      if (or.length === 0) return [];
      const pages = [];
      let cursor;
      for (let page = 0; page < 3; page++) {
        const d = await notionCall(token, `databases/${s.tasks}/query`, {
          filter: { or }, sorts: [{ timestamp: "last_edited_time", direction: "descending" }], page_size: 100, ...(cursor ? { start_cursor: cursor } : {}),
        });
        pages.push(...d.results);
        if (!d.has_more) break;
        cursor = d.next_cursor;
      }
      // The projects' names: the added ones are known, the rest read once each.
      const names = new Map(extra.map((p) => [bare(p.id), p.name]));
      const projectOf = (page) => page.properties?.[project?.key]?.relation?.[0]?.id ?? null;
      for (const id of new Set(pages.map(projectOf).filter(Boolean))) {
        if (names.has(bare(id))) continue;
        const p = await notionCall(token, `pages/${id}`);
        names.set(bare(id), plain(Object.values(p.properties).find((x) => x.type === "title")?.title) || "（無題）");
      }
      const keys = new Map(pages.map((p) => [bare(p.id), notionKey(p, cols.id)]));
      const related = (page, col) => (page.properties?.[col?.key]?.relation ?? []).map((r) => {
        const other = pages.find((p) => bare(p.id) === bare(r.id));
        return { id: r.id, key: keys.get(bare(r.id)) ?? "", closed: other ? notionState(other.properties[cols.status?.key], cols.status).type === "completed" : false };
      });
      const fresh = since();
      return pages.map((page) => {
        const state = notionState(page.properties[cols.status?.key], cols.status);
        const people = page.properties[assignee?.key]?.people ?? [];
        const pid = projectOf(page);
        return {
          id: page.id, key: keys.get(bare(page.id)), previous: [], title: titleOf(page, cols.title), url: page.url, order: 0, state,
          project: pid ? { id: pid, name: names.get(bare(pid)) ?? "（無題）", color: null, identifier: null } : null,
          mine: people.some((u) => bare(u.id) === bare(s.me)),
          assignee: people[0]?.name ?? null,
          due: ok(cols.due, "date") ? page.properties[cols.due.key]?.date?.start?.slice(0, 10) ?? null : null,
          milestone: null,
          blockedBy: related(page, cols.blockedBy),
          blocking: related(page, cols.blocking),
          prs: Object.values(page.properties).filter((p) => p.type === "url" && PR_URL.test(p.url ?? "")).map((p) => p.url),
          edited: page.last_edited_time,
        };
      }).filter((n) => n.key && (n.state.type !== "completed" || n.edited > fresh)).map(({ edited, ...n }) => n);
    },
    async projects(text) {
      const token = await notionToken();
      const { cols } = await notionSchemas(token, s);
      const d = await notionCall(token, `databases/${s.projects}/query`, {
        ...(text && cols.projectTitle ? { filter: { property: cols.projectTitle.key, title: { contains: text } } } : {}),
        sorts: [{ timestamp: "last_edited_time", direction: "descending" }], page_size: 30,
      });
      return d.results.map((p) => {
        const state = cols.projectStatus ? notionState(p.properties[cols.projectStatus.key], cols.projectStatus) : null;
        return { id: p.id, name: titleOf(p, cols.projectTitle), identifier: null, color: null, done: state?.type === "completed",
          status: state ? { name: state.name, color: state.color } : null, lead: p.properties[cols.projectLead?.key]?.people?.[0]?.name ?? null };
      }).filter((p) => !p.done);
    },
    async issue(id) {
      const token = await notionToken();
      const [{ cols }, page, comments] = await Promise.all([notionSchemas(token, s), notionCall(token, `pages/${id}`), notionCall(token, `comments?block_id=${id}&page_size=100`)]);
      const description = await notionMarkdown(token, id);
      const people = page.properties[ok(cols.assignee, "people")?.key]?.people ?? [];
      const labels = Object.values(page.properties).filter((p) => p.type === "multi_select").flatMap((p) => p.multi_select.map((o) => ({ name: o.name, color: notionColor(o.color) })));
      return {
        id: page.id, key: notionKey(page, cols.id) ?? "", title: titleOf(page, cols.title), url: page.url, description,
        createdAt: page.created_time, updatedAt: page.last_edited_time, due: null, priority: null,
        state: notionState(page.properties[cols.status?.key], cols.status), assignee: people[0]?.name ?? null, creator: page.created_by?.name ?? null,
        project: null, labels,
        comments: comments.results.map((c) => ({ id: c.id, body: plain(c.rich_text), at: c.created_time, edited: false, url: null, parent: null, user: c.created_by?.name ?? "（不明）", bot: false })),
      };
    },
    async project(id) {
      const token = await notionToken();
      const [{ cols }, page] = await Promise.all([notionSchemas(token, s), notionCall(token, `pages/${id}`)]);
      const date = page.properties[cols.projectDate?.key]?.date;
      const state = cols.projectStatus ? notionState(page.properties[cols.projectStatus.key], cols.projectStatus) : null;
      return {
        id: page.id, name: titleOf(page, cols.projectTitle), identifier: null, url: page.url, summary: "", content: await notionMarkdown(token, id),
        status: state ? { name: state.name, color: state.color } : null, lead: page.properties[cols.projectLead?.key]?.people?.[0]?.name ?? null,
        start: date?.start?.slice(0, 10) ?? null, target: (date?.end ?? null)?.slice(0, 10) ?? null, progress: null,
        updatedAt: page.last_edited_time, milestones: [], updates: null,
      };
    },
    // Notion links open in the browser.
    target: () => null,
  };
}
