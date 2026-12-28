// The reply view: the agents waiting for the person, one at a time. It shows the shown agent's last
// exchange as a chat; the person answers in the box below, and sending moves on to the next one.
// An agent asking a numbered choice is answered with its choices' keys.
//
// A Claude Code session's turns come from its transcript: the SessionStart and Stop hooks
// (terminal-hook.sh) note which terminal runs which session in data/issue-map/terminals/<t>.json.
// Other agents (Codex, an unnoted Claude) show the end of their screen instead.

import { div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor, ScrollHandle } from "gpui-base";
import { agents, shared, setShared, run, exec, notify, readTextFile, terminalRows, appHome } from "herdr";
import { transcript, personalSettings } from "./data.js";
import { chatRows, groupTurns } from "./chat.js";

const R = { sm: 4, md: 8, full: 9999 };
// Which waits come first: a choice the agent can't go on without, then work finished unseen, then idle.
const WAIT = { blocked: 0, done: 1, idle: 2 };
// The screen rows shown for an agent without a transcript.
const SCREEN_ROWS = 60;
const DISMISSED = "issue-map.reply-dismissed";

// Put away until the agent waits again: address → the `since` it was put away at.
const dismissed = () => shared(DISMISSED) ?? {};
const waitOf = (a) => a.since ?? 0;

/** The agents waiting for the person, most pressing first and, within that, the longest waiting
 *  first. `skip` (address → since) leaves out ones just answered here until they wait again. */
export function replyQueue(skip = {}) {
  const away = dismissed();
  return agents()
    .filter((a) => a.status in WAIT && away[a.address] !== waitOf(a) && skip[a.address] !== waitOf(a))
    .sort((x, y) => WAIT[x.status] - WAIT[y.status] || waitOf(x) - waitOf(y));
}

const nameOf = (a) => (/^\d+$/.test(a.tab_name ?? "") ? `タブ ${a.tab_name}` : a.tab_name || a.title || a.address);

export function initReply(v, cx) {
  const r = v.reply = { pick: null, turns: [], screen: null, loaded: null, reading: false, error: null,
    sending: false, note: null, sent: {}, drafts: {}, editorFor: null, scroll: ScrollHandle.new() };
  r.editor = EditorState.new({ language: "markdown", line_numbers: false, folding: false, soft_wrap: true, font_size: 12.5, value: "" });
  // The editor starts a line on Enter itself and also reports it as `submit`: only ⌘Enter sends.
  r.editor.on("submit", (e, cx) => { if (e?.secondary) sendReply(v, cx); });
  cx.spawn(async (cx) => { v.me = await personalSettings(); cx.notify(); });
}

// Reads what the agent said: its transcript's last exchanges, or the end of its screen.
function readAgent(v, a, cx) {
  const r = v.reply, key = `${a.address}|${waitOf(a)}`;
  r.reading = true;
  cx.spawn(async (cx) => {
    let turns = [], screen = null, error = null;
    try {
      const note = a.address.includes("/") ? null : await readTextFile(`${appHome()}/data/issue-map/terminals/${a.address}.json`);
      const map = note ? JSON.parse(note) : null;
      if (map?.transcript && /claude/i.test(`${a.app ?? ""} ${a.program?.name ?? ""}`)) {
        const all = await transcript("claude", map.transcript);
        // The last exchange and the one before it: from the person's last-but-one turn on.
        const users = all.flatMap((x, i) => (x.role === "user" ? [i] : []));
        turns = all.slice(users.length >= 2 ? users.at(-2) : 0);
      } else {
        const head = terminalRows(a.address, 0, 1);
        const from = head ? Math.max(0, head.total - SCREEN_ROWS) : 0;
        const rows = head ? terminalRows(a.address, from, head.total - from)?.rows ?? [] : [];
        screen = rows.map((row) => row.cells.map((c) => c.text || " ").join("").trimEnd()).join("\n").replace(/^\n+|\n+$/g, "");
      }
    } catch (e) {
      error = String(e?.message ?? e);
    }
    Object.assign(r, { turns, screen, error, loaded: key, reading: false });
    r.scroll.scroll_to_item(Math.max(0, (screen == null ? groupTurns(turns).length : 1) - 1));
    cx.notify();
  });
}

// Shows another agent: the draft written for the one before stays with it.
function choose(v, address) {
  const r = v.reply;
  r.pick = address;
  r.note = null;
}

// Keeps each agent's half-written answer with it when the shown agent changes.
function swapDraft(r, address) {
  if (r.editorFor === address) return;
  if (r.editorFor) {
    const text = r.editor.value();
    if (text.trim()) r.drafts[r.editorFor] = text; else delete r.drafts[r.editorFor];
  }
  r.editor.set_value(r.drafts[address] ?? "");
  r.editorFor = address;
}

