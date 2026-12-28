// The guide the map shows until a source is chosen (and again from "データの元" on the map): which
// of Linear, GitHub and Notion the map reads, and what it needs for it (a key, an owner, two
// databases and who you are). It saves the choice as shared `issue-map.source` (see source.js).

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, run, setShared } from "herdr";
import { SOURCES, sourceNow, sourceApi, notionCall, notionColumns } from "./source.js";
import { readSecret, saveSecret } from "./secret.js";

const plain = (rich) => (rich ?? []).map((r) => r.plain_text).join("");
const bare = (id) => String(id ?? "").replace(/-/g, "");
const R = { sm: 4, md: 8, lg: 12 };

export function initSetup(v) {
  v.setup = { step: "source", busy: false, error: null, hasKey: false, owners: [], dbs: [], users: [], picks: {}, cols: null };
  v.setupKey = InputState.new({ placeholder: "ここに貼り付け" });
  v.setupKey.set_masked(true);
}

// Runs one step's work with the guide marked busy; a failure is shown under the step.
function work(v, cx, fn) {
  v.setup.busy = true;
  v.setup.error = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try { await fn(); } catch (e) { v.setup.error = String(e?.message ?? e); }
    v.setup.busy = false;
    cx.notify();
  });
}

function go(v, cx, step) {
  const g = v.setup;
  g.step = step;
  g.error = null;
  v.setupKey.set_value("");
  if (step === "linear") work(v, cx, async () => { g.hasKey = Boolean(await readSecret("linear")); });
  if (step === "github") work(v, cx, async () => {
    const me = await exec("gh", ["api", "user", "--jq", ".login"]);
    if (me.code !== 0) throw new Error("gh にログインしていません。ターミナルで gh auth login を実行してから、もう一度開いてください。");
    const orgs = await exec("gh", ["api", "user/orgs", "--jq", ".[].login"]);
    g.owners = [{ owner: me.stdout.trim(), ownerType: "user" }, ...orgs.stdout.split("\n").filter(Boolean).map((o) => ({ owner: o, ownerType: "organization" }))];
  });
  if (step === "notion") work(v, cx, async () => {
    g.hasKey = Boolean(await readSecret("notion"));
    if (g.hasKey) await notionDbs(v);
  });
}

async function notionDbs(v) {
  const token = await readSecret("notion");
  const d = await notionCall(token, "search", { filter: { property: "object", value: "database" }, page_size: 100 });
  v.setup.dbs = d.results.map((db) => ({ ...db, name: plain(db.title) || "（無題）" }));
  v.setup.picks = {};
  if (v.setup.dbs.length === 0) throw new Error("このトークンで読める DB がありません。Notion で Project と Task の DB を開き、「接続」にこのインテグレーションを足してください。");
}

// The issue or project the drawer showed is the last source's: the drawer goes back to the terminal.
function finish(v, source) {
  setShared("issue-map.source", source);
  setShared("issue-map.issue", null);
  run("layout.select", { stack: "drawer-body", child: "drawer-agent" });
  v.setupOpen = false;
}