// Types the answer into the agent's terminal and presses Enter, only if the agent still waits: a
// working agent isn't typed into. herdr-core calls an agent that finished unseen `done`, which
// `hc send --if idle` refuses, so the status is asked just before.
async function sendIfWaiting(address, body) {
  const ls = await exec("hc", ["ls", "--json"]);
  if (ls.code !== 0) return ls;
  const status = JSON.parse(ls.stdout).terminals?.find((x) => x.address === address)?.status;
  if (status !== "idle" && status !== "done") return { code: 1, stdout: "", stderr: status ? `いまは${status === "working" ? "作業中" : status}です` : "ターミナルが見つかりません" };
  return exec("hc", ["send", address, body]);
}

/** Sends the written answer to the shown agent if it still waits, then goes on to the next one. */
export function sendReply(v, cx) {
  const r = v.reply, a = r.shown, body = r.editor.value().trim();
  if (!a || !body || r.sending || a.status === "blocked") return;
  r.sending = true;
  r.note = null;
  cx.notify();
  cx.spawn(async (cx) => {
    const res = await sendIfWaiting(a.address, body).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
    if (res.code === 0) {
      if (r.editorFor === a.address) r.editor.set_value("");
      delete r.drafts[a.address];
      r.sent[a.address] = waitOf(a);
      r.pick = null;
      notify({ title: `${nameOf(a)} に送りました`, level: "success", timeout: 2000 });
    } else {
      r.note = `送れませんでした（${(res.stderr || res.stdout).trim().split("\n")[0] || `終了コード ${res.code}`}）。書いた文は残っています。`;
    }
    r.sending = false;
    cx.notify();
  });
}

/** The view. `deps`: { showView, choicesOf, stateFor, ico, mono } from main.js. */
export function replyView(v, t, cx, deps) {
  const r = v.reply;
  const queue = replyQueue(r.sent);
  const a = queue.find((x) => x.address === r.pick) ?? queue[0] ?? null;
  r.shown = a;
  // The editor's text follows the shown agent; changing it waits for this render to end.
  if (a && r.editorFor !== a.address) cx.timer.after(0, (cx) => { swapDraft(r, a.address); cx.notify(); });
  if (a && !r.reading && r.loaded !== `${a.address}|${waitOf(a)}`) readAgent(v, a, cx);
  const ready = a && r.loaded === `${a.address}|${waitOf(a)}`;
  const away = dismissed();
  const putAway = agents().filter((x) => x.status in WAIT && away[x.address] === waitOf(x));

  const button = (id, label, tip, onClick) => div().id(id).px(8).h(24).flex_none().flex().items_center().rounded(R.sm).text_size(12).text_color(t.muted)
    .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(onClick).child(label);
  const dot = (x) => div().size(8).flex_none().rounded(R.full).bg(t[x.status] ?? t.dim);
  const row = (x, faded) => v_flex().id(`rq-${x.address}`).px(10).py(7).gap(2).flex_none().rounded(R.md)
    .when(x === a, (el) => el.bg(t.selected))
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => {
      if (faded) { const d = { ...dismissed() }; delete d[x.address]; setShared(DISMISSED, d); }
      choose(v, x.address);
      cx.notify();
    })
    .child(h_flex().gap(8).items_center()
      .child(dot(x))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(faded ? t.muted : t.foreground).child(nameOf(x)))
      .child(div().flex_none().text_size(11).text_color(t[x.status] ?? t.dim).child(deps.stateFor(x.status, x.since))))
    .child(div().pl(16).truncate().text_size(11).text_color(t.dim).child(x.space_name ?? ""));
  const side = v_flex().w(280).flex_none().h_full().min_h(0).bg(t.chrome).border_l(1).border_color(t.border)
    .child(div().px(14).pt(12).pb(6).flex_none().text_size(11).font_medium().text_color(t.dim).child(`返事待ち ${queue.length}`))
    .child(v_flex().id("rq-list").flex_1().min_h(0).px(6).gap(2).overflow_y_scrollbar()
      .children(queue.map((x) => row(x, false)))
      .when(putAway.length > 0, (el) => el
        .child(div().px(8).pt(12).pb(4).text_size(11).text_color(t.dim).child(`下げたもの ${putAway.length}（押すと戻します）`))
        .children(putAway.map((x) => row(x, true)))));

  if (!a) {
    return h_flex().size_full().bg(t.background)
      .child(v_flex().flex_1().items_center().justify_center().gap(6)
        .child(div().text_size(14).text_color(t.muted).child("返事を待っているエージェントはいません"))
        .child(div().text_size(12).text_color(t.dim).child("エージェントが返事を終えるか、選択を求めると、ここに並びます。")))
      .child(side);
  }

  const index = queue.indexOf(a);
  const next = () => { choose(v, queue[(index + 1) % queue.length].address); };
  const head = h_flex().flex_none().h(44).px(16).gap(8).items_center().border_b(1).border_color(t.border).bg(t.surface)
    .child(dot(a))
    .child(div().flex_none().max_w(260).truncate().text_size(13).font_bold().text_color(t.foreground).child(nameOf(a)))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child([a.space_name, a.title].filter(Boolean).join(" ・ ")))
    .child(div().flex_none().text_size(12).text_color(t[a.status] ?? t.dim).child(deps.stateFor(a.status, a.since)))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(`${index + 1}/${queue.length}`))
    .child(button("rq-open", "タブを開く", "このエージェントのターミナルを開く", () => { run("tab.select", { id: a.tab }); deps.showView("agent-view"); }))
    .child(button("rq-away", "下げる", "返事しないで一覧の下へ下げる（次に返事を待つとき戻ります）", (_e, cx) => {
      const live = new Set(agents().map((x) => x.address));
      const d = Object.fromEntries(Object.entries(dismissed()).filter(([k]) => live.has(k)));
      setShared(DISMISSED, { ...d, [a.address]: waitOf(a) });
      r.pick = null;
      cx.notify();
    }))
    .when(queue.length > 1, (el) => el.child(button("rq-next", "飛ばす", "いまは返事せず次へ", (_e, cx) => { next(); cx.notify(); })));

  const said = r.screen != null
    ? [div().px(12).py(10).rounded(R.md).bg(t.surface).border(1).border_color(t.border).text_size(12).font_family(deps.mono).text_color(t.foreground).child(r.screen || "（画面は空です）")]
    : chatRows(t, r.turns, { id: `rq-${a.address}`, agent: a.program, person: v.me?.name, mono: deps.mono, mark: true });
  const body = v_flex().id("rq-chat").flex_1().min_h(0).px(12).py(10).gap(4).overflow_y_scrollbar().track_scroll(r.scroll)
    .children(ready ? said : [])
    .when(!ready, (el) => el.child(div().px(4).text_size(12).text_color(t.dim).child("読み込み中…")))
    .when(ready && Boolean(r.error), (el) => el.child(div().px(4).text_size(12).text_color(t.blocked).child(r.error)))
    .when(ready && r.screen == null && r.turns.length === 0 && !r.error, (el) => el.child(div().px(4).text_size(12).text_color(t.dim).child("この会話にはまだやり取りがありません。")));

  // A numbered choice is answered with its key; anything else with the written answer.
  const choices = a.status === "blocked" ? deps.choicesOf(a.address) : [];
  const answer = a.status === "blocked"
    ? v_flex().flex_none().px(16).py(10).gap(8).border_t(1).border_color(t.border).bg(t.surface)
      .child(div().text_size(12).text_color(t.blocked).child(choices.length ? "選んで答えてください（押すとその番号のキーを送ります）" : "選択を待っています。選択肢を読めなかったので、タブを開いて答えてください。"))
      .child(h_flex().flex_wrap().gap(6).children(choices.map((c) => div().id(`rq-ans-${c.key}`).h(26).px(10).flex().items_center().rounded(R.sm)
        .bg(t.blocked + "26").text_color(t.blocked).text_size(12).cursor_pointer().hover((s) => s.bg(t.blocked + "40"))
        .on_click(() => run("terminal.send_key", { keys: String(c.key), terminal: a.address }))
        .child(`${c.key}. ${c.label}`))))
    : v_flex().flex_none().px(16).py(10).gap(6).border_t(1).border_color(t.border).bg(t.surface)
      .child(div().h(96).rounded(R.md).border(1).border_color(t.input).bg(t.background).overflow_hidden().child(Editor.new(r.editor).size_full()))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11).text_color(r.note ? t.blocked : t.dim)
          .child(r.note ?? "Enter で改行、⌘Enter で送って次へ。相手が作業中なら送りません。"))
        .child(div().id("rq-send").flex_none().px(10).h(24).flex().items_center().rounded(R.sm).text_size(12)
          .bg(r.sending ? t.input : t.accent).text_color(r.sending ? t.muted : "#ffffff")
          .when(!r.sending, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)))
          .on_click((_e, cx) => sendReply(v, cx))
          .child(r.sending ? "送信中…" : "送って次へ（⌘Enter）")));

  return h_flex().size_full().bg(t.background)
    .child(v_flex().flex_1().min_w(0).h_full().min_h(0).child(head).child(body).child(answer))
    .child(side);
}