export function setupView(v, t, cx) {
  const g = v.setup;
  const back = sourceNow() || g.step !== "source";
  const button = (id, label, onClick, primary) => div().id(id).h(28).px(12).flex_none().flex().items_center().rounded(R.sm).cursor_pointer()
    .bg(primary ? t.solid : t.surface).text_color(primary ? t.solid_foreground : t.foreground).border(1).border_color(primary ? t.solid : t.border)
    .hover((s) => s.opacity(0.85)).on_click((_e, cx) => { if (!g.busy) onClick(cx); })
    .child(div().text_size(12).child(label));
  const choice = (id, label, note, onClick, on) => v_flex().id(id).px(12).py(8).gap(2).rounded(8).cursor_pointer()
    .border(1).border_color(on ? t.accent : t.border).bg(on ? t.accent + "1a" : t.surface).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { if (!g.busy) onClick(cx); })
    .child(div().text_size(13).font_medium().text_color(t.foreground).child(label))
    .when(Boolean(note), (el) => el.child(div().text_size(11).text_color(t.muted).child(note)));
  const text = (s) => div().text_size(12).text_color(t.muted).child(s);
  const keyField = (save) => h_flex().gap(8).items_center()
    .child(h_flex().id("setup-key").flex_1().h(28).px(8).items_center().rounded(R.sm).border(1).border_color(t.input).bg(t.background)
      .child(Input.new(v.setupKey).flex_1().h_full().text_size(12).text_color(t.foreground)))
    .child(button("setup-save-key", "保存", save, true));

  const body = [];
  if (g.step === "source") {
    body.push(text("マップに出す Project と Issue を、どこから読みますか？ あとで右上の「データの元」から変えられます。"));
    for (const [kind, s] of Object.entries(SOURCES)) body.push(choice(`setup-${kind}`, s.name, s.note, (cx) => go(v, cx, kind), sourceNow()?.kind === kind));
  }
  if (g.step === "linear") {
    if (g.hasKey) {
      body.push(text("Linear の API キーが保存されています。"));
      body.push(h_flex().gap(8).child(button("setup-linear-start", "これで始める", () => finish(v, { kind: "linear" }), true))
        .child(button("setup-linear-again", "キーを入れ直す", (cx) => { g.hasKey = false; cx.notify(); })));
    } else {
      body.push(text("Linear の Settings > Security & access > Personal API keys でキーを作り、貼り付けてください。"));
      body.push(keyField((cx) => work(v, cx, async () => {
        const key = v.setupKey.value().trim();
        if (!key) throw new Error("キーが空です");
        await saveSecret("linear", key);
        await sourceApi({ kind: "linear" }).projects("");
        finish(v, { kind: "linear" });
      })));
    }
  }
  if (g.step === "github") {
    body.push(text("どこの GitHub Projects を出しますか？ 自分の担当の Issue と、マップに足した Project の Issue が出ます。"));
    for (const o of g.owners) body.push(choice(`setup-gh-${o.owner}`, o.owner, o.ownerType === "user" ? "個人" : "Organization", (cx) => work(v, cx, async () => {
      const source = { kind: "github", owner: o.owner, ownerType: o.ownerType };
      await sourceApi(source).projects("");
      finish(v, source);
    })));
  }
  if (g.step === "notion" && !g.hasKey) {
    body.push(text("Notion の「インテグレーション」で内部インテグレーションを作り、そのトークンを貼り付けてください。Project と Task の DB の「接続」に、そのインテグレーションを足しておきます。"));
    body.push(keyField((cx) => work(v, cx, async () => {
      const token = v.setupKey.value().trim();
      if (!token) throw new Error("トークンが空です");
      await saveSecret("notion", token);
      g.hasKey = true;
      await notionDbs(v);
    })));
  }
  if (g.step === "notion" && g.hasKey && !g.picks.projects) {
    body.push(text("Project の DB はどれですか？"));
    for (const db of g.dbs) body.push(choice(`setup-np-${db.id}`, db.name, null, (cx) => { g.picks.projects = db; cx.notify(); }));
    body.push(button("setup-notion-again", "トークンを入れ直す", (cx) => { g.hasKey = false; cx.notify(); }));
  }
  if (g.step === "notion" && g.picks.projects && !g.picks.tasks) {
    // Only the databases whose rows can point at a project.
    const tasks = g.dbs.filter((db) => Object.values(db.properties).some((p) => p.type === "relation" && bare(p.relation?.database_id) === bare(g.picks.projects.id)));
    body.push(text(`Task の DB はどれですか？（「${g.picks.projects.name}」につながる DB だけ出しています）`));
    if (tasks.length === 0) body.push(text("つながる DB がありません。Task の DB に、Project の DB への relation の列を足してください。"));
    for (const db of tasks) body.push(choice(`setup-nt-${db.id}`, db.name, null, (cx) => {
      const cols = notionColumns(db, g.picks.projects);
      if (!cols.id) { g.error = `「${db.name}」に ID の列（unique ID）がありません。マップはこの ID でエージェントとタスクを結び付けます。Notion で ID の列を足してから、もう一度選んでください。`; cx.notify(); return; }
      g.picks.tasks = db;
      g.cols = cols;
      work(v, cx, async () => {
        const d = await notionCall(await readSecret("notion"), "users?page_size=100");
        g.users = d.results.filter((u) => u.type === "person");
      });
    }));
    body.push(button("setup-notion-back", "Project の DB を選び直す", (cx) => { g.picks = {}; cx.notify(); }));
  }
  if (g.step === "notion" && g.picks.tasks) {
    const c = g.cols;
    const name = (col) => col?.key ?? "なし";
    body.push(text(`読む列: 状態「${name(c.status)}」・担当「${name(c.assignee)}」・期日「${name(c.due)}」・Project「${name(c.project)}」・ID「${name(c.id)}」`));
    body.push(text("あなたはどの人ですか？（自分の担当のタスクを出すのに使います）"));
    for (const u of g.users) body.push(choice(`setup-nu-${u.id}`, u.name ?? "（名前なし）", u.person?.email ?? null, () => finish(v, { kind: "notion", projects: g.picks.projects.id, tasks: g.picks.tasks.id, me: u.id })));
  }

  return v_flex().id("setup-root").size_full().items_center().bg(t.canvas).overflow_y_scrollbar()
    .child(v_flex().w(560).mt(48).mb(48).p(24).gap(12).rounded(12).border(1).border_color(t.border).bg(t.background)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(16).font_bold().text_color(t.foreground).child(g.step === "source" ? "データの元を選ぶ" : SOURCES[g.step]?.name ?? ""))
        .when(Boolean(back), (el) => el.child(button("setup-back", g.step === "source" ? "やめる" : "戻る", (cx) => {
          if (g.step === "source") v.setupOpen = false; else go(v, cx, "source");
          cx.notify();
        }))))
      .children(body)
      .when(g.busy, (el) => el.child(text("確かめています…")))
      .when(Boolean(g.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(g.error))));
}
