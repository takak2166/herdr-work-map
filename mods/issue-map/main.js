// Issue Map: project -> issue -> agent, on one sheet.
// One mod in four roles (props.role), placed by layouts/map.json:
//   "bar"         the strip on top: spaces, view switch, search, filters
//   "map"         the map itself (the only copy that fetches)
//   "drawer-head" the bar over the drawer that slides in on the right
//   "session"     a headless session's transcript, read-only, in that drawer
//   "bots"        Grok Bot's bots, a view of their own: who waits for an approval or has something unread
//   "usage"       the strip at the bottom: usage limits per provider, from CodexBar
//   "list"        the agents list of the agents-only view
//   "gantt"       one initiative's projects on a timeline (gantt.js)
//   "reply"       the agents waiting for the person, answered one after another (reply.js)
// The copies talk through shared state: issue-map.space / .filter / .query / .session / .sheet.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, EditorState, Editor, TextView, ScrollHandle } from "gpui-base";
import { agents, spaces, focused, layout, window, theme, settings, props, run, exec, notify, shared, setShared, setAgentOrder, openOverlay, nextCommand, checking, home, appHome, terminalRows } from "herdr";
import { fetchPrs, artifactLinks, prNumber, headlessSessions, transcript, botRules, grokBots, grokRecent, grokTalk, channelThreads, grokSlack, threadNote, slackPosters, summarizeBots, slackThreads, judgeWaiting, projectColors, setProjectColor, personalSettings, usage, usageHistory, recordUsage } from "./data.js";
import { buildChart, chart } from "./chart.js";
import { initGantt, ganttView } from "./gantt.js";
import { chatRows, groupTurns } from "./chat.js";
import { initReply, replyView, replyQueue } from "./reply.js";
import { SOURCES, sourceNow, sourceKey, sourceLabel, sourceApi } from "./source.js";
import { initSetup, setupView } from "./setup.js";

// Linear and pull requests are read again this often.
const REFRESH_MS = 120000;
// Agents' screens are searched for artifact links this often.
const ARTIFACT_MS = 30000;
// Whether an idle agent whose issue is Done is closed. Off: nothing is closed for the person.
const AUTO_CLOSE = false;
const PR_LIMIT = 40;
// Headless sessions (`claude -p`, Grok Bot's way of starting Claude) are read this
// often, and stay on the map this many days after their last output.
const SESSION_MS = 30000;
const SESSION_DAYS = 7;
const SESSION_NAME = "Grok Bot";
// The bots view says what each bot did in the last BOT_HOURS hours, in Claude's words, worded again
// when the bot has moved since, at most every BOT_WORDS_GAP.
const BOT_HOURS = 24;
const BOT_WORDS_GAP = 10 * 60000;
// The bots' Slack channels (me.json's botChannels) are read again this often while their threads show.
const THREADS_MS = 10 * 60000;
// Which threads are judged for waiting on the person: those that moved in the last few days, not
// marked done by a reaction with one of these labels.
const JUDGE_THREAD_DAYS = 7;
const DONE_LABELS = new Set(["完了", "対応済み", "マージ済み"]);
// What the reactions on the bots' threads mean, as a label and a theme color; reactions with the same
// label count as one. Others show as :name:.
const REACTIONS = {
  done: ["完了", "ansi2"], white_check_mark: ["対応済み", "ansi2"], heavy_check_mark: ["対応済み", "ansi2"],
  merged: ["マージ済み", "ansi5"], loading: ["進行中", "working"], in_review: ["レビュー中", "ansi3"],
  checked: ["確認済み", "ansi4"], eyes: ["確認中", "ansi6"],
};
const reactionLabel = (name) => REACTIONS[name]?.[0] ?? `:${name}:`;
// The bots view's list beside the shown bot: its usual width and how narrow or wide it may be dragged.
const BOT_LIST = { start: 320, min: 220, max: 640 };
// Whether an issue's Slack thread waits for the person's decision is judged by Claude this often,
// on weekdays from 9:00 to 18:00 only (a press of the header's button judges at any time).
// The person as the threads name them is `name` in me.json (see personalSettings).
const JUDGE_MS = 30 * 60000;
const JUDGE_HOURS = { from: 9, to: 18 };
// The Grok Bot app's bundle id, to open it (`open -b`).
const GROK_BOT_APP = "com.anysphere.sand";
// Its app icon, taken from the app (/Applications/Grok Bot.app/Contents/Resources/icon.icns) at 64 px.
const GROK_BOT_ICON = "mods/issue-map/grokbot.png";
// The colors Grok Bot names for an icon without a photo (`avatarColor`). A name not here, or none,
// is drawn in the theme's raised color.
const AVATAR_COLORS = { black: "#2b2b2b", gray: "#6b7280", violet: "#8b5cf6", orange: "#f97316", red: "#ef4444", yellow: "#eab308", green: "#22c55e", teal: "#14b8a6", blue: "#3b82f6", pink: "#ec4899", purple: "#a855f7" };
const TOOL = { claude: { name: "Claude Code", icon: "icons/claude.svg" }, codex: { name: "Codex", icon: "icons/codex.svg" }, cursor: { name: "Cursor", icon: "icons/cursor.svg", tint: true } };
// CodexBar is asked for usage this often (each call makes it ask the providers).
const USAGE_MS = 300000;
// The strip's height, and how much the trend charts add when opened.
const USAGE_STRIP = 30, TREND_H = 190;
const RANGES = [{ days: 1, label: "24時間" }, { days: 7, label: "7日" }, { days: 30, label: "30日" }];
// From here a meter counts as nearly used up.
const USAGE_HIGH = 90;
const PROVIDER_NAME = { codex: "Codex", claude: "Claude", cursor: "Cursor", grok: "Grok", gemini: "Gemini", copilot: "Copilot" };

// Shapes follow one design system: radii of 4 / 8 / 12 or full, spacing on a 4px grid,
// text at 10 / 11 / 12 / 14 in regular, medium or bold, cards told apart by a border (no shadow),
// states as a dot plus a word, line icons instead of glyphs, nothing that moves on its own (a
// moving element redraws the whole window all the time).
// Colors are the theme's, so the map follows light and dark.
const R = { sm: 4, md: 8, lg: 12, full: 9999 };
const ROW = 36, STUB = 12, ELBOW = 16;
// The two columns the person can widen or narrow by dragging the line after their heading.
const COLS = { project: { start: 176, min: 136, max: 360 }, issue: { start: 380, min: 260, max: 720 } };
const ico = (name, size, color) => svg(`mods/issue-map/icons/${name}.svg`).size(size).flex_none().text_color(color);
// Mutually exclusive modes as one segmented control:
// the frame, then one segment per mode (the caller adds its click, tooltip and label).
const segments = (t, id) => h_flex().id(id).flex_none().p(1).gap(1).items_center().rounded(R.sm).border(1).border_color(t.border).bg(t.surface);
const segment = (t, id, on) => div().id(id).flex_none().px(10).h(20).flex().items_center().gap(4).rounded(R.sm).text_size(12)
  .bg(on ? t.selected : "#00000000").text_color(on ? t.foreground : t.muted).when(on, (el) => el.font_medium())
  .when(!on, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)));
// A ghost button: a bar's quiet action (the drawer heads, the map's header).
const headButton = (t, id, label, tip, onClick) => div().id(id).px(8).h(24).flex_none().flex().items_center().rounded(R.sm).text_size(12).text_color(t.muted)
  .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).when(Boolean(tip), (el) => el.tooltip(tip)).on_click(onClick).child(label);
// A frame for an error that stops a view: the warning color, a border and its mark.
const problemBox = (t, text) => h_flex().px(12).py(8).gap(8).flex_none().items_start().rounded(R.md).border(1).border_color(t.blocked + "66").bg(t.blocked + "1f")
  .text_size(12).text_color(t.foreground).child(ico("triangle-alert", 14, t.blocked)).child(div().flex_1().min_w(0).child(text));
const FILTERS = [
  { id: "all", label: "すべて" },
  { id: "agents", label: "エージェントあり" },
  { id: "blocked", label: "入力待ち" },
  { id: "done", label: "done" },
];
const STATUS_WORD = { working: "動作中", blocked: "入力待ち", done: "終了", idle: "待機" };
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const ISSUE_KEY = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
// The issue keys in a tab name, folder or branch: Linear's and Notion's `ABC-12`, GitHub's
// `repo#12` or `#12`. The repo is read back from each `#` by hand: a pattern that looks for it
// takes time growing with the square of a long word (a session's first message), too slow to draw.
function* keysIn(text) {
  for (const m of text.matchAll(ISSUE_KEY)) yield m[0];
  for (const m of text.matchAll(/#\d+\b/g)) {
    let i = m.index;
    while (i > 0 && /[\w.-]/.test(text[i - 1])) i--;
    yield text.slice(i, m.index) + m[0];
  }
}
// A folder or branch named the way `gh issue develop` names one (`12-fix-login`) is issue #12's.
const numbered = (path) => (path ?? "").replace(/(^|\/)(\d+)-/g, "$1#$2 ");
// A Linear project's identifier (`P-ABC-12`), as in a folder `p-abc-12` or a bot "P-ABC-12 担当".
// Its tail looks like an issue key, so it is taken out before looking for one.
const PROJECT_KEY = /\bP-[A-Z][A-Z0-9]{1,9}-\d+\b/g;
const NO_PROJECT = "none";
// A project's color: its box and the lines to its issues. Each project keeps the slot it was
// first given; a sheet with more projects than slots leaves the rest neutral. Validated as a
// categorical set on both surfaces (on light, three lean on the project's name beside them).
const PROJECT_COLORS = {
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
};
// The colors a project can be given on its card. Black shows white on a dark theme.
const PICK_COLORS = [["Black", "#000000"], ["Brown", "#936439"], ["Red", "#FF263C"], ["Orange", "#FF6700"], ["Yellow", "#FF9800"], ["Lemon", "#FFD400"],
  ["Green", "#00C972"], ["Cyan", "#00BCA6"], ["Blue", "#1084FE"], ["Violet", "#9159FE"], ["Magenta", "#FF309B"], ["Gray", "#777777"]];
const shownHue = (hex, dark) => (dark && hex?.toLowerCase() === "#000000" ? "#ffffff" : hex);
// The map's two sheets. A project sits on "work" unless its name starts like one of
// `personalProjects` in me.json or the person moved it with the move button on its card.
const SHEETS = [{ id: "work", label: "チーム" }, { id: "personal", label: "個人目標" }];
const sheetNow = () => shared("issue-map.sheet") ?? "work";

const filterNow = () => shared("issue-map.filter") ?? "all";
const queryNow = () => String(shared("issue-map.query") ?? "");
// The space chosen in the bar; none once it is closed.
const spaceNow = () => { const id = shared("issue-map.space"); return spaces().some((s) => s.id === id) ? id : null; };
const stop = (_e, cx) => cx.stop_propagation();
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
const load = (key, fallback) => JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));
// Whether the end of a scrolled conversation is in view. Scrolled to its last row, the padding under it is still out.
const atEnd = (s) => s.offset().y + s.viewport_size().height >= s.content_size().height - 20;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
// The headless session the drawer shows: one of a card's sessions, newest first.
const sessionPick = () => shared("issue-map.session") ?? null;
const sessionNow = () => { const v = sessionPick(); return v?.sessions?.[v.index] ?? null; };
const settingsFont = () => settings()?.font_family ?? "JetBrains Mono";
// What the drawer shows: "drawer-agent" (the active tab), "drawer-session" (a transcript), or null when closed.
// The issue or project the drawer shows, by `issue-map.issue`: `{ kind?: "project", id, slug?, key,
// title, url, at }`. `id` is an issue's id or key, a project's id; a project opened from a link
// has only its `slug` until it is read. `ref` is what it is read by.
const refOf = (pick) => pick?.id ?? pick?.slug ?? null;
function showInDrawer(pick) {
  setShared("issue-map.issue", { ...pick, at: Date.now() });
  run("layout.select", { stack: "drawer-body", child: "drawer-issue" });
  run("layout.show", { id: "drawer" });
}
// The source's issues and projects open in the drawer; any other link (a Linear document too) in the browser.
function openLink(url) {
  const to = sourceApi().target(url);
  if (to?.kind === "issue") showInDrawer({ id: to.id ?? to.key, key: to.key, title: to.key, url });
  else if (to?.kind === "project") showInDrawer({ kind: "project", id: null, slug: to.slug, key: "", title: "Project", url });
  else exec("open", [url]);
}
// The projects the person added to the map beyond their own issues', shared so the drawer can add
// one too: `[{ id, name, identifier }]`. Every issue of these is on the map, whoever has it.
// Each source keeps its own (Linear's under the name they had before there were other sources).
const extraName = () => (sourceNow()?.kind === "linear" ? "issue-map.extra" : `issue-map.extra.${sourceKey()}`);
const extraNow = () => shared(extraName()) ?? [];
const extraKey = () => `${sourceKey()}|${extraNow().map((p) => p.id).sort().join(",")}`;
const addExtra = (p) => { if (!extraNow().some((x) => x.id === p.id)) setShared(extraName(), [...extraNow(), { id: p.id, name: p.name, identifier: p.identifier ?? null }]); };
const removeExtra = (id) => setShared(extraName(), extraNow().filter((x) => x.id !== id));
// Whether the layout has a node: the views beyond the map (gantt, review, bots, ...) show only where
// the layout has them, so a layout without them (the shared work-map) leaves them out.
const hasNode = (id) => Boolean(find(layout(), id));
// What the map calls the headless sessions: Grok Bot's where the layout has its view.
const sessionWord = () => (hasNode("bots-view") ? SESSION_NAME : "ヘッドレス");
const drawerShows = () => { const l = layout(); return find(l, "drawer")?.hidden ? null : find(l, "drawer-body")?.active ?? null; };
function showTerminal() {
  run("layout.select", { stack: "drawer-body", child: "drawer-agent" });
  run("layout.show", { id: "drawer" });
}
// The map, the gantt and the progress page (the project-progress mod) are pages of one view
// ("map-view" in the layout, holding the "work" stack), so all have the drawer on their right, its
// width dragged at its edge. Here they are named as views all the same.
const PAGES = { "map-view": "map", "gantt-view": "gantt", "progress-view": "progress" };
const viewNow = () => {
  const l = layout();
  const v = find(l, "views")?.active ?? "map-view";
  const page = find(l, "work")?.active;
  return v === "map-view" ? Object.keys(PAGES).find((k) => PAGES[k] === page) ?? v : v;
};
// The terminal pane on the right of each view: moving to a view makes its pane as wide as the one
// of the view left, so the terminal stays in place (the agents-only view has none).
const TERM_PANE = { "map-view": "drawer", "bots-view": "bots-term", "review-view": "review-chat" };
// Such a pane keeps the width it was dragged to. In a window with no room for that beside the rest of its
// view (the page at its narrowest), its right end lies out of sight. The bar, as wide as the window
// (`win`), shares how much of each does ("issue-map.cut", px at zoom 1), and what the pane holds keeps clear of it.
const cutOff = (win) => {
  const l = layout();
  // A page takes what is left, down to its narrowest; a pane its own width, with the line beside it.
  const wide = (n) => (n.size?.px ? 1 + Math.max(n.min ?? 0, Math.min(n.max ?? Infinity, n.size.px)) : n.min ?? 0);
  return Object.fromEntries(Object.entries(TERM_PANE).map(([view, pane]) => [pane, Math.max(0, (find(l, view)?.children ?? [])
    .filter((n) => n.id === pane || !n.hidden).reduce((sum, n) => sum + wide(n), 0) - win)]));
};
const showView = (child) => {
  const page = PAGES[child];
  // A view this layout doesn't have (a key or the palette asking for the gantt in the work-map).
  if (!hasNode(page ?? child)) return;
  const l = layout();
  const from = TERM_PANE[find(l, "views")?.active ?? "map-view"], to = TERM_PANE[page ? "map-view" : child];
  const px = from && find(l, from)?.size?.px;
  if (to && to !== from && px && find(l, to)?.size?.px !== px) run("layout.resize", { id: to, px });
  if (page) run("layout.select", { stack: "work", child: page });
  run("layout.select", { stack: "views", child: page ? "map-view" : child });
};
// The bar's search field, its filters and their keys narrow the map only. Used on another screen they go to it:
// there nothing would seem to happen, and the map would be found narrowed later.
const narrowMap = (key, value) => { setShared(key, value); if (viewNow() !== "map-view") showView("map-view"); };
// The page of the work stack last on screen (map, gantt or progress): where the drawer is.
const showWork = () => showView(PAGES[viewNow()] ? viewNow() : "map-view");

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// The agents the bar's space choice leaves in.
function shownAgents() {
  const sp = spaceNow();
  return agents().filter((a) => !sp || a.space === sp);
}

function clock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// How long ago, in the largest unit that fits.
// Opens a folder in Cursor, and says so when that fails (a removed worktree, no Cursor).
function openInCursor(folder) {
  exec("open", ["-a", "Cursor", folder]).then((r) => {
    if (r.code !== 0) notify({ title: "Cursor で開けませんでした", body: r.stderr.trim().split("\n")[0] || folder, level: "error" });
  });
}

function ago(ms) {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return min < 60 ? `${min}分前` : min < 1440 ? `${Math.round(min / 60)}時間前` : `${Math.round(min / 1440)}日前`;
}
// A Slack thread's link → { channel, ts } of its parent post (a reply's link carries thread_ts), or null.
function slackThreadOf(url) {
  const m = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(url ?? "");
  if (!m) return null;
  const parent = /[?&]thread_ts=(\d+\.\d+)/.exec(url);
  return { channel: m[1], ts: parent ? parent[1] : `${m[2]}.${m[3]}` };
}
// A state word with how long it has lasted: "入力待ち 12分". `since` is null when Herdr doesn't know.
function stateFor(status, since) {
  const word = STATUS_WORD[status] ?? status;
  if (!since) return word;
  const min = Math.max(0, Math.floor((Date.now() - since) / 60000));
  return `${word} ${min < 1 ? "1分未満" : min < 60 ? `${min}分` : min < 1440 ? `${Math.floor(min / 60)}時間` : `${Math.floor(min / 1440)}日`}`;
}

// The agent waiting for the person in the tab the drawer shows, if any.
function blockedShown() {
  const tab = spaces().find((s) => s.active)?.tabs.find((x) => x.active)?.id;
  return tab ? agents().find((a) => a.tab === tab && a.status === "blocked") ?? null : null;
}
// The numbered choices at the bottom of an agent's screen ("❯ 1. Yes", "  2. No"), read from its
// terminal: the last run that counts up from 1 with one of them marked as picked (a plain numbered list
// in the agent's text isn't a menu). Empty when it shows none, or no view of it is attached.
function choicesOf(address) {
  const head = terminalRows(address, 0, 1);
  if (!head) return [];
  const from = Math.max(0, head.total - 128);
  const rows = terminalRows(address, from, head.total - from)?.rows ?? [];
  let seq = [], last = [], marked = false;
  for (const r of rows) {
    const line = r.cells.map((c) => c.text || " ").join("");
    const m = line.match(/^[\s│┃|]*([❯›>]?)\s*(\d)\.\s+(.+?)[\s│┃|]*$/);
    if (!m) continue;
    const key = Number(m[2]);
    if (key === 1) { seq = []; marked = false; }
    else if (key !== seq.length + 1) { seq = []; continue; }
    seq.push({ key, label: m[3].trim() });
    marked ||= Boolean(m[1]);
    if (seq.length > 1 && marked) last = seq;
  }
  return last;
}

export default class IssueMap extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "map";
    if (this.role === "bar") this.initBar(cx);
    if (this.role === "map") this.initMap(cx);
    if (this.role === "session") this.initSession(cx);
    if (this.role === "usage") this.initUsage(cx);
    if (this.role === "reply") initReply(this, cx);
    if (this.role === "bots") this.initBots(cx);
    if (this.role === "issue") this.initIssue(cx);
    if (this.role === "gantt") initGantt(this, cx);
    // How long agents have been in their state moves on by the minute.
    if (this.role === "map" || this.role === "list") cx.timer.every(60000, (cx) => cx.notify());
    // A blocked agent's choices are drawn a moment after it reports blocked, and reading its screen
    // doesn't wake this copy: look again while one waits.
    if (this.role === "drawer-head") cx.timer.every(1500, (cx) => { if (blockedShown()) cx.notify(); });
  }

  render(cx) {
    const view = this.view(theme(), cx);
    // What the drawer holds, its closing and sending buttons too, stays in the part of it on screen (cutOff).
    const cut = ["drawer-head", "session", "issue"].includes(this.role) ? shared("issue-map.cut")?.[props()?.target ?? "drawer"] : 0;
    return cut ? div().size_full().pr(cut).child(view) : view;
  }

  view(t, cx) {
    if (this.role === "bar") {
      const cut = this.width ? cutOff(this.width / (settings()?.zoom ?? 1)) : null;
      if (cut && JSON.stringify(cut) !== JSON.stringify(shared("issue-map.cut"))) setShared("issue-map.cut", cut);
      return this.bar(t).id("bar").on_size_change((size, cx) => { this.width = size.width; cx.notify(); });
    }
    if (this.role === "drawer-head") return this.drawerHead(t);
    if (this.role === "list") return this.list(t);
    if (this.role === "session") return this.session(t, cx);
    if (this.role === "usage") return this.usageStrip(t);
    if (this.role === "bots") return this.botsView(t, cx);
    if (this.role === "issue") return this.issueView(t, cx);
    if (this.role === "reply") return replyView(this, t, cx, { showView, choicesOf, stateFor, mono: settingsFont() });
    // A project pressed on the timeline opens in the map's drawer, the map shown.
    if (this.role === "gantt") return ganttView(this, t, cx, { openProject: (p) => { showInDrawer({ kind: "project", id: p.id, key: p.identifier ?? "", title: p.name, url: p.url }); } });
    return this.map(t, cx);
  }

  // ---- the bar -------------------------------------------------------------

  initBar(cx) {
    this.input = InputState.new({ placeholder: "タイトル・番号" });
    this.input.set_value(queryNow());
    this.input.on("change", () => narrowMap("issue-map.query", this.input.value()));
    if (hasNode("bots-view")) this.watchBots(cx);
    // me.json's `customize`: the session this window is customized in (none: no button).
    cx.spawn(async (cx) => { this.me = await personalSettings(); cx.notify(); });
    // Keys reach every shown copy; the bar is always shown, so it answers them.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "search") { showView("map-view"); this.input.focus(); }
        else if (c === "fullscreen") showView(viewNow() === "agent-view" ? "map-view" : "agent-view");
        else if (c === "customize") this.openCustomize?.();
        else if (c === "review") showView(viewNow() === "review-view" ? "map-view" : "review-view");
        else if (c === "reply") showView(viewNow() === "reply-view" ? "map-view" : "reply-view");
        else if (c === "bots") showView(viewNow() === "bots-view" ? "map-view" : "bots-view");
        else if (c === "gantt") showView(viewNow() === "gantt-view" ? "map-view" : "gantt-view");
        else if (c === "progress") showView(viewNow() === "progress-view" ? "map-view" : "progress-view");
        else if (c === "map") showView("map-view");
        else if (c.startsWith("sheet-")) { setShared("issue-map.sheet", c.slice(6)); showView("map-view"); }
        else if (c.startsWith("filter-")) {
          const id = c.slice(7);
          narrowMap("issue-map.filter", viewNow() === "map-view" && filterNow() === id ? "all" : id);
        }
        cx.notify();
      }
    });
  }

  bar(t) {
    const w = window();
    const sp = spaceNow();
    const filter = filterNow();
    const view = viewNow();
    // `lead`: an element before the label (an icon).
    const pill = (id, label, on, onClick, color, lead = null) =>
      h_flex().id(id).h(26).px(8).gap(6).flex_none().items_center().rounded(R.sm).text_size(12)
        .bg(on ? t.selected : t.chrome).text_color(on ? (color ?? t.foreground) : t.muted)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop).on_click(onClick).when(Boolean(lead), (el) => el.child(lead)).child(label);
    const sep = () => div().w(1).h(16).mx(6).flex_none().bg(t.input);
    const waiting = agents().filter((a) => a.status === "blocked").length;
    // A tab that wasn't there a moment ago (the + menu, cmd-t) shows itself in the drawer.
    const tabIds = spaces().flatMap((s) => s.tabs.map((x) => x.id));
    if (this.knownTabs && tabIds.some((id) => !this.knownTabs.has(id))) {
      // The review view opens its own right pane for the sessions it starts, and the terminals' own view shows
      // the tab itself; the bots view has its own pane.
      if (viewNow() === "bots-view") run("layout.show", { id: "bots-term" });
      else if (viewNow() !== "review-view" && viewNow() !== "agent-view") { showWork(); showTerminal(); }
    }
    // Spaces not read yet at the start aren't new ones later.
    if (tabIds.length) this.knownTabs = new Set(tabIds);
    const reviews = shared("pr-review.count") ?? 0;
    const replies = replyQueue().length;
    const bots = shared("issue-map.bots") ?? { pending: 0, unread: 0 };
    const botsAlert = bots.pending > 0;
    const botsWait = bots.pending || bots.unread;
    // The bots view has a terminal pane of its own on its right ("bots-term"); the other views the drawer's, which
    // is on screen only beside the map's pages.
    const inBots = view === "bots-view";
    const botsTerm = find(layout(), "bots-term");
    const terminalOpen = inBots ? Boolean(botsTerm) && !botsTerm.hidden : Boolean(PAGES[view]) && drawerShows() === "drawer-agent";
    const custom = this.me?.customize;
    const openCustomize = this.openCustomize = () => {
      if (!custom) return;
      const tab = spaces().flatMap((sp) => sp.tabs).find((x) => x.name === custom.tab);
      showWork();
      if (tab) { run("tab.select", { id: tab.id }); showTerminal(); }
      // A new tab shows itself in the drawer (above).
      else run("tab.new", { name: custom.tab, folder: home(), argv: ["claude", "-r", custom.session] });
    };
    const toggleTerminal = () => (inBots ? run(terminalOpen ? "layout.hide" : "layout.show", { id: "bots-term" })
      : terminalOpen ? run("layout.hide", { id: "drawer" }) : (showWork(), showTerminal()));
    return h_flex().size_full().min_w(0).pr(12).pl(w?.platform === "macos" && !w.fullscreen ? 84 : 12).gap(4).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("bar-spaces").flex_auto().min_w(0).h_full().gap(4).items_center().overflow_x_scrollbar()
        .children(SHEETS.map((x) => pill(`sheet-${x.id}`, x.label, view === "map-view" && sheetNow() === x.id, () => { setShared("issue-map.sheet", x.id); showView("map-view"); })))
        // The pull requests waiting for the person's review: its own view, drawn by the pr-review mod.
        // Each view's pill only where the layout has that view; the gantt and progress read Linear.
        .when(hasNode("reply-view"), (el) => el.child(pill("reply", replies ? `返事 ${replies}` : "返事", view === "reply-view", () => showView("reply-view"), replies ? t.done : null).tooltip("返事を待っているエージェントに、1 件ずつ返事する")))
        .when(hasNode("gantt") && sourceNow()?.kind === "linear", (el) => el.child(pill("gantt", "ガント", view === "gantt-view", () => showView("gantt-view")).tooltip("Initiative の Project をタイムラインで見る")))
        .when(hasNode("review-view"), (el) => el.child(pill("review", reviews ? `レビュー ${reviews}` : "レビュー", view === "review-view", () => showView("review-view")).tooltip("自分がレビュワーの PR と、その差分")))
        // The projects someone else leads, and how far they are: its own view, drawn by the project-progress mod.
        .when(hasNode("progress") && sourceNow()?.kind === "linear", (el) => el.child(pill("progress", "進捗", view === "progress-view", () => showView("progress-view")).tooltip("Lead が自分以外の Project の進捗、待ち時間、ブロック")))
        // A waiting approval turns the tab red whether or not it is the one shown.
        .when(hasNode("bots-view"), (el) => el.child(pill("bots", botsWait ? `${SESSION_NAME} ${botsWait}` : SESSION_NAME, view === "bots-view", () => showView("bots-view"), botsAlert ? t.blocked : null, image(GROK_BOT_ICON).size(14).flex_none().rounded(3))
          .when(botsAlert, (el) => el.text_color(t.blocked).bg(view === "bots-view" ? t.blocked + "33" : t.blocked + "1f"))
          .tooltip(botsAlert ? `${SESSION_NAME} の承認待ちが ${bots.pending} 件あります` : `${SESSION_NAME} の Bot: 承認待ちと未読`)))
        .child(sep())
        .child(pill("sp-all", "すべての space", !sp, () => setShared("issue-map.space", null)))
        // A space waiting for the person says so with an icon too, not only its color.
        .children(spaces().map((s) => pill(`sp-${s.id}`, s.name, sp === s.id, () => setShared("issue-map.space", sp === s.id ? null : s.id), t[s.status], s.status === "blocked" ? ico("triangle-alert", 12, t.blocked) : null)
          .when(Boolean(STATUS_WORD[s.status]), (el) => el.tooltip(STATUS_WORD[s.status])))))
      // Three groups: this screen's own session | the terminals and agents | what the map shows.
      .when(Boolean(custom), (el) => el.child(pill("customize", "カスタマイズ", false, openCustomize).tooltip("この画面をカスタマイズしている Claude Code のセッションを開く（閉じていれば再開）")).child(sep()))
      .child(pill("term", "ターミナル", terminalOpen, toggleTerminal).tooltip("右のターミナルを開く・閉じる"))
      .child(pill("view", view === "agent-view" ? "マップに戻る" : "ターミナルのみ", view === "agent-view", () => showView(view === "agent-view" ? "map-view" : "agent-view")))
      .child(pill("new", ico("plus", 14, t.muted), false, () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })).tooltip("ターミナルやエージェント（Claude Code など）を新しいタブで起動"))
      .child(sep())
      // Where the bar is short of room this field gives way first, down to its narrowest, so the tabs keep theirs.
      .child(h_flex().id("search").w(230).h(26).px(8).min_w(110).flex_shrink(99).items_center().rounded(R.sm).border(1).border_color(t.input).bg(t.background)
        .on_mouse_down("left", stop).tooltip("マップを、タイトル・issue 番号・PR 番号で絞り込む")
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(segments(t, "filters").on_mouse_down("left", stop)
        .children(FILTERS.map((f) => segment(t, `f-${f.id}`, filter === f.id)
          .when(f.id === "blocked" && waiting > 0, (el) => el.text_color(t.blocked))
          .on_click(() => narrowMap("issue-map.filter", f.id))
          .child(f.id === "blocked" && waiting ? `${f.label} ${waiting}` : f.label)))
        // A filter set by a key (a status not in FILTERS) shows as the chosen segment; clicking it goes back to all.
        .when(!FILTERS.some((f) => f.id === filter), (el) => el.child(segment(t, "f-extra", true).text_color(t[filter] ?? t.foreground).cursor_pointer()
          .on_click(() => setShared("issue-map.filter", "all")).child(STATUS_WORD[filter] ?? filter))));
  }

  // ---- the map: data -------------------------------------------------------

  initMap(cx) {
    // The issues read last, when they are the source's chosen now.
    this.issues = load("issuesSource", "linear") === sourceKey() ? load("issues", []) : [];
    this.issuesSource = sourceKey();
    initSetup(this);
    this.setupOpen = false;
    this.fetchedAt = load("fetchedAt", null);
    this.prs = load("prs", {});
    this.artifacts = load("artifacts", {});
    this.order = load("order", []);
    this.hiddenProjects = load("hidden", []);
    this.sheets = load("sheets", {});
    this.cols = { project: COLS.project.start, issue: COLS.issue.start, ...load("cols", {}) };
    this.drag = null;
    this.colors = load("colors", {});
    this.waiting = load("waiting", { at: null, results: {} });
    // The panel that finds a project to add: open or not, what it found.
    this.picker = { open: false, results: [], loading: false, error: null, seq: 0 };
    this.projectQuery = InputState.new({ placeholder: "Project の名前で探す" });
    this.projectQuery.on("change", (_e, cx) => this.findProjects(cx, 300));
    // The issues being made the person's (a press on 未アサイン), by ID.
    this.assigning = new Set();
    this.judging = false;
    this.judgeTried = 0;
    this.judgeError = null;
    this.error = null;
    this.loading = false;
    this.index();
    cx.timer.every(REFRESH_MS, (cx) => this.refresh(cx));
    cx.timer.every(ARTIFACT_MS, (cx) => this.scanArtifacts(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") this.refresh(cx);
        // Which issues wait for the person's decision, judged now whatever the hour (as the header's button).
        else if (c === "judge") this.judge(cx);
        // The panel that finds a project to add, opened or closed (as "＋ Project").
        else if (c === "pick-project") this.togglePicker(cx);
        else if (c === "latest-session") this.openLatestSession();
        // The guide that chooses where the map reads from (as "データの元").
        else if (c === "setup") this.openSetup(cx);
        else if (c.startsWith("issue-")) {
          // `issue-ABC-123`: that issue in the drawer, as a click on its row does (for keys and scripts).
          const n = this.byId.get(this.byKey.get(c.slice(6).toUpperCase()));
          if (n) this.openIssue(n);
        } else if (c.startsWith("link-")) {
          // `link-<url>`: a link as a click in the drawer opens it (Linear's issues and projects there).
          openLink(c.slice(5));
        } else if (c.startsWith("project-")) {
          // `project-P-ABC-12`: that project in the drawer, as a click on its card does.
          const p = this.byProject?.get(c.slice(8).toUpperCase());
          if (p) this.openProject(p);
        } else if (c === "comments") {
          // The shown issue's comments, past its text.
          const pick = shared("issue-map.issue");
          if (pick) setShared("issue-map.issue", { ...pick, jump: Date.now() });
        }
        else if (/^col-(project|issue)-(\d+|reset)$/.test(c)) {
          // `col-issue-420`, `col-project-reset`: one column's width in px, or back to its usual one.
          const [, col, to] = c.split("-");
          this.cols[col] = to === "reset" ? COLS[col].start : Math.max(COLS[col].min, Math.min(COLS[col].max, Number(to)));
          save("cols", this.cols);
          cx.notify();
        }
      }
    });
    this.refresh(cx);
    this.scanArtifacts(cx);
    this.sessions = [];
    this.sessionError = null;
    cx.timer.every(SESSION_MS, (cx) => this.scanSessions(cx));
    if (!checking()) cx.timer.every(60000, (cx) => this.judgeIfDue(cx));
    // Observation, for now: how fresh Grok Bot keeps its cached roster (one log line every five minutes).
    if (!checking() && hasNode("bots-view")) cx.timer.every(300000, () => { exec("sh", [`${appHome()}/mods/issue-map/grokbot-watch.sh`]); });
    this.scanSessions(cx);
    // Worded here, where the sessions are; the bots view reads `issue-map.botWords`: `{ words, error }`,
    // `words` `{ botId: { summary, points, mark, at } }` (`mark`: the newest thing worded, `at`: when).
    this.botWords = load("botWords", {});
    this.wordingBots = false;
    setShared("issue-map.botWords", { words: this.botWords, error: null });
    if (!checking() && hasNode("bots-view")) cx.timer.every(60000, (cx) => this.wordBots(cx));
  }

  // The Grok Bot a session's bot stands for: the one named by its name in Latin letters
  // ("見張り（Watcher）" → "Watcher · …"), the one named after its project ("P-ABC-12 担当"), or one
  // whose name contains it. Null for none.
  rosterBotOf(name, bots) {
    const latin = /[（(]([A-Za-z][\w -]*)[）)]/.exec(name ?? "")?.[1]?.trim().toLowerCase();
    const byLatin = latin && bots.find((b) => b.name.split(" · ")[0].trim().toLowerCase() === latin);
    if (byLatin) return byLatin;
    const pid = /^(P-[A-Z]+-\d+) 担当$/.exec(name ?? "")?.[1];
    const project = pid ? this.projectNamed(pid)?.name : null;
    const byProject = project && bots.find((b) => b.name.startsWith(project));
    if (byProject) return byProject;
    return (name && bots.find((b) => b.name.includes(name))) ?? null;
  }

  // Words what each bot did in the last BOT_HOURS hours: its conversation in Grok Bot's cache and the
  // headless sessions it ran. A bot that did nothing then has no words.
  wordBots(cx) {
    const bots = shared("issue-map.roster")?.roster?.bots;
    if (this.wordingBots || window()?.visible === false || !bots?.length) return;
    this.wordingBots = true;
    cx.spawn(async (cx) => {
      let error = null;
      try {
        const now = Date.now(), from = now - BOT_HOURS * 3600000;
        const talk = await grokRecent(BOT_HOURS);
        const ran = new Map();
        for (const s of this.sessions) {
          const b = s.at >= from ? this.rosterBotOf(s.bot, bots) : null;
          if (b) ran.set(b.id, [...(ran.get(b.id) ?? []), s]);
        }
        const items = bots.map((b) => {
          const said = talk[b.id] ?? [];
          const runs = (ran.get(b.id) ?? []).sort((x, y) => y.at - x.at).map(({ at, tool, first, last, live }) => ({ at, tool, first, last, live }));
          return { id: b.id, name: b.name, talk: said, sessions: runs, mark: Math.max(said.at(-1)?.at ?? 0, runs[0]?.at ?? 0) };
        }).filter((x) => x.mark > 0);
        const words = Object.fromEntries(items.filter((x) => this.botWords[x.id]).map((x) => [x.id, this.botWords[x.id]]));
        const due = items.filter((x) => words[x.id]?.mark !== x.mark && now - (words[x.id]?.at ?? 0) >= BOT_WORDS_GAP);
        if (due.length) {
          const got = await summarizeBots(due, BOT_HOURS);
          for (const x of due) if (got[x.id]) words[x.id] = { ...got[x.id], mark: x.mark, at: now };
        }
        this.botWords = words;
        save("botWords", words);
      } catch (e) {
        error = String(e?.message ?? e);
      }
      setShared("issue-map.botWords", { words: this.botWords, error });
      this.wordingBots = false;
    });
  }

  scanSessions(cx) {
    if (this.scanning) return;
    this.scanning = true;
    cx.spawn(async (cx) => {
      const before = JSON.stringify(this.sessions);
      try {
        // Each session carries the bot it is taken to belong to (bots.json is read again each time).
        const [sessions, botOf, threads] = await Promise.all([headlessSessions(SESSION_DAYS), botRules(), slackThreads()]);
        if (threads.size !== (this.threads?.size ?? 0)) cx.notify();
        const first = !this.threads;
        this.threads = threads;
        if (first && !checking()) { if (this.judgeWanted) this.judge(cx); else this.judgeIfDue(cx); }
        // Colors the person fixed for projects (the file is read again each time, so an edit shows within the half minute).
        this.fixedColor = await projectColors();
        this.me = await personalSettings();
        cx.notify();
        // Sessions nobody can be named for that ran in a temp folder are trials, not work: left out.
        const temp = /^(\/private)?\/tmp(\/|$)/;
        this.sessions = sessions
          .map((s) => ({ ...s, bot: botOf(s, this.issueOfSession(s)?.project?.name ?? null) }))
          .filter((s) => !(s.bot === botOf.unknown && temp.test(s.cwd)));
        this.sessionError = null;
      } catch (e) {
        this.sessionError = String(e?.message ?? e);
      }
      this.scanning = false;
      if (JSON.stringify(this.sessions) !== before || this.sessionError) cx.notify();
      // The drawer's copy of the shown card follows: running or not, last output.
      const pick = sessionPick();
      if (pick) {
        const now = new Map(this.sessions.map((s) => [s.id, s]));
        const sessions = pick.sessions.map((s) => now.get(s.id) ?? s);
        if (JSON.stringify(sessions) !== JSON.stringify(pick.sessions)) setShared("issue-map.session", { ...pick, sessions });
      }
    });
  }

  // ---- the map: adding a project ------------------------------------------

  // Asks the source for projects by the words typed, `wait` ms after the last key (the newest ask wins).
  findProjects(cx, wait) {
    const seq = ++this.picker.seq;
    cx.timer.after(wait, (cx) => {
      if (seq !== this.picker.seq) return;
      this.picker.loading = true;
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          const results = await sourceApi().projects(this.projectQuery.value().trim());
          if (seq !== this.picker.seq) return;
          this.picker.results = results;
          this.picker.error = null;
        } catch (e) {
          if (seq === this.picker.seq) this.picker.error = String(e?.message ?? e);
        }
        this.picker.loading = false;
        cx.notify();
      });
    });
  }

  togglePicker(cx) {
    this.picker.open = !this.picker.open;
    if (this.picker.open) { this.projectQuery.set_value(""); this.findProjects(cx, 0); this.projectQuery.focus(); }
    cx.notify();
  }

  // A project found, added: shown again if it was taken off the map, on the sheet shown now.
  addProject(p) {
    this.hiddenProjects = this.hiddenProjects.filter((id) => id !== p.id);
    save("hidden", this.hiddenProjects);
    this.sheets[p.id] = sheetNow();
    save("sheets", this.sheets);
    addExtra(p);
  }

  pickerPanel(t) {
    const added = new Set(extraNow().map((p) => p.id));
    const mine = new Set(this.issues.filter((n) => n.mine !== false && n.project).map((n) => n.project.id));
    // Whether every issue of it is on the map already: added, or yours to lead (and not taken off the map).
    const whole = (p) => added.has(p.id) || (p.led && !this.hiddenProjects.includes(p.id));
    const row = (p) => h_flex().id(`pick-${p.id}`).h(32).px(8).gap(8).flex_none().items_center().rounded(R.sm)
      .when(!whole(p), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.addProject(p); cx.notify(); }))
      .child(div().size(8).flex_none().rounded(R.full).bg(p.color ?? t.dim))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.name))
      .when(Boolean(p.identifier), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(p.identifier)))
      .when(Boolean(p.status), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(p.status.name)))
      .when(Boolean(p.lead), (el) => el.child(div().flex_none().max_w(100).truncate().text_size(11).text_color(t.dim).child(p.lead)))
      .child(div().flex_none().text_size(11).text_color(whole(p) ? t.dim : t.accent)
        .child(added.has(p.id) ? "追加済み" : whole(p) ? "自分が Lead（表示中）" : mine.has(p.id) ? "全 Issue を出す" : "追加"));
    return v_flex().mx(16).mt(12).p(12).gap(8).flex_none().rounded(R.md).border(1).border_color(t.border).bg(t.surface)
      .child(h_flex().gap(8).items_center()
        .child(h_flex().id("project-search").flex_1().h(28).px(8).items_center().rounded(R.sm).border(1).border_color(t.input).bg(t.background)
          .on_mouse_down("left", stop).child(Input.new(this.projectQuery).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.picker.loading ? "探しています…" : "押すとマップに入れて、その Project の Issue を全部出します"))
        .child(div().id("picker-close").w(24).h(24).flex_none().flex().items_center().justify_center().rounded(R.sm).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("閉じる").on_click((_e, cx) => this.togglePicker(cx)).child(ico("x", 14, t.muted))))
      .when(Boolean(this.picker.error), (el) => el.child(div().text_size(11).text_color(t.blocked).child(this.picker.error)))
      .child(v_flex().id("picker-list").max_h(280).overflow_y_scrollbar()
        .when(!this.picker.loading && this.picker.results.length === 0 && !this.picker.error, (el) => el.child(div().py(8).text_color(t.dim).child("見つかりません。")))
        .children(this.picker.results.map(row)));
  }

  // An unassigned issue becomes the person's, in Linear.
  assign(n, cx) {
    if (this.assigning.has(n.id)) return;
    this.assigning.add(n.id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const assignee = await sourceApi().assign(n.id);
        // The issues may have been read again meanwhile.
        this.issues = this.issues.map((x) => (x.id === n.id ? { ...x, mine: true, assignee } : x));
        this.index();
        save("issues", this.issues);
        // A read under way may have asked before this: once more after it.
        if (this.loading) this.refresh(cx);
        notify({ title: `${n.key} をあなたの担当にしました`, body: n.title, level: "info" });
      } catch (e) {
        notify({ title: `${n.key} の担当者を変更できませんでした`, body: String(e?.message ?? e).slice(0, 200), level: "error" });
      }
      this.assigning.delete(n.id);
      cx.notify();
    });
  }

  // Fixes project `p`'s color (`hex` null: automatic again), then shows it.
  pickColor(p, hex, cx) {
    this.colorPick = null;
    cx.spawn(async (cx) => {
      try { await setProjectColor(p.name, hex); this.fixedColor = await projectColors(); }
      catch (e) { notify({ title: "色を保存できませんでした", body: String(e?.message ?? e).slice(0, 200), level: "warning" }); }
      cx.notify();
    });
  }

  // ---- the map: which issues wait for the person's decision ---------------

  judgeIfDue(cx) {
    const now = new Date();
    const day = now.getDay(), hour = now.getHours();
    if (day === 0 || day === 6 || hour < JUDGE_HOURS.from || hour >= JUDGE_HOURS.to) return;
    // A failed judgement is tried again after the same wait, not every minute.
    if (Date.now() - Math.max(this.waiting.at ?? 0, this.judgeTried) < JUDGE_MS) return;
    this.judge(cx);
  }

  // An issue's Slack thread, recorded under its key or under one it had before it moved to another team.
  threadOf(n) {
    for (const k of [n.key, ...(n.previous ?? [])]) {
      const url = this.threads?.get(k.toUpperCase());
      if (url) return url;
    }
    return null;
  }

  // The open issues on the map that have a Slack thread, all read again. A thread with no post
  // since its last verdict keeps that verdict, so the same words aren't judged two ways.
  judge(cx) {
    if (this.judging) return;
    // Before the threads are first read, the judgement waits for them (a press right after a start).
    if (!this.threads) { this.judgeWanted = true; return; }
    const threads = this.issues.filter((n) => !["completed", "canceled", "duplicate"].includes(n.state.type) && this.threadOf(n))
      .map((n) => ({ key: n.key.toUpperCase(), url: this.threadOf(n) }));
    this.judging = true;
    this.judgeTried = Date.now();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const results = threads.length ? await judgeWaiting(threads, this.me?.name ?? "") : {};
        for (const [key, v] of Object.entries(results)) {
          const last = this.waiting.results[key];
          if (v.latest && last?.latest === v.latest) results[key] = last;
        }
        this.waiting = { at: Date.now(), results };
        save("waiting", this.waiting);
        this.judgeError = null;
      } catch (e) {
        // The last judgement stays shown, with why this one failed.
        this.judgeError = String(e?.message ?? e);
      }
      this.judging = false;
      cx.notify();
    });
  }

  // A headless session belongs to the first known issue number in its folder or branch,
  // else in its opening request (a session started outside an issue's worktree). Kept until the issues change
  // (index): every draw asks it of every session, and reading their texts again took more than half of the draw.
  issueOfSession(s) {
    if (!this.sessionIssue.has(s)) this.sessionIssue.set(s, this.issueIn(`${s.cwd} ${s.branch} ${numbered(s.cwd)} ${numbered(s.branch)}`) ?? this.issueIn(s.first ?? ""));
    return this.sessionIssue.get(s);
  }

  // A session no issue claims belongs to the project named in its folder, branch or bot
  // (`p-abc-12`, "P-ABC-12 担当"), when that project is on the map; else to none.
  projectOfSession(s) {
    if (this.issueOfSession(s)) return null;
    for (const m of `${s.cwd} ${s.branch} ${s.bot ?? ""}`.toUpperCase().matchAll(PROJECT_KEY)) {
      const p = this.projectNamed(m[0]);
      if (p) return p;
    }
    return null;
  }

  // The card of the session that wrote last, opened in the drawer.
  openLatestSession() {
    const newest = this.sessions[0];
    if (!newest) return;
    const n = this.issueOfSession(newest);
    const p = this.projectOfSession(newest);
    const same = (s) => n ? this.issueOfSession(s)?.id === n.id
      : p ? this.projectOfSession(s)?.id === p.id
      : !this.issueOfSession(s) && !this.projectOfSession(s) && s.cwd === newest.cwd;
    const all = this.sessions.filter((s) => s.bot === newest.bot && same(s));
    this.openSession({ all }, `${n?.key ?? p?.identifier ?? newest.cwd.split("/").slice(-2).join("/")} ・ ${newest.bot}`);
  }

  // An issue's text and comments open in the drawer.
  openIssue(n) {
    showInDrawer({ id: n.id, key: n.key, title: n.title, url: n.url });
  }

  // A project's text, milestones and status updates open in the drawer, where an issue's do (the
  // pick says which with `kind`). Its Linear link is known once read, so the drawer adds it then.
  openProject(p) {
    showInDrawer({ kind: "project", id: p.id, key: p.identifier ?? "", title: p.name, url: null });
  }

  // A card's sessions open in the drawer as a transcript, the newest first.
  openSession(g, label) {
    setShared("issue-map.session", { label, sessions: g.all, index: 0 });
    run("layout.select", { stack: "drawer-body", child: "drawer-session" });
    run("layout.show", { id: "drawer" });
  }

  index() {
    this.sessionIssue = new WeakMap();
    this.byId = new Map(this.issues.map((n) => [n.id, n]));
    // An issue moved to another team is still found by the keys it had before (folders, branches and
    // tab names made then still carry them); a key it has now wins.
    this.byKey = new Map([
      ...this.issues.flatMap((n) => (n.previous ?? []).map((k) => [k.toUpperCase(), n.id])),
      ...this.issues.map((n) => [n.key.toUpperCase(), n.id])]);
    // The projects on the map, by identifier: only those your issues are in.
    this.byProject = new Map(this.issues.filter((n) => n.project?.identifier).map((n) => [n.project.identifier.toUpperCase(), n.project]));
  }

  // The project on the map a folder or bot name means (`P-ABC-12`). A project moved to another team
  // keeps its number but takes that team's key (P-ABC-12 becomes P-XYZ-12), and folders and bots
  // named before still say the old one: the one project with that number is it.
  projectNamed(key) {
    const now = this.byProject?.get(key);
    if (now) return now;
    const number = key.split("-").pop();
    const same = [...(this.byProject?.values() ?? [])].filter((p) => p.identifier.split("-").pop() === number);
    return same.length === 1 ? same[0] : null;
  }

  refresh(cx) {
    // Asked while a read is under way: read again once it ends.
    if (this.loading) { this.refreshAgain = true; return; }
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const source = sourceNow();
        if (source) {
          this.extraFetched = extraKey();
          const issues = await sourceApi(source).issues(extraNow());
          // Chosen again while reading: the next read is for the new one.
          if (sourceKey(source) !== sourceKey()) throw new Error("データの元が変わりました。読み直します");
          this.issues = issues;
          this.fetchedAt = Date.now();
          this.index();
          save("issues", this.issues);
          save("issuesSource", sourceKey(source));
          save("fetchedAt", this.fetchedAt);
          this.error = null;
          await this.refreshPrs();
          this.closeFinished();
        }
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.loading = false;
      if (this.refreshAgain) { this.refreshAgain = false; this.refresh(cx); }
      cx.notify();
    });
  }

  // Merged and closed pull requests don't change any more: only open ones are asked again. One that can't
  // be read keeps what was known of it.
  async refreshPrs() {
    const urls = [...new Set(this.issues.flatMap((n) => n.prs))].filter((u) => !["MERGED", "CLOSED"].includes(this.prs[u]?.state)).slice(0, PR_LIMIT);
    Object.assign(this.prs, await fetchPrs(urls));
    const live = new Set(this.issues.flatMap((n) => n.prs));
    for (const u of Object.keys(this.prs)) if (!live.has(u)) delete this.prs[u];
    save("prs", this.prs);
  }

  // Runs only right after a successful fetch, never on cached issue states.
  closeFinished() {
    if (!AUTO_CLOSE) return;
    for (const a of agents()) {
      const n = this.issueOf(a);
      if (n?.state.type !== "completed" || a.status !== "idle") continue;
      run("terminal.kill", { terminal: a.address });
      notify({ title: `${n.key} は Done`, body: `待機中のエージェント（${a.tab_name}）を閉じました`, level: "info" });
    }
  }

  scanArtifacts(cx) {
    cx.spawn(async (cx) => {
      const live = agents();
      let dirty = false;
      for (const a of live) {
        const had = this.artifacts[a.address] ?? [];
        const all = [...new Set([...had, ...(await artifactLinks(a.address))])];
        if (all.length !== had.length) { this.artifacts[a.address] = all; dirty = true; }
      }
      const addresses = new Set(live.map((a) => a.address));
      // No agent at all may be the start, before they are known.
      if (live.length) for (const k of Object.keys(this.artifacts)) if (!addresses.has(k)) { delete this.artifacts[k]; dirty = true; }
      if (!dirty) return;
      save("artifacts", this.artifacts);
      cx.notify();
    });
  }

  // An agent belongs to the first known issue number in its tab name or terminal title.
  issueOf(a) {
    return this.issueIn(`${a.tab_name ?? ""} ${a.title ?? ""}`);
  }

  issueIn(text) {
    for (const key of keysIn(text.toUpperCase().replace(PROJECT_KEY, " "))) {
      const id = this.byKey.get(key);
      if (id) return this.byId.get(id);
    }
    return null;
  }

  openAgent(a, cx) {
    run("agent.focus", { terminal: a.address });
    run("tab.select", { id: a.tab });
    showTerminal();
    // Once the drawer's terminal is on screen it takes the keyboard.
    cx.timer.after(200, () => run("pane.focus", { terminal: a.address }));
  }

  // Moves card `id` one place among the shown `ids`; the cards of `all` not shown (the other
  // sheet's, hidden ones) keep their places.
  moveProject(all, ids, id, by) {
    const at = ids.indexOf(id), to = at + by;
    if (to < 0 || to >= ids.length) return;
    const moved = [...ids];
    [moved[at], moved[to]] = [moved[to], moved[at]];
    let k = 0;
    this.order = all.map((x) => (ids.includes(x) ? moved[k++] : x));
    save("order", this.order);
  }

  // ---- the map: drawing ----------------------------------------------------

  // The guide, opened over the map at its first step.
  openSetup(cx) {
    initSetup(this);
    this.setupOpen = true;
    cx.notify();
  }

  map(t, cx) {
    if (!sourceNow() || this.setupOpen) return setupView(this, t, cx);
    // Another source chosen: its issues replace the last one's at once (none until read).
    if (this.issuesSource !== sourceKey()) {
      this.issuesSource = sourceKey();
      this.issues = [];
      this.fetchedAt = null;
      this.error = null;
      this.picker.open = false;
      this.index();
    }
    // A project added or taken out (here or in the drawer), or another source: read again, once the frame is drawn.
    if (extraKey() !== this.extraFetched && !this.loading) { this.extraFetched = extraKey(); cx.timer.after(0, (cx) => this.refresh(cx)); }
    const PROJECT_W = this.cols.project, ISSUE_W = this.cols.issue;
    const filter = filterNow();
    const q = queryNow().trim().toLowerCase();
    const prQuery = q.replace(/^#/, "");
    const linked = new Map();
    const loose = [];
    const list = shownAgents();
    for (const a of list) {
      const n = this.issueOf(a);
      if (!n) loose.push(a);
      else linked.set(n.id, [...(linked.get(n.id) ?? []), a]);
    }
    const agentsOf = (n) => linked.get(n.id) ?? [];
    // Headless sessions, one group per bot and issue, else per bot and project, else per bot and folder.
    const runs = new Map();
    const projectRuns = new Map();
    const looseRuns = new Map();
    for (const s of this.sessions) {
      const n = this.issueOfSession(s);
      const p = this.projectOfSession(s);
      const [into, at] = n ? [runs, n.id] : p ? [projectRuns, p.id] : [looseRuns, s.bot];
      const groups = into.get(at) ?? [];
      const mine = (g) => g.bot === s.bot && (n || p ? true : g.latest.cwd === s.cwd);
      let g = groups.find(mine);
      if (!g) groups.push((g = { bot: s.bot, latest: s, count: 0, live: false, all: [], tools: [] }));
      g.count++;
      g.all.push(s);
      g.live = g.live || s.live;
      if (!g.tools.includes(s.tool)) g.tools.push(s.tool);
      into.set(at, groups);
    }
    const runsOf = (n) => runs.get(n.id) ?? [];
    // A project's own sessions show by the issues' rules: always under "all" and "agents", while one
    // runs under "working", never under a search or a terminal agent's status.
    const wholeOf = (id) => {
      const groups = projectRuns.get(id) ?? [];
      if (q) return [];
      if (filter === "all" || filter === "agents") return groups;
      return filter === "working" && groups.some((g) => g.live) ? groups : [];
    };
    const liveRun = (n) => runsOf(n).some((g) => g.live);
    const has = (n) => agentsOf(n).length > 0 || runsOf(n).length > 0;
    const done = (n) => n.state.type === "completed";
    const wanted = (n) => {
      const ags = agentsOf(n);
      const pass = filter === "all" ? !done(n) || ags.length > 0 || liveRun(n)
        : filter === "done" ? done(n)
        : filter === "agents" ? has(n)
        : ags.some((a) => a.status === filter) || (filter === "working" && liveRun(n));
      if (!pass || !q) return pass;
      return n.key.toLowerCase().includes(q) || n.title.toLowerCase().includes(q) || (prQuery !== "" && n.prs.some((u) => prNumber(u).includes(prQuery)));
    };
    // Earlier milestone first (by its target date, undated and none last), then the issue's own due date.
    const FAR = "9999";
    const rank = (a, b) => (a.milestone ? 0 : 1) - (b.milestone ? 0 : 1)
      || (a.milestone?.date ?? FAR).localeCompare(b.milestone?.date ?? FAR)
      || (a.milestone?.order ?? 0) - (b.milestone?.order ?? 0)
      || (a.due ?? FAR).localeCompare(b.due ?? FAR)
      || a.order - b.order;
    // A project's issues in working order: an issue never comes before one that blocks it;
    // among those free to start, `rank` decides. Finished ones go last.
    const inOrder = (list) => {
      const left = new Map(list.map((n) => [n.id, n]));
      const out = [];
      while (left.size) {
        const free = [...left.values()].filter((n) => !(n.blockedBy ?? []).some((b) => left.has(b.id)));
        // A cycle of blocks leaves nothing free: fall back to rank alone for what is left.
        const next = (free.length ? free : [...left.values()]).sort(rank)[0];
        out.push(next);
        left.delete(next.id);
      }
      return [...out.filter((n) => !done(n)), ...out.filter(done)];
    };

    // Projects, in the person's order, each with the issues that pass.
    const projects = new Map();
    for (const n of this.issues) {
      const p = n.project ?? { id: NO_PROJECT, name: "プロジェクトなし" };
      if (!projects.has(p.id)) projects.set(p.id, { ...p, tops: [], done: 0, total: 0 });
      const entry = projects.get(p.id);
      entry.tops.push(n);
      entry.total++;
      if (done(n)) entry.done++;
    }
    // Projects added by the person: a card even before any of their issues are read.
    for (const x of extraNow()) {
      if (!projects.has(x.id)) projects.set(x.id, { ...x, tops: [], done: 0, total: 0 });
      projects.get(x.id).extra = true;
      // Added again (in the drawer): no longer taken off the map.
      if (this.hiddenProjects.includes(x.id)) { this.hiddenProjects = this.hiddenProjects.filter((id) => id !== x.id); save("hidden", this.hiddenProjects); }
    }
    const ids = [...projects.keys()].sort((a, b) => {
      const ia = this.order.indexOf(a), ib = this.order.indexOf(b);
      return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib) || projects.get(a).name.localeCompare(projects.get(b).name);
    });
    const sheetOf = (id) => this.sheets[id] ?? ((this.me?.personalProjects ?? []).some((start) => projects.get(id).name.startsWith(start)) ? "personal" : "work");
    const sheet = sheetNow();
    // Projects new to the map take the first color no project of their sheet has yet (gray while none is
    // free), once me.json says which sheet they are on.
    let colored = false;
    for (const id of this.me ? ids : []) {
      if (id === NO_PROJECT || this.colors[id] >= 0) continue;
      const taken = new Set(ids.filter((x) => sheetOf(x) === sheetOf(id)).map((x) => this.colors[x]));
      const free = PROJECT_COLORS.dark.findIndex((_c, k) => !taken.has(k));
      if (free < 0) continue;
      this.colors[id] = free;
      colored = true;
    }
    if (colored) save("colors", this.colors);
    const dark = settings()?.dark ?? true;
    const palette = PROJECT_COLORS[dark ? "dark" : "light"];
    const hueOf = (id) => shownHue(this.fixedColor?.(projects.get(id)?.name), dark) ?? palette[this.colors[id]] ?? null;
    // Each project's color by its name, for the bots view: a project's bot without a photo wears it.
    const named = JSON.stringify(Object.fromEntries(ids.filter((id) => id !== NO_PROJECT && hueOf(id)).map((id) => [projects.get(id).name, hueOf(id)])));
    if (named !== this.sharedHues) { this.sharedHues = named; setShared("issue-map.projectHues", JSON.parse(named)); }
    // The projects taken off the map, for the project's drawer.
    const hidden = JSON.stringify(this.hiddenProjects);
    if (hidden !== this.sharedHidden) { this.sharedHidden = hidden; setShared("issue-map.hiddenProjects", JSON.parse(hidden)); }
    const visible = ids.filter((id) => !this.hiddenProjects.includes(id) && sheetOf(id) === sheet);
    // Those of them with a card (filled as they are drawn): what 上へ and 下へ move among.
    const drawn = [];

    setAgentOrder(list.map((a) => a.address));
    // The connectors of the project being drawn take its color (set as each block is built).
    let line = t.input;
    const stub = (width = STUB) => div().w(width).h(ROW / 2).flex_none().self_start().border_b(1.5).border_color(line);
    // One child of a node: the trunk coming down from its elder siblings, and the twig to it.
    const branch = (i, n, content) => div().flex().flex_row()
      .child(div().flex().flex_col().w(ELBOW).flex_none().self_stretch()
        .child(div().w_full().h(ROW / 2).flex_none().border_b(1.5).border_color(line).when(i > 0, (el) => el.border_l(1.5)))
        .child(div().w_full().flex_1().when(i < n - 1, (el) => el.border_l(1.5).border_color(line))))
      .child(content);

    // An issue's or project's ID: a click copies it (and doesn't open the row or card under it).
    const copyId = (id, text) => div().id(id).cursor_pointer().hover((s) => s.text_color(t.foreground).underline()).tooltip(`${text} をコピー`)
      .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(text); notify({ title: `${text} をコピーしました`, level: "info", timeout: 2000 }); })
      .child(text);

    // Read once a draw: asking the layout walks its whole tree, too slow for every chip.
    const inReview = hasNode("review-view");
    const prChip = (url) => {
      const pr = this.prs[url], at = pr?.moved ?? url;
      const [word, color] = !pr ? ["", t.dim]
        : pr.state === "MERGED" ? ["merged", t.ansi5]
        : pr.state === "CLOSED" ? ["closed", t.dim]
        : pr.isDraft ? ["draft", t.dim]
        : pr.reviewDecision === "APPROVED" ? ["approved", t.ansi2]
        : pr.reviewDecision === "CHANGES_REQUESTED" ? ["changes", t.ansi1]
        : ["review 待ち", t.ansi3];
      return h_flex().id(`pr-${url}`).h(20).px(6).gap(4).flex_none().items_center().rounded(R.sm).bg(color + "26").text_size(11).text_color(color)
        .cursor_pointer().hover((s) => s.opacity(0.8)).tooltip(inReview ? "レビュー画面でこの PR を開く" : "この PR をブラウザで開く")
        // In the review view where the layout has it, else in the browser.
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (!inReview) { exec("open", [at]); return; }
          setShared("pr-review.open", { url: at, at: Date.now() });
          showView("review-view");
        })
        .child(`#${prNumber(url)}`).when(word !== "", (el) => el.child(word));
    };

    // A click on the row shows the issue's text and comments in the drawer; its key opens it in Linear.
    const shown = drawerShows() === "drawer-issue" ? shared("issue-map.issue") : null;
    // By key, so an issue or project opened from a link marks its row too (once read, for a project).
    const shownIssue = shown?.kind === "project" ? null : shown?.key ?? null;
    const shownProject = shown?.kind === "project" ? shown.key || null : null;
    // A related issue: its row's drawer when it is on the map, else its page in Linear.
    const goTo = (from, r) => {
      const there = this.byId.get(r.id);
      if (there) this.openIssue(there);
      // A Linear issue's page is known from its key; another source's once read.
      else showInDrawer({ id: r.id, key: r.key, title: r.key, url: sourceNow()?.kind === "linear" ? `${from.url.replace(/\/issue\/.*$/, "/issue")}/${r.key}` : null });
    };
    const keys = (list) => list.length > 1 ? `${list[0].key} +${list.length - 1}` : list[0].key;
    // An open issue still blocked by an open one can't be started: dimmed, with a lock and the
    // blocker's key. One that open issues wait for says how many (後続 N).
    const box = (n, width) => {
      const waits = done(n) ? [] : (n.blockedBy ?? []).filter((b) => !b.closed);
      const holds = done(n) ? [] : (n.blocking ?? []).filter((b) => !b.closed);
      // Waiting for the person's decision, as Claude read the issue's Slack thread: the row is tinted
      // red. Still, not pulsing: a moving row redraws the whole window all the time (about 25% CPU).
      const asks = done(n) ? null : this.waiting.results[n.key.toUpperCase()]?.waiting ? this.waiting.results[n.key.toUpperCase()] : null;
      const chip = (id, label, color, tip, onClick) => div().id(`${id}-${n.id}`).h(20).px(6).flex_none().flex().items_center().gap(4).rounded(R.sm)
        .bg(color + "1f").text_size(11).text_color(color).cursor_pointer().hover((s) => s.bg(color + "40")).tooltip(tip)
        .on_click((_e, cx) => { cx.stop_propagation(); onClick(); cx.notify(); }).child(label);
      return div().h(ROW).w(width).flex_none().flex().items_center()
      .child(h_flex().id(`row-${n.id}`).w_full().h(ROW - 4).px(8).gap(8).items_center().rounded(R.md).border(1).border_color(n.key === shownIssue ? t.accent : asks ? t.blocked : t.border).bg(t.surface).overflow_hidden()
        // One that waits for the person stays bright even when blocked: it is theirs to answer now.
        .when(waits.length > 0 && !asks, (el) => el.opacity(0.55))
        .when(Boolean(asks), (el) => el.relative().child(div().absolute().inset_0().bg(t.blocked + "33")))
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openIssue(n))
        .child(h_flex().h(20).px(6).gap(6).flex_none().items_center().rounded(R.sm).bg(n.state.color + "26")
          .child(div().size(8).flex_none().rounded(R.full).bg(n.state.color))
          .child(div().text_size(11).text_color(t.foreground).child(n.state.name)))
        .child(copyId(`key-${n.id}`, n.key).flex_none().text_size(11).text_color(t.dim))
        .child(div().id(`title-${n.id}`).flex_1().min_w(72).truncate().text_size(12).text_color(done(n) ? t.muted : t.foreground)
          .tooltip([`${n.key}  ${n.title}`, n.state.name, n.milestone ? `マイルストーン: ${n.milestone.name}${n.milestone.date ? `（${n.milestone.date}）` : ""}` : null, n.due ? `期日: ${n.due}` : null, n.blockedBy?.length ? `先に終える issue: ${n.blockedBy.map((b) => b.key).join(", ")}` : null].filter(Boolean).join("\n")).child(n.title))
        // After the title, short, so the title keeps its room; the tooltip has the whole list.
        .when(Boolean(asks), (el) => el.child(chip("asks", "判断待ち", t.blocked,
          `あなたの判断・返事を待っています（Slack のスレッドを Claude が読んだ推定、${clock(this.waiting.at)} 時点）\n${asks.reason}\n押すと Grok Bot のスレッドビューで開く`,
          () => {
            // The bots view picks the thread up from shared state (botsView); a link it can't read opens in Slack.
            const at = slackThreadOf(this.threadOf(n));
            if (!at || !hasNode("bots-view")) { exec("open", [this.threadOf(n)]); return; }
            setShared("issue-map.openThread", { ...at, title: `${n.key} ${n.title}`, at: Date.now() });
            showView("bots-view");
          })))
        .when(waits.length > 0, (el) => el.child(chip("waits", h_flex().gap(4).items_center().child(ico("lock", 11, t.ansi3)).child(keys(waits)), t.ansi3,
          `待ち: 先に終わる必要がある issue（まだ終わっていない）\n${waits.map((b) => b.key).join(", ")}\n押すとその issue を開く`, () => goTo(n, waits[0]))))
        .when(holds.length > 0, (el) => el.child(chip("holds", `後続 ${holds.length}`, t.ansi4,
          `この issue が終わるのを待っている issue（後続）\n${holds.map((b) => b.key).join(", ")}\n押すとその issue を開く`, () => goTo(n, holds[0]))))
        // Not yours (in a project you lead or added): whose, small, or that nobody has it, as an empty chip:
        // a press makes it yours, where the source can.
        .when(n.mine === false && Boolean(n.assignee), (el) => el.child(div().flex_none().max_w(96).truncate().text_size(11).text_color(t.dim).child(n.assignee)))
        .when(n.mine === false && !n.assignee, (el) => el.child(h_flex().id(`nobody-${n.id}`).h(20).px(6).flex_none().items_center().rounded(R.sm)
          .border(1).border_dashed().border_color(t.muted).text_size(11).text_color(t.foreground)
          .when(Boolean(sourceApi().assign), (e) => e.cursor_pointer().hover((s) => s.bg(t.selected))
            .on_click((_e, cx) => { cx.stop_propagation(); this.assign(n, cx); }))
          .tooltip(sourceApi().assign ? "担当者がまだいません\n押すと自分の担当にする（Linear に書き込みます）" : "担当者がまだいません")
          .child(this.assigning.has(n.id) ? "アサイン中…" : "未アサイン")))
        // The issue's own due date: plain while it is ahead, warning from two days before, red once past.
        .when(Boolean(n.due) && !done(n), (el) => {
          const days = Math.round((new Date(`${n.due}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
          const color = days < 0 ? t.ansi1 : days <= 2 ? t.ansi3 : t.dim;
          const word = days < 0 ? `${-days}日超過` : days === 0 ? "今日まで" : days === 1 ? "明日まで" : `あと${days}日`;
          return el.child(div().id(`due-${n.id}`).flex_none().text_size(11).text_color(color).tooltip(`期日: ${n.due}（${word}）`)
            .child(h_flex().gap(4).items_center()
              .when(days < 0, (e) => e.child(ico("triangle-alert", 12, color)))
              .child(days >= 0 && days <= 2 ? word : `${Number(n.due.slice(5, 7))}/${Number(n.due.slice(8, 10))}`)));
        })
        // The pull requests give way first when the row is narrow: the title keeps its room.
        .when(n.prs.length > 0, (el) => el.child(h_flex().gap(4).min_w(0).items_center().overflow_hidden().children(n.prs.map(prChip))))
        // The issue's thread in Slack, when the bots have recorded one.
        .when(Boolean(this.threadOf(n)), (el) => el.child(div().id(`slack-${n.id}`).w(20).h(20).flex_none().flex().items_center().justify_center().rounded(R.sm)
          .text_size(11).cursor_pointer().hover((s) => s.bg(t.selected)).tooltip(`Slack でこの issue のスレッドを開く\n${this.threadOf(n)}`)
          .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [this.threadOf(n)]); }).child(image("mods/issue-map/slack.svg").w(12).h(12)))));
    };

    const card = (a) => {
      const color = t[a.status] ?? t.dim;
      const pic = icon(a.program, 14, t.foreground);
      const on = a.address === focused()?.agent;
      return h_flex().id(`card-${a.address}`).h(ROW - 8).pl(8).pr(4).gap(6).flex_none().items_center().rounded(R.md)
        .border(1).border_color(on ? color : color + "66").bg(color + (on ? "40" : "1f")).text_size(12)
        .cursor_pointer().hover((s) => s.bg(color + "40"))
        .on_click((_e, cx) => this.openAgent(a, cx))
        .child(div().size(8).flex_none().rounded(R.full).bg(color))
        .when(Boolean(pic), (el) => el.child(pic))
        .child(div().max_w(170).truncate().text_color(t.foreground).child(clean(a.tab_name) || a.program?.name || a.address))
        .child(div().flex_none().text_size(11).text_color(color).child(stateFor(a.status, a.since)))
        .children((this.artifacts[a.address] ?? []).map((url, i) => div().id(`art-${a.address}-${i}`).h(20).px(6).flex_none().flex().items_center().rounded(R.sm)
          .bg(t.accent + "33").text_size(11).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8))
          .tooltip(url)
          .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [url]); })
          .child(`Artifact ${i + 1}`)))
        .child(div().id(`kill-${a.address}`).w(20).h(20).flex_none().flex().items_center().justify_center().rounded(R.sm).text_size(11).text_color(t.dim)
          .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("エージェントを終了")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            openOverlay({ mod: "confirm", kind: "dialog", width: 400, height: 170, props: { title: "エージェントを終了しますか？", detail: `${clean(a.tab_name) || a.address} のターミナルを閉じます。`, command: { name: "terminal.kill", args: { terminal: a.address } } } });
          })
          .child(ico("x", 12, t.dim)));
    };
    // One bot's headless sessions on an issue, a project or in a folder as one card: dashed, since it
    // has no terminal here. Its name is the bot's (`label` overrides it: the folder, in the bot's own
    // row); `where` (the issue, project or folder) heads the drawer it opens.
    const runCard = (g, where, label) => {
      const color = g.live ? t.working : t.dim;
      const s = g.latest;
      return h_flex().id(`run-${s.id}`).h(ROW - 8).px(8).gap(6).flex_none().items_center().rounded(R.md)
        .border(1).border_dashed().border_color(color + "88").bg(color + "1a").text_size(12)
        .cursor_pointer().hover((st) => st.bg(color + "33")).on_click(() => this.openSession(g, `${where} ・ ${g.bot}`))
        .tooltip(`${g.bot}（作業フォルダなどからの推定）\n${g.tools.map((x) => TOOL[x]?.name ?? x).join("・")}\n${s.cwd}\n\n${s.last ? s.last.slice(0, 300) : ""}`)
        .child(div().size(8).flex_none().rounded(R.full).when(g.live, (el) => el.bg(color)).when(!g.live, (el) => el.border(1.5).border_color(color)))
        .child(div().max_w(190).truncate().text_color(g.live ? t.foreground : t.muted).child(label ?? g.bot))
        .children(g.tools.filter((x) => TOOL[x]).map((x) => icon(TOOL[x], 12, t.muted)))
        .when(g.count > 1, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${g.count} 件`)))
        .child(div().flex_none().text_size(11).text_color(color).child(g.live ? "動作中" : `${ago(s.at)} 終了`))
        .child(div().id(`cursor-${s.id}`).h(20).px(6).gap(4).flex_none().flex().items_center().rounded(R.sm)
          .text_size(11).text_color(t.muted).cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(`この作業フォルダを Cursor で開く\n${s.cwd}`)
          .on_click((_e, cx) => { cx.stop_propagation(); openInCursor(s.cwd); })
          .child("Cursor").child(ico("external-link", 12, t.muted)));
    };
    const cardRow = (els) => div().flex().flex_row().flex_wrap().items_center().gap(6).min_h(ROW).children(els);
    const cards = (list) => cardRow(list.map(card));
    // Everything that works on an issue: its agents here, then its headless sessions.
    const workers = (n) => cardRow([...agentsOf(n).map(card), ...runsOf(n).map((g) => runCard(g, n.key))]);
    // The first twig of a project: its sessions on no one issue (project-wide research), as cards.
    const wholeRow = (p, groups) => div().flex().flex_row()
      .child(div().h(ROW).w(ISSUE_W).flex_none().flex().items_center()
        .child(h_flex().id(`whole-${p.id}`).w_full().h(ROW - 4).px(8).gap(8).items_center().rounded(R.md).border(1).border_dashed().border_color(t.input).overflow_hidden()
          .tooltip("この Project の、特定の issue に当たらないセッション（作業フォルダや Bot 名の Project から推定）")
          .child(div().flex_none().text_size(12).font_medium().text_color(t.foreground).child("Project 全体"))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.identifier ?? ""))))
      .child(stub())
      .child(cardRow(groups.map((g) => runCard(g, p.identifier ?? p.name))));

    // An issue, and a line across to whatever works on it.
    const group = (n) => div().flex().flex_row().child(box(n, ISSUE_W)).when(has(n), (el) => el.child(stub()).child(workers(n)));

    // A project as a card: its name, how far it is (a bar and the count), then its actions in a footer.
    const projectBox = (p) => {
      const hue = hueOf(p.id);
      // As the source has it, when it does: the issues here lack those finished longer ago.
      const progress = p.progress ?? (p.total ? p.done / p.total : 0);
      // The bar takes what the count beside it leaves.
      const TRACK = Math.max(32, PROJECT_W - 24 - 8 - 68);
      const fill = Math.round(TRACK * progress);
      const fixed = this.fixedColor?.(p.name)?.toLowerCase() ?? null;
      const actions = [
        ["color", null, "色を選ぶ", () => { this.colorPick = this.colorPick === p.id ? null : p.id; }],
        ["up", "chevron-up", "上へ", () => this.moveProject(ids, drawn, p.id, -1)],
        ["down", "chevron-down", "下へ", () => this.moveProject(ids, drawn, p.id, 1)],
        ["move", "arrow-left-right", sheet === "work" ? "「個人目標」へ移す" : "「チーム」へ移す", () => { this.sheets[p.id] = sheet === "work" ? "personal" : "work"; save("sheets", this.sheets); }],
        // An added project is taken out of the added ones: its issues that aren't yours go with it.
        p.extra ? ["hide", "x", "マップから外す（追加をやめる）", () => removeExtra(p.id)]
          : ["hide", "x", "マップから外す", () => { this.hiddenProjects.push(p.id); save("hidden", this.hiddenProjects); }],
      ];
      // A click on the card shows the project in the drawer; its buttons only do their own thing.
      const opens = p.id !== NO_PROJECT;
      return div().w(PROJECT_W).flex_none().self_start().flex().items_center().min_h(ROW)
        .child(v_flex().id(`project-${p.id}`).w_full().rounded(R.md).border(1).overflow_hidden()
          .border_color(p.identifier && p.identifier === shownProject ? t.accent : hue ? hue + "b3" : t.input).bg(hue ? hue + "1f" : t.raised)
          .when(opens, (el) => el.cursor_pointer().hover((s) => s.bg(hue ? hue + "33" : t.hover)).tooltip("右に Project の内容を出す").on_click(() => this.openProject(p)))
          .child(v_flex().px(12).pt(12).pb(12).gap(8)
            .when(Boolean(p.identifier), (el) => el.child(copyId(`pid-${p.id}`, p.identifier).self_start().text_size(11).font_medium().text_color(t.muted)))
            .child(div().text_size(12).font_bold().text_color(t.foreground).child(p.name))
            .when(Boolean(p.extra), (el) => el.child(div().text_size(11).text_color(t.dim).child("追加した Project ・ 全員の Issue")))
            .child(h_flex().gap(8).items_center()
              .child(div().w(TRACK).h(4).flex_none().rounded(R.full).bg(t.input)
                .child(div().h_full().w(progress > 0 ? Math.max(4, fill) : 0).rounded(R.full).bg(hue ?? t.accent)))
              .child(div().flex_none().text_size(11).text_color(t.muted).child(p.progress != null ? `${Math.round(progress * 100)}% 完了` : `${p.done} / ${p.total} 完了`))))
          .child(h_flex().h(32).px(4).gap(4).flex_none().items_center().justify_end().border_t(1).border_color(hue ? hue + "40" : t.border)
            .children(actions.map(([id, name, tip, act]) => div().id(`${id}-${p.id}`).w(24).h(24).flex_none().flex().items_center().justify_center().rounded(R.sm).cursor_pointer()
              .tooltip(tip).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); act(); cx.notify(); })
              .child(name ? ico(name, 14, t.muted) : div().size(12).flex_none().rounded(R.full).bg(hue ?? t.muted).border(1).border_color(t.input)))))
          // The colors to pick from, under the buttons while the color button is on.
          .when(this.colorPick === p.id, (el) => el.child(v_flex().id(`hues-${p.id}`).px(12).py(12).gap(8).border_t(1).border_color(hue ? hue + "40" : t.border).on_click(stop)
            .child(div().flex().flex_wrap().gap(8).children(PICK_COLORS.map(([label, hex], k) => div().id(`hue-${p.id}-${k}`).size(24).flex_none().rounded(R.full)
              .bg(shownHue(hex, dark)).cursor_pointer().tooltip(label).hover((s) => s.opacity(0.8))
              .when(fixed === hex.toLowerCase(), (e) => e.border(2).border_color(t.foreground))
              .on_click((_e, cx) => { cx.stop_propagation(); this.pickColor(p, hex, cx); }))))
            .when(Boolean(fixed), (e) => e.child(div().id(`hue-auto-${p.id}`).self_start().text_size(11).text_color(t.muted).cursor_pointer()
              .hover((s) => s.text_color(t.foreground).underline())
              .on_click((_e, cx) => { cx.stop_propagation(); this.pickColor(p, null, cx); }).child("自動の色に戻す"))))));
    };

    const blocks = visible.map((id) => {
      const p = projects.get(id);
      const tops = inOrder(p.tops).filter(wanted);
      const whole = wholeOf(id);
      // An added project with nothing to show yet still stands there, so adding it visibly worked.
      if (!tops.length && !whole.length && (!p.extra || q || filter !== "all")) return null;
      drawn.push(id);
      if (!tops.length && !whole.length) {
        line = hueOf(id) ? hueOf(id) + "99" : t.input;
        return div().flex().flex_row().mb(24).child(projectBox(p)).child(stub())
          .child(div().h(ROW).flex().items_center().text_color(t.dim).child(this.loading ? "Issue を読み込み中…" : "表示する Issue がありません。"));
      }
      const lead = whole.length ? 1 : 0, total = tops.length + lead;
      line = hueOf(id) ? hueOf(id) + "99" : t.input;
      // A milestone's name stands over its first issue, on the trunk.
      const rows = lead ? [branch(0, total, wholeRow(p, whole))] : [];
      tops.forEach((n, i) => {
        const m = n.milestone, before = tops[i - 1]?.milestone, k = i + lead;
        if (m && m.id !== before?.id) rows.push(div().flex().flex_row().h(20).items_end()
          .child(div().w(ELBOW).flex_none().self_stretch().when(k > 0, (el) => el.border_l(1.5).border_color(line)))
          .child(div().pl(2).text_size(11).font_medium().text_color(t.dim).child(m.date ? `${m.name} ・ ${m.date.slice(5).replace("-", "/")} まで` : m.name)));
        rows.push(branch(k, total, group(n)));
      });
      return div().flex().flex_row().mb(24).child(projectBox(p)).child(stub())
        .child(v_flex().children(rows));
    }).filter(Boolean);

    // A column's name, and at its right end the button about what the column holds.
    const heading = (label, width, button = null) => h_flex().w(width).flex_none().gap(4).items_center().justify_between()
      .child(div().min_w(0).truncate().child(label)).when(Boolean(button), (el) => el.child(button));
    // The line after a column's heading: drag it to resize that column, double-click for its usual width.
    const grip = (col, width) => div().id(`grip-${col}`).w(width).h_full().flex_none().flex().items_center().justify_center().cursor_col_resize()
      .tooltip("ドラッグで列の幅を変える（ダブルクリックで元の幅）")
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count >= 2) { this.cols[col] = COLS[col].start; save("cols", this.cols); this.drag = null; }
        else this.drag = { col, x: e.position.x, width: this.cols[col] };
        cx.notify();
      })
      .child(div().w(this.drag?.col === col ? 2 : 1).h(16).rounded(R.full).bg(this.drag?.col === col ? t.accent : t.input));
    return v_flex().id("map-root").size_full().min_h(0).bg(t.canvas).text_size(12)
      // A column being dragged follows the pointer anywhere over the map, until the button is let go.
      .on_mouse_move((e, cx) => {
        if (!this.drag) return;
        const c = COLS[this.drag.col];
        const width = Math.round(Math.max(c.min, Math.min(c.max, this.drag.width + e.position.x - this.drag.x)));
        if (width !== this.cols[this.drag.col]) { this.cols[this.drag.col] = width; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (!this.drag) return;
        this.drag = null;
        save("cols", this.cols);
        cx.notify();
      })
      .child(h_flex().h(32).px(16).flex_none().items_center().text_size(11).font_medium().text_color(t.dim).border_b(1).border_color(t.border)
        .child(heading("PROJECT", PROJECT_W, headButton(t, "add-project", h_flex().gap(4).items_center().child(ico("plus", 12, this.picker.open ? t.foreground : t.muted)).child("Project"),
          "好きな Project をマップに入れる（その Project の Issue を全部出す）", (_e, cx) => this.togglePicker(cx)).when(this.picker.open, (el) => el.bg(t.selected).text_color(t.foreground))))
        .child(grip("project", STUB + ELBOW))
        .child(heading("ISSUE", ISSUE_W, this.threads?.size > 0 ? headButton(t, "judge", this.judging ? "判断待ちを判定中…" : "判断待ちを判定",
          `Slack のスレッドを Claude（Haiku）が読み、あなたの判断待ちの issue を見つける。平日 9:00〜18:00 に 30 分ごと。押すと今すぐ。新しい投稿のないスレッドは前回の判定のまま${this.waiting.at ? `（${clock(this.waiting.at)} 判定）` : ""}\n${this.judgeError ? `前回は失敗: ${this.judgeError}` : ""}`,
          (_e, cx) => this.judge(cx)).when(Boolean(this.judgeError), (el) => el.text_color(t.blocked)) : null))
        .child(grip("issue", STUB))
        .child(div().flex_1().min_w(0).truncate().child("AGENT"))
        // What is about the whole map. When it was read is in the button's tooltip: there is no room beside it.
        .child(h_flex().flex_none().gap(4).items_center()
          .child(headButton(t, "source", `データの元: ${sourceLabel()}`, "マップが Project と Issue を読む先（Linear・GitHub・Notion）を変える", (_e, cx) => this.openSetup(cx)))
          .child(headButton(t, "refresh", this.loading ? "更新中…" : "再読み込み", `${sourceLabel()} と PR を取り直す${this.fetchedAt ? `（${clock(this.fetchedAt)} 更新）` : ""}`, (_e, cx) => this.refresh(cx)))))
      .when(this.picker.open, (el) => el.child(this.pickerPanel(t)))
      .when(Boolean(this.error), (el) => el.child(this.problem(t)))
      .child(v_flex().id("map-scroll").flex_1().min_h(0).px(16).py(16).overflow_y_scrollbar()
        .children(blocks)
        .when(blocks.length === 0 && !this.error, (el) => el.child(div().py(32).text_color(t.muted).child(this.issues.length ? "この条件に合う issue はありません。" : this.loading ? `${sourceLabel()} から読み込み中…` : "あなたに割り当てられた issue はありません。")))
        .when(loose.length > 0 && (filter === "all" || filter === "agents" || loose.some((a) => a.status === filter)) && !q, (el) => el
          .child(div().mt(6).mb(4).text_size(11).font_medium().text_color(t.dim).child("ISSUE に結び付いていないエージェント（タブ名に issue 番号を入れると結び付きます）"))
          .child(cards(filter === "all" || filter === "agents" ? loose : loose.filter((a) => a.status === filter))))
        .when(looseRuns.size > 0 && (filter === "all" || filter === "agents") && !q, (el) => el
          .child(div().mt(12).mb(4).text_size(11).font_medium().text_color(t.dim).child(`ISSUE に結び付いていない ${sessionWord()} のセッション（Bot ごと・直近 ${SESSION_DAYS} 日）`))
          .children([...looseRuns].sort(([a], [b]) => a.localeCompare(b)).map(([bot, groups]) => div().flex().flex_row()
            .child(div().w(PROJECT_W).h(ROW).flex_none().flex().items_center().text_size(12).font_bold().text_color(t.foreground).child(bot))
            .child(cardRow(groups.map((g) => { const folder = g.latest.cwd.split("/").slice(-2).join("/"); return runCard(g, folder, folder); }))))))
        .when(Boolean(this.sessionError), (el) => el.child(div().mt(8).text_size(11).text_color(t.blocked).child(`セッションを読めませんでした: ${this.sessionError}`)))
        .when(this.hiddenProjects.length > 0, (el) => el.child(headButton(t, "unhide", `外したプロジェクト ${this.hiddenProjects.length} 件を戻す`, null,
          (_e, cx) => { this.hiddenProjects = []; save("hidden", []); cx.notify(); }).mt(12).self_start())));
  }

  problem(t) {
    const text = `${this.error}${this.fetchedAt ? `（${clock(this.fetchedAt)} 時点の内容を表示中）` : ""}`;
    return div().mx(16).mt(12).px(12).py(8).flex_none().rounded(8).bg(t.blocked + "1f").border(1).border_color(t.blocked + "66").text_size(12).text_color(t.foreground).child(text);
  }

  // ---- the drawer's bar ----------------------------------------------------

  // The bar over the drawer, or (props.target "bots-term") over the bots view's terminal pane, which
  // only ever shows the active tab.
  drawerHead(t) {
    const target = props()?.target ?? "drawer";
    if (target === "drawer" && find(layout(), "drawer-body")?.active === "drawer-session") return this.sessionHead(t);
    if (target === "drawer" && find(layout(), "drawer-body")?.active === "drawer-issue") return this.issueHead(t);
    const button = (...a) => headButton(t, ...a);
    // Every tab, so a plain shell is as reachable as an agent; the shown one can be closed here.
    // Spaces follow one another, a thin line between them.
    const tabs = spaces().flatMap((sp, i) => sp.tabs.map((x, j) => ({ ...x, shown: sp.active && x.active, first: i > 0 && j === 0 })));
    const tab = (x) => {
      const color = t[x.status] ?? t.dim;
      return h_flex().id(`dt-${x.id}`).h(24).pl(8).pr(x.shown ? 4 : 8).gap(6).flex_none().items_center().rounded(R.sm)
        .bg(x.shown ? t.selected : t.surface).text_color(x.shown ? t.foreground : t.muted)
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => run("tab.select", { id: x.id }))
        .when(Boolean(STATUS_WORD[x.status]), (el) => el.tooltip(STATUS_WORD[x.status]))
        .child(div().size(8).flex_none().rounded(R.full).when(Boolean(x.status), (el) => el.bg(color)).when(!x.status, (el) => el.border(1.5).border_color(t.dim)))
        .child(div().max_w(150).truncate().child(x.named ? clean(x.name) : `ターミナル ${x.name}`))
        // The states that ask for the person say so in words, not only by the dot's color.
        .when(x.status === "blocked" || x.status === "done", (el) => el.child(div().flex_none().text_size(11).text_color(color).child(STATUS_WORD[x.status])))
        .when(x.shown, (el) => el.child(div().id(`dtc-${x.id}`).w(20).h(20).flex_none().flex().items_center().justify_center().rounded(R.sm).text_size(11).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("このタブを閉じる（中のプログラムも終了します）")
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: x.id }); }).child(ico("x", 12, t.dim))));
    };
    // The shown agent waits on a numbered choice: answer it from here, one key each.
    const waiting = blockedShown();
    const choices = waiting ? choicesOf(waiting.address) : [];
    const answer = (c) => div().id(`ans-${c.key}`).h(24).px(8).flex_none().max_w(150).flex().items_center().rounded(R.sm)
      .bg(t.blocked + "26").text_color(t.blocked).cursor_pointer().hover((s) => s.bg(t.blocked + "40"))
      .tooltip(`${c.key}. ${c.label}\n押すと「${c.key}」キーを送ります`)
      .on_click(() => run("terminal.send_key", { keys: String(c.key), terminal: waiting.address }))
      .child(div().truncate().child(`${c.key} ${c.label}`));
    const changes = target === "drawer" && find(layout(), "drawer-body")?.active === "drawer-changes";
    return h_flex().size_full().px(12).gap(4).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().id("drawer-tabs").flex_1().min_w(0).h_full().gap(4).items_center().overflow_x_scrollbar()
        .children(tabs.flatMap((x) => (x.first ? [div().w(1).h(16).mx(4).flex_none().bg(t.input), tab(x)] : [tab(x)]))))
      .when(choices.length > 0 && !changes, (el) => el.child(h_flex().flex_none().gap(4).items_center()
        .child(div().flex_none().text_size(11).text_color(t.muted).child("答える"))
        .children(choices.map(answer))))
      .when(target === "drawer", (el) => el.child(button("changes", changes ? "ターミナル" : "変更", changes ? "ターミナルに戻す" : "このタブのフォルダの git の変更を見る",
        () => run("layout.select", { stack: "drawer-body", child: changes ? "drawer-agent" : "drawer-changes" }))))
      .child(button("full", "全画面", "マップを隠してターミナルだけにする", () => showView("agent-view")))
      .child(button("close", ico("x", 14, t.muted), "引き出しを閉じる（タブは動いたままです）", () => run("layout.hide", { id: target })));
  }

  // The bar over a transcript: which session of the card, and a way to carry it on here.
  sessionHead(t) {
    const pick = sessionPick();
    const s = sessionNow();
    const color = s?.live ? t.working : t.dim;
    const button = (...a) => headButton(t, ...a);
    const step = (by) => setShared("issue-map.session", { ...pick, index: Math.min(pick.sessions.length - 1, Math.max(0, pick.index + by)) });
    return h_flex().size_full().px(12).gap(6).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12)
      .child(div().size(8).flex_none().rounded(R.full).when(Boolean(s?.live), (el) => el.bg(color)).when(!s?.live, (el) => el.border(1.5).border_color(color)))
      .child(div().truncate().font_bold().text_color(t.foreground).child(s ? pick.label : "セッションなし"))
      .when(Boolean(s), (el) => el.child(div().flex_none().text_color(t.muted).child(TOOL[s.tool]?.name ?? s.tool)))
      .when(Boolean(s), (el) => el.child(div().flex_none().text_color(color).child(s.live ? "動作中" : `${ago(s.at)} 終了`)))
      .child(div().flex_1())
      .when((pick?.sessions.length ?? 0) > 1, (el) => el
        .child(button("newer", ico("chevron-left", 14, t.muted), "新しいセッションへ", () => step(-1)))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`${pick.index + 1}/${pick.sessions.length}`))
        .child(button("older", ico("chevron-right", 14, t.muted), "古いセッションへ", () => step(1))))
      .when(Boolean(s), (el) => el.child(button("cursor", h_flex().gap(4).items_center().child("Cursor").child(ico("external-link", 12, t.muted)), `Cursor で開く\n${s.cwd}`, () => openInCursor(s.cwd))))
      .when(Boolean(s) && !s.live && s.tool === "claude", (el) => el.child(button("resume", "再開", "このセッションを claude -r で新しいタブに再開する", () =>
        openOverlay({ mod: "confirm", kind: "dialog", width: 460, height: 190, props: {
          title: "このセッションを Herdr で再開しますか？",
          detail: `${s.cwd}\n${sessionWord()} が同じセッションを続けて使う場合は、再開しないでください。`,
          command: { name: "tab.new", args: { name: `${pick.label} ${sessionWord()} の続き`, folder: s.cwd, argv: ["claude", "-r", s.id] } },
        } }))))
      .child(button("close", ico("x", 14, t.muted), "引き出しを閉じる", () => run("layout.hide", { id: "drawer" })));
  }

  // ---- an issue's text and comments -----------------------------------------

  // The bar over an issue: which one, and a way to Linear and to read it again.
  issueHead(t) {
    const pick = shared("issue-map.issue");
    const button = (...a) => headButton(t, ...a);
    return h_flex().size_full().px(12).gap(6).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12)
      .when(pick?.kind === "project", (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("Project")))
      .child(div().flex_none().text_color(t.muted).child(pick?.key ?? ""))
      .child(div().flex_1().min_w(0).truncate().font_bold().text_color(t.foreground).child(pick?.title ?? "issue"))
      .when(Boolean(pick), (el) => el
        .child(button("issue-reload", "更新", `${sourceLabel()} から読み直す`, () => setShared("issue-map.issue", { ...pick, at: Date.now() }))))
      .when(Boolean(pick?.url), (el) => el
        .child(button("issue-linear", h_flex().gap(4).items_center().child(SOURCES[sourceNow()?.kind]?.name ?? "開く").child(ico("external-link", 12, t.muted)), "ブラウザで開く", () => exec("open", [pick.url]))))
      .child(button("close", ico("x", 14, t.muted), "引き出しを閉じる", () => run("layout.hide", { id: "drawer" })));
  }

  initIssue(cx) {
    // The comment being written, kept per issue so a draft never goes to another one.
    this.composer = EditorState.new({ language: "markdown", line_numbers: false, folding: false, soft_wrap: true, font_size: 12.5, value: "" });
    // The editor starts a line on Enter itself and also reports it as `submit`: only ⌘Enter sends.
    this.composer.on("submit", (e, cx) => { if (e?.secondary) this.sendComment(cx); });
    this.drafts = {};
    this.draftRef = null;
    this.replyTo = null;
    this.sending = false;
    this.sendError = null;
    this.detail = null;
    this.detailFor = null;
    this.detailError = null;
    this.issueScroll = ScrollHandle.new();
  }

  // Reads the issue the map picked, when it is another one or was asked again ("更新").
  loadIssue(cx, pick) {
    const want = `${refOf(pick)}|${pick.at}`;
    this.detailFor = want;
    this.detailError = null;
    if (this.detailRef !== refOf(pick)) this.detail = null;
    this.switchDraft(refOf(pick));
    cx.spawn(async (cx) => {
      try {
        const project = pick.kind === "project";
        const detail = project ? await sourceApi().project(pick.id, pick.slug) : await sourceApi().issue(pick.id);
        if (this.detailFor !== want) return;
        this.detail = { ...detail, kind: project ? "project" : "issue" };
        this.detailRef = refOf(pick);
        // The bar shows what was read: a link gives only a key or a slug, a project no URL.
        const known = project ? { key: detail.identifier ?? "", title: detail.name, url: detail.url } : { key: detail.key, title: detail.title, url: detail.url };
        if (Object.keys(known).some((k) => known[k] !== pick[k])) setShared("issue-map.issue", { ...pick, ...known });
        if (this.toEnd) { this.toEnd = false; cx.timer.after(50, (cx) => { this.issueScroll.scroll_to_item(6 + detail.comments.length); cx.notify(); }); }
      } catch (e) {
        if (this.detailFor === want) this.detailError = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  // The draft follows the issue shown: the one left is kept, the one opened brought back.
  switchDraft(ref) {
    if (ref === this.draftRef) return;
    if (this.draftRef != null) this.drafts[this.draftRef] = this.composer.value();
    this.composer.set_value(this.drafts[ref] ?? "");
    this.draftRef = ref;
    this.replyTo = null;
    this.sendError = null;
  }

  // Writes the draft to Linear as a comment on the issue shown (a reply when one was picked), then
  // reads the issue again and goes to the end of its comments.
  sendComment(cx) {
    const d = this.detail;
    const body = this.composer.value().trim();
    if (this.sending || !body || d?.kind !== "issue" || this.detailRef !== this.draftRef || !sourceApi().comment) return;
    // Linear threads one level deep: a reply to a reply answers its thread.
    const r = this.replyTo;
    const parent = r ? (r.parent && d.comments.some((c) => c.id === r.parent) ? r.parent : r.id) : null;
    // Another issue may be shown, or more be written, by the time it is sent.
    const ref = this.draftRef, written = this.composer.value(), here = () => this.draftRef === ref;
    this.sending = true;
    this.sendError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await sourceApi().comment(d.id, body, parent);
        delete this.drafts[ref];
        if (here()) {
          if (this.composer.value() === written) this.composer.set_value("");
          this.replyTo = null;
          this.toEnd = true;
          const pick = shared("issue-map.issue");
          if (pick) setShared("issue-map.issue", { ...pick, at: Date.now() });
        }
      } catch (e) {
        // The draft stays, to send again.
        if (here()) this.sendError = String(e?.message ?? e);
        else notify({ title: `${d.key} へのコメントを送れませんでした`, body: String(e?.message ?? e).slice(0, 200), level: "error" });
      }
      this.sending = false;
      cx.notify();
    });
  }

  // To the comments, past a long text: the end of the list first, then their heading, so the heading
  // stands at the top when there is more below it (the list scrolls only as far as it must).
  jumpToComments(cx) {
    const d = this.detail;
    if (!d) return;
    // The list's children: title, chips, details, line, text, line, the heading, then the comments.
    const HEADING = 6;
    this.issueScroll.scroll_to_item(HEADING + Math.max(1, d.comments.length));
    cx.timer.after(50, (cx) => { this.issueScroll.scroll_to_item(HEADING); cx.notify(); });
  }

  issueView(t, cx) {
    const pick = shared("issue-map.issue");
    if (pick && this.detailFor !== `${refOf(pick)}|${pick.at}`) this.loadIssue(cx, pick);
    // "コメントへ" asked from elsewhere (a key, a script) through the pick.
    if (pick?.jump && pick.jump !== this.jumped && this.detailRef === refOf(pick) && this.detail?.kind === "issue") { this.jumped = pick.jump; this.jumpToComments(cx); }
    const d = this.detail;
    const shell = v_flex().size_full().min_h(0).bg(t.background).text_size(12).text_color(t.foreground);
    if (!pick) return shell.child(div().p(16).text_color(t.muted).child("マップの issue を押すと、ここに内容が出ます。"));
    if (this.detailError) return shell.child(problemBox(t, this.detailError).m(16));
    if (!d || this.detailRef !== refOf(pick)) return shell.child(div().p(16).text_color(t.muted).child("読み込み中…"));
    if (d.kind === "project") return this.projectView(t, d, shell);
    const chip = (label, color) => h_flex().h(20).px(6).gap(6).flex_none().items_center().rounded(R.sm).bg((color ?? t.dim) + "26").text_size(11).text_color(t.foreground)
      .when(Boolean(color), (el) => el.child(div().size(8).flex_none().rounded(R.full).bg(color))).child(label);
    const meta = (label, value) => (value ? h_flex().gap(6).text_size(11).child(div().flex_none().text_color(t.dim).child(label)).child(div().text_color(t.muted).child(value)) : null);
    // Replies are drawn under the comment they answer, set in.
    const top = d.comments.filter((c) => !c.parent || !d.comments.some((p) => p.id === c.parent));
    const replies = (c) => d.comments.filter((r) => r.parent === c.id);
    const comment = (c, inset) => v_flex().id(`cmt-${c.id}`).flex_none().ml(inset ? 20 : 0).px(12).py(8).gap(6).rounded(R.md).border(1).border_color(t.border).bg(t.surface)
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(div().font_bold().text_color(t.foreground).child(c.user))
        .when(c.bot, (el) => el.child(chip("bot")))
        .child(div().text_color(t.dim).child(ago(new Date(c.at).getTime())))
        .when(c.edited, (el) => el.child(div().text_color(t.dim).child("（編集済み）")))
        .child(div().flex_1())
        .when(Boolean(sourceApi().comment), (el) => el.child(div().id(`cmt-reply-${c.id}`).flex_none().px(6).h(20).flex().items_center().rounded(R.sm).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("このコメントに返信する")
          .on_click((_e, cx) => { this.replyTo = c; this.composer.focus(); cx.notify(); }).child("返信"))))
      .child(TextView.markdown(`cmt-body-${c.id}`, c.body || "（本文なし）").selectable(true).on_link_click((url) => openLink(url)));
    const r = this.replyTo;
    const composer = v_flex().flex_none().px(16).py(12).gap(6).border_t(1).border_color(t.border).bg(t.surface)
      .when(Boolean(r), (el) => el.child(h_flex().gap(6).items_center().text_size(11).text_color(t.muted)
        .child(div().flex_none().child(`返信先: ${r.user}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(r.body.replace(/\s+/g, " ").slice(0, 80)))
        .child(div().id("reply-cancel").flex_none().w(20).h(20).flex().items_center().justify_center().rounded(R.sm).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("返信をやめて、ふつうのコメントにする").on_click((_e, cx) => { this.replyTo = null; cx.notify(); }).child(ico("x", 12, t.dim)))))
      .child(div().h(88).rounded(R.md).border(1).border_color(t.input).bg(t.background).overflow_hidden().child(Editor.new(this.composer).size_full()))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11).text_color(this.sendError ? t.blocked : t.dim)
          .child(this.sendError ?? `Markdown で書けます。送ると ${sourceLabel()} に、あなたの名前で載ります。`))
        .child(div().id("comment-send").flex_none().px(12).h(24).flex().items_center().rounded(R.sm).text_size(12)
          .bg(this.sending ? t.input : t.solid).text_color(this.sending ? t.muted : t.solid_foreground)
          .when(!this.sending, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)))
          .on_click((_e, cx) => this.sendComment(cx))
          .child(this.sending ? "送信中…" : h_flex().gap(6).items_center().child(r ? "返信" : "コメント").child(div().text_size(11).opacity(0.7).child("⌘Enter")))));
    return shell.child(v_flex().id("issue-scroll").flex_1().min_h(0).px(16).py(16).gap(12).overflow_y_scrollbar().track_scroll(this.issueScroll)
      .child(div().text_size(14).font_bold().text_color(t.foreground).child(d.title))
      .child(h_flex().flex_wrap().gap(6).items_center()
        .child(chip(d.state?.name ?? "", d.state?.color ?? null))
        .when(Boolean(d.priority) && d.priority !== "No priority", (el) => el.child(chip(d.priority)))
        .children(d.labels.map((l) => chip(l.name, l.color)))
        .child(div().flex_1())
        .child(h_flex().id("to-comments").h(20).px(6).gap(4).flex_none().items_center().rounded(R.sm).text_size(11).text_color(t.muted)
          .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("本文を飛ばしてコメントへ")
          .on_click((_e, cx) => { this.jumpToComments(cx); cx.notify(); })
          .child(`コメント ${d.comments.length} 件へ`).child(ico("chevron-down", 12, t.muted))))
      .child(v_flex().gap(2).children([
        meta("担当", d.assignee ?? "未割り当て"),
        meta("プロジェクト", d.project),
        meta("期日", d.due),
        meta("作成", `${d.creator ?? "（不明）"}・${ago(new Date(d.createdAt).getTime())}`),
        meta("更新", ago(new Date(d.updatedAt).getTime())),
      ].filter(Boolean)))
      .child(div().h(1).flex_none().bg(t.border))
      .child(d.description.trim() ? TextView.markdown(`issue-desc-${d.id}`, d.description).selectable(true).on_link_click((url) => openLink(url)) : div().text_color(t.muted).child("説明はありません。"))
      .child(div().h(1).flex_none().bg(t.border))
      .child(div().text_size(12).font_bold().text_color(t.muted).child(`コメント ${d.comments.length}`))
      .when(d.comments.length === 0, (el) => el.child(div().text_color(t.muted).child("コメントはありません。")))
      .children(top.flatMap((c) => [comment(c, false), ...replies(c).map((x) => comment(x, true))])))
      // Comments are written from here where the source takes them (Linear).
      .when(Boolean(sourceApi().comment), (el) => el.child(composer));
  }

  // A project in the drawer: how far and by when, its summary and text, its milestones, and the
  // latest status updates.
  projectView(t, d, shell) {
    const chip = (label, color) => h_flex().h(20).px(6).gap(6).flex_none().items_center().rounded(R.sm).bg((color ?? t.dim) + "26").text_size(11).text_color(t.foreground)
      .when(Boolean(color), (el) => el.child(div().size(8).flex_none().rounded(R.full).bg(color))).child(label);
    const meta = (label, value) => (value ? h_flex().gap(6).text_size(11).child(div().flex_none().text_color(t.dim).child(label)).child(div().text_color(t.muted).child(value)) : null);
    const day = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : null);
    const HEALTH = { onTrack: ["順調", t.ansi2], atRisk: ["リスクあり", t.ansi3], offTrack: ["遅れ", t.ansi1] };
    const section = (label) => div().pt(4).text_size(12).font_bold().text_color(t.muted).child(label);
    const update = (u) => v_flex().id(`upd-${u.id}`).flex_none().px(12).py(8).gap(6).rounded(R.md).border(1).border_color(t.border).bg(t.surface)
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(div().font_bold().text_color(t.foreground).child(u.user))
        .when(Boolean(HEALTH[u.health]), (el) => el.child(chip(HEALTH[u.health][0], HEALTH[u.health][1])))
        .child(div().text_color(t.dim).child(ago(new Date(u.at).getTime())))
      )
      .child(TextView.markdown(`upd-body-${u.id}`, u.body || "（本文なし）").selectable(true).on_link_click((url) => openLink(url)));
    return shell.child(v_flex().id("project-scroll").flex_1().min_h(0).px(16).py(16).gap(12).overflow_y_scrollbar()
      .child(div().text_size(14).font_bold().text_color(t.foreground).child(d.name))
      .child(h_flex().flex_wrap().gap(6).items_center()
        .when(Boolean(d.status), (el) => el.child(chip(d.status.name, d.status.color)))
        .when(d.progress != null, (el) => el.child(chip(`${Math.round(d.progress * 100)}% 完了`)))
        .child(div().flex_1())
        // Every issue of the project on the map, whoever has them (or no longer).
        .child(extraNow().some((x) => x.id === d.id)
          ? div().id("extra-remove").h(24).px(8).flex_none().flex().items_center().rounded(R.sm).text_size(11).text_color(t.muted).cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("追加をやめる（あなたの Issue は残ります）").on_click(() => removeExtra(d.id)).child("マップから外す")
          : d.led && !(shared("issue-map.hiddenProjects") ?? []).includes(d.id) ? div().flex_none().text_size(11).text_color(t.dim).child("自分が Lead（表示中）")
          : div().id("extra-add").h(24).px(8).flex_none().flex().items_center().rounded(R.sm).bg(t.solid).text_size(11).text_color(t.solid_foreground).cursor_pointer()
            .hover((s) => s.opacity(0.85)).tooltip("マップに入れて、この Project の Issue を全部出す").on_click(() => addExtra({ id: d.id, name: d.name, identifier: d.identifier })).child("マップに入れる")))
      .child(v_flex().gap(2).children([
        meta("リード", d.lead ?? "なし"),
        meta("期間", d.start || d.target ? `${day(d.start) ?? "未定"} 〜 ${day(d.target) ?? "未定"}` : null),
        meta("更新", ago(new Date(d.updatedAt).getTime())),
      ].filter(Boolean)))
      .when(Boolean(d.summary.trim()), (el) => el.child(div().text_color(t.muted).child(d.summary)))
      .child(div().h(1).flex_none().bg(t.border))
      .child(d.content.trim() ? TextView.markdown(`project-content-${d.id}`, d.content).selectable(true).on_link_click((url) => openLink(url)) : div().text_color(t.muted).child("説明はありません。"))
      .when(d.milestones.length > 0, (el) => el
        .child(div().h(1).flex_none().bg(t.border))
        .child(section(`マイルストーン ${d.milestones.length}`))
        .children(d.milestones.map((m) => h_flex().gap(8).items_center().text_size(12)
          .child(div().size(8).flex_none().rounded(R.full).border(1.5).border_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(m.name))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(day(m.target) ?? "期日なし")))))
      // Linear's project updates; other sources have none.
      .when(d.updates != null, (el) => el
        .child(div().h(1).flex_none().bg(t.border))
        .child(section("最近の進捗報告"))
        .when(d.updates.length === 0, (el) => el.child(div().text_color(t.muted).child("進捗報告はありません。")))
        .children(d.updates.map(update))));
  }

  // ---- a headless session's transcript --------------------------------------

  initSession(cx) {
    this.turns = [];
    // Over the requests: the bot that sent them (a headless session's are Grok Bot's), else the person (me.json).
    cx.spawn(async (cx) => { this.me = await personalSettings(); cx.notify(); });
    this.loaded = null;
    this.reading = false;
    this.readError = null;
    this.scroll = ScrollHandle.new();
    // A running session keeps writing: read again while its transcript is on screen.
    cx.timer.every(5000, (cx) => {
      const l = layout();
      if (find(l, "drawer-body")?.active === "drawer-session" && !find(l, "drawer")?.hidden) this.readSession(cx);
    });
  }

  readSession(cx) {
    const s = sessionNow();
    if (!s || this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        const turns = s.file ? await transcript(s.tool, s.file) : [];
        if (s.id !== this.loaded || turns.length !== this.turns.length || turns.at(-1)?.text !== this.turns.at(-1)?.text) {
          // To its end when just opened, or when the end was in view.
          const follow = s.id !== this.loaded || atEnd(this.scroll);
          this.turns = turns;
          // The end mark after the last run (session()). Markdown settles its height after the first layout: once more after it.
          const toEnd = () => this.scroll.scroll_to_item(groupTurns(this.turns).length);
          if (follow) { toEnd(); cx.timer.after(200, (cx) => { toEnd(); cx.notify(); }); }
        }
        this.readError = null;
      } catch (e) {
        this.readError = String(e?.message ?? e);
      }
      this.loaded = s.id;
      this.reading = false;
      cx.notify();
    });
  }

  session(t, cx) {
    const s = sessionNow();
    if (s && s.id !== this.loaded) this.readSession(cx);
    const ready = s && s.id === this.loaded;
    const rows = ready ? chatRows(t, this.turns, { id: `turn-${s.id}`, agent: TOOL[s.tool], person: s.bot ?? this.me?.name, mono: settingsFont() }) : [];
    return v_flex().size_full().min_h(0).bg(t.background)
      .child(v_flex().id("session-scroll").flex_1().min_h(0).px(8).py(12).gap(4).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows)
        // The end mark: a run can be taller than the view, so scrolling to the run itself may stop at its top.
        .when(rows.length > 0, (el) => el.child(div().h(1).flex_none()))
        .when(!s, (el) => el.child(div().text_color(t.muted).text_size(12).child("カードを押すと、そのセッションのやり取りがここに出ます。")))
        .when(Boolean(s) && !ready, (el) => el.child(div().text_color(t.muted).text_size(12).child("読み込み中…")))
        .when(ready && this.turns.length === 0 && !this.readError, (el) => el.child(div().text_color(t.muted).text_size(12).child("このセッションにはまだやり取りがありません。")))
        .when(Boolean(this.readError), (el) => el.child(div().text_color(t.blocked).text_size(12).child(this.readError))))
      .child(div().px(12).py(6).flex_none().border_t(1).border_color(t.border).text_size(11).text_color(t.dim).truncate()
        .child(s ? `読み取り専用 ・ ${s.cwd}` : "読み取り専用"));
  }

  // ---- Grok Bot's bots -------------------------------------------------------

  initBots(cx) {
    this.botsQuery = InputState.new({ placeholder: "Bot の名前で絞る" });
    this.botsQuery.on("change", (_e, cx) => cx.notify());
    // The bot shown on the right (its id); none: the list's first.
    this.botPick = load("botPick", null);
    // The list's width (px at zoom 1), set by dragging the line beside it; `botResize` while dragged:
    // `{ x, width }`, where the press was (window px) and the width then.
    this.botListW = load("botListW", BOT_LIST.start);
    this.botResize = null;
    // The shown bot's side: "talk" (its conversation as Grok Bot keeps it) or "words" (approvals and the summary).
    this.botTab = load("botTab", "talk");
    // The shown bot's conversation: `{ id, talkAt, items, error }`, read again when Grok Bot writes it
    // (`talkAt`); `talkToEnd` scrolls to its last entry on the next render.
    this.talk = null;
    this.talkLoading = false;
    this.talkScroll = ScrollHandle.new();
    this.talkToEnd = false;
    // The view shows "bots" (the list and the shown bot) or "slack" (the threads in the bots' Slack
    // channels). `threads`: `{ at, items, error }` as last read (kept across starts). The list is
    // narrowed by channels (`threadChans`: their ids), bots (`threadBots`: their ids) and reactions
    // (`threadReacts`: their labels, "none" for none): any of those picked in a row, every row; a row
    // with none picked keeps every thread. `threadPick` is the thread shown on the right
    // ("<channel>:<ts>"), `notes` its words by Claude by the same key (`{ latestAt, summary, next,
    // waiting, error }`, kept), `noting` the keys being read. `botSlack` (grokSlack) says which bot
    // started or replied in which thread. `me` is me.json (the channels, the Slack workspace, the name).
    this.botMode = load("botMode", "bots");
    this.threads = load("botThreads", null);
    this.threadsLoading = false;
    this.threadChans = load("threadChans", []);
    this.threadBots = load("threadBots", []);
    this.threadReacts = load("threadReacts", []);
    // Left by the version that picked one of each.
    ["threadChan", "threadBot", "threadReact"].forEach((k) => localStorage.removeItem(k));
    this.threadPick = null;
    this.notes = load("threadNotes", {});
    this.noting = new Set();
    // Whether each listed thread waits for the person (`threadWaits`: key → { latestAt, waiting, reason },
    // kept until a new post comes), by judgeThreads or a thread's note.
    this.threadWaits = load("threadWaits", {});
    this.threadJudging = false;
    this.threadJudgeError = null;
    this.botSlack = [];
    // The Slack user each bot posts as (`botUsers`: user id → bot id, kept), learnt from a reply of
    // the bot's; `posterAsked` the bots asked about this start.
    this.botUsers = load("botUsers", {});
    this.posterAsked = new Set();
    this.me = null;
    if (checking()) return;
    cx.spawn(async (cx) => { this.me = await personalSettings(); this.readThreads(cx); cx.notify(); });
    const readBotSlack = (cx) => cx.spawn(async (cx) => { try { this.botSlack = await grokSlack(); this.learnPosters(cx); cx.notify(); } catch { /* kept as last read */ } });
    readBotSlack(cx);
    cx.timer.every(60000, (cx) => { this.readThreads(cx); this.judgeThreads(cx); if (this.botMode === "slack") readBotSlack(cx); });
  }

  // The thread list is on screen: Claude reads Slack for it only then.
  threadsShown() {
    return this.botMode === "slack" && find(layout(), "views")?.active === "bots-view" && window()?.visible !== false;
  }

  // Reads the bots' Slack channels when their threads show and the last read is THREADS_MS old, or
  // was made before reactions were read (or at once, `now`). Claude reads them, so never while nobody looks.
  readThreads(cx, now = false) {
    const channels = this.me?.botChannels ?? [];
    if (this.threadsLoading || !channels.length) return;
    const shown = this.threadsShown();
    const old = Date.now() - (this.threads?.at ?? 0) >= THREADS_MS || this.threads?.items?.some((x) => !Array.isArray(x.reactions));
    if (!now && !(shown && old)) return;
    this.threadsLoading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try { this.threads = { at: Date.now(), items: await channelThreads(channels), error: null }; }
      catch (e) { this.threads = { at: this.threads?.at ?? 0, items: this.threads?.items ?? [], error: String(e?.message ?? e) }; }
      save("botThreads", this.threads);
      this.threadsLoading = false;
      this.learnPosters(cx);
      this.judgeThreads(cx);
      cx.notify();
    });
  }

  // Has Claude judge which listed threads wait for the person's answer (judgeWaiting, as for the map's
  // issues): those that moved in the last JUDGE_THREAD_DAYS, not marked done, with a post since their
  // last verdict. While the list shows; a failed judgement is tried again on the next read.
  judgeThreads(cx) {
    const ws = this.me?.slackWorkspace;
    if (this.threadJudging || !ws || !this.threads || !this.threadsShown()) return;
    const since = Date.now() - JUDGE_THREAD_DAYS * 86400000;
    const keyOf = (x) => `${x.channel}:${x.ts}`;
    const asks = this.threads.items.filter((x) => x.latestAt >= since && !(x.reactions ?? []).some((r) => DONE_LABELS.has(reactionLabel(r)))
      && this.threadWaits[keyOf(x)]?.latestAt !== x.latestAt);
    if (!asks.length) return;
    this.threadJudging = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const got = await judgeWaiting(asks.map((x) => ({ key: keyOf(x), url: `https://${ws}.slack.com/archives/${x.channel}/p${x.ts.replace(".", "")}` })), this.me?.name ?? "");
        // Only the threads still listed are kept.
        const listed = new Set(this.threads.items.map(keyOf));
        const next = Object.fromEntries(Object.entries(this.threadWaits).filter(([k]) => listed.has(k)));
        for (const x of asks) {
          const v = got[keyOf(x).toUpperCase()];
          if (v) next[keyOf(x)] = { latestAt: x.latestAt, waiting: v.waiting, reason: v.reason };
        }
        this.threadWaits = next;
        save("threadWaits", this.threadWaits);
        this.threadJudgeError = null;
      } catch (e) {
        this.threadJudgeError = String(e?.message ?? e);
      }
      this.threadJudging = false;
      cx.notify();
    });
  }

  // Learns which Slack user the bots that replied in the listed channels post as, for those not known
  // yet (nor from a thread they started): Claude reads one reply of each, the latest Grok Bot recorded.
  learnPosters(cx) {
    const channels = new Set((this.me?.botChannels ?? []).map((c) => c.id));
    const listed = new Map((this.threads?.items ?? []).map((x) => [`${x.channel}:${x.ts}`, x]));
    const known = new Set([...Object.values(this.botUsers),
      ...this.botSlack.filter((p) => p.started && listed.get(`${p.channel}:${p.ts}`)?.user).map((p) => p.bot)]);
    const latest = new Map();
    for (const p of this.botSlack) {
      if (p.started || !p.post || !channels.has(p.channel) || known.has(p.bot) || this.posterAsked.has(p.bot)) continue;
      if (!latest.has(p.bot) || Number(p.post) > Number(latest.get(p.bot).post)) latest.set(p.bot, p);
    }
    if (!latest.size || !this.threads) return;
    latest.forEach((_p, bot) => this.posterAsked.add(bot));
    cx.spawn(async (cx) => {
      try {
        const users = await slackPosters([...latest.values()].map((p) => ({ channel: p.channel, thread: p.ts, post: p.post })));
        for (const p of latest.values()) if (users[p.post]) this.botUsers[users[p.post]] = p.bot;
        save("botUsers", this.botUsers);
        cx.notify();
      } catch { /* asked again next start */ }
    });
  }

  // Has Claude word thread `x` (its replies and what to do next), unless it already did since its last reply.
  readNote(x, cx, again = false) {
    const key = `${x.channel}:${x.ts}`;
    if (this.noting.has(key) || (!again && this.notes[key]?.latestAt === x.latestAt && !this.notes[key]?.error)) return;
    this.noting.add(key);
    cx.spawn(async (cx) => {
      let note;
      try { note = { latestAt: x.latestAt, ...(await threadNote(x.channel, x.ts, this.me?.name ?? "")), error: null }; }
      catch (e) { note = { ...(this.notes[key] ?? {}), latestAt: x.latestAt, error: String(e?.message ?? e) }; }
      // Only the threads still listed are kept.
      const listed = new Set([...(this.threads?.items ?? []), ...(this.threadOutside ? [this.threadOutside] : [])].map((y) => `${y.channel}:${y.ts}`));
      this.notes = Object.fromEntries(Object.entries({ ...this.notes, [key]: note }).filter(([k]) => listed.has(k)));
      save("threadNotes", this.notes);
      // The note read the thread just now: the list's label follows what it found.
      if (!note.error && typeof note.waiting === "boolean") {
        this.threadWaits = { ...this.threadWaits, [key]: { latestAt: x.latestAt, waiting: note.waiting, reason: note.waiting ? note.next?.[0] ?? "" : "" } };
        save("threadWaits", this.threadWaits);
      }
      this.noting.delete(key);
      cx.notify();
    });
  }

  // The threads in the bots' Slack channels, the last moved first, narrowed by channel, bot and
  // reaction; a press shows on the right what its replies came to and what to do next.
  threadsView(t, roster, avatar) {
    const channels = this.me?.botChannels ?? [];
    const nameOf = (id) => channels.find((c) => c.id === id)?.name ?? id;
    // Threads kept from before reactions were read have none until read again (readThreads does it at once).
    const all = (this.threads?.items ?? []).map((x) => (Array.isArray(x.reactions) ? x : { ...x, reactions: [] }));
    const ws = this.me?.slackWorkspace;
    const keyOf = (x) => `${x.channel}:${x.ts}`;
    const urlOf = (x) => `https://${ws}.slack.com/archives/${x.channel}/p${x.ts.replace(".", "")}`;
    const botById = new Map(roster.map((b) => [b.id, b]));
    // Which bot started each thread and which replied, from Grok Bot's record of what it posted. A
    // poster seen starting one thread is that bot everywhere, as is one learnt from a bot's reply
    // (learnPosters); one known neither way, the bot whose name (its Latin part) its Slack name starts with.
    const starter = new Map(), repliers = new Map(), userBot = new Map(Object.entries(this.botUsers));
    for (const p of this.botSlack) {
      if (!botById.has(p.bot)) continue;
      const k = `${p.channel}:${p.ts}`;
      if (p.started) starter.set(k, p.bot);
      else repliers.set(k, new Set([...(repliers.get(k) ?? []), p.bot]));
    }
    for (const x of all) if (starter.has(keyOf(x)) && x.user) userBot.set(x.user, starter.get(keyOf(x)));
    const byName = (author) => {
      const word = author.toLowerCase().split(/[-_ .]/)[0];
      return word.length >= 4 ? roster.find((b) => (b.name.split(/[ ·(（]/)[0] ?? "").toLowerCase() === word)?.id ?? null : null;
    };
    const botsOf = new Map(all.map((x) => {
      const first = starter.get(keyOf(x)) ?? userBot.get(x.user) ?? byName(x.author);
      return [keyOf(x), { first, all: [...new Set([first, ...(repliers.get(keyOf(x)) ?? [])].filter(Boolean))] }];
    }));
    const inChan = all.filter((x) => !this.threadChans.length || this.threadChans.includes(x.channel));
    const labelsOf = (x) => [...new Set(x.reactions.map(reactionLabel))];
    // Picks count only while their chip is there: a bot or reaction gone from the threads read again
    // (the channel moved on) would otherwise filter the list down to nothing, with no chip to undo it.
    const botsThere = new Set(inChan.flatMap((x) => botsOf.get(keyOf(x)).all));
    const reactsThere = new Set(["none", ...inChan.flatMap(labelsOf)]);
    const botPicks = this.threadBots.filter((id) => botsThere.has(id)), reactPicks = this.threadReacts.filter((r) => reactsThere.has(r));
    const byBot = (x) => !botPicks.length || botsOf.get(keyOf(x)).all.some((id) => botPicks.includes(id));
    const byReact = (x) => !reactPicks.length || reactPicks.some((r) => (r === "none" ? x.reactions.length === 0 : labelsOf(x).includes(r)));
    const items = inChan.filter((x) => byBot(x) && byReact(x)).sort((a, b) => b.latestAt - a.latestAt);
    const picked = all.find((x) => keyOf(x) === this.threadPick)
      ?? (this.threadOutside && keyOf(this.threadOutside) === this.threadPick ? this.threadOutside : null);
    const short = (b) => b.name.split(" · ")[0];
    // A reaction: the workspace's picture, else Slack's standard character, else its :name:.
    // A reaction's label, on its color (the color of the first reaction with that label).
    const colorOf = (label) => t[Object.values(REACTIONS).find(([l]) => l === label)?.[1]] ?? t.dim;
    const reactTag = (label) => h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(R.sm).bg(colorOf(label) + "26").text_size(11).text_color(t.foreground)
      .child(div().size(6).flex_none().rounded(R.full).bg(colorOf(label))).child(label);
    const chip = (id, on, label, n, onClick, lead = null) => h_flex().id(id).h(26).px(10).gap(6).flex_none().items_center().rounded(R.full).cursor_pointer().text_size(12)
      .bg(on ? t.selected : t.canvas).border(1).border_color(on ? t.selected : t.border)
      .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .when(Boolean(lead), (e) => e.child(lead)).child(label).child(div().text_size(11).text_color(t.dim).child(String(n)));
    // A press adds a chip to its row's picks or takes it out; すべて clears the row.
    const toggle = (key, id) => {
      const now = key === "threadBots" ? botPicks : key === "threadReacts" ? reactPicks : this[key];
      this[key] = id == null ? [] : now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
      save(key, this[key]);
    };
    // The bots and reactions there are, counted in the channel picked.
    const botCount = new Map(), reactCount = new Map();
    for (const x of inChan) {
      for (const id of botsOf.get(keyOf(x)).all) botCount.set(id, (botCount.get(id) ?? 0) + 1);
      for (const r of labelsOf(x)) reactCount.set(r, (reactCount.get(r) ?? 0) + 1);
    }
    const label = (text) => div().w(72).flex_none().text_size(11).text_color(t.dim).child(text);
    // A thread waits for the person while its verdict is about its latest post and says so.
    const waits = (x) => { const v = this.threadWaits[keyOf(x)]; return v?.waiting && v.latestAt === x.latestAt ? v : null; };
    const row = (x, i) => {
      const bots = botsOf.get(keyOf(x));
      const first = botById.get(bots.first);
      const on = keyOf(x) === this.threadPick;
      return h_flex().id(`thr-${i}`).flex_none().px(12).py(8).gap(10).items_center().rounded(R.md).cursor_pointer()
        .bg(on ? t.selected : t.canvas).hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => { this.threadPick = keyOf(x); this.readNote(x, cx); cx.notify(); })
        .child(first ? avatar(first, 20) : div().size(20).flex_none().rounded(R.full).bg(t.raised))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(8).items_center().text_size(11).text_color(t.dim)
            .child(div().flex_none().font_medium().text_color(t.muted).child(first ? short(first) : x.author))
            .child(div().flex_none().child(`#${nameOf(x.channel)}`))
            .children(bots.all.filter((id) => id !== bots.first).slice(0, 4).map((id) => avatar(botById.get(id), 14)))
            .child(div().flex_1())
            .when(Boolean(waits(x)), (e) => e.child(div().id(`thr-wait-${i}`).flex_none().h(18).px(6).flex().items_center().rounded(R.sm)
              .bg(t.blocked + "26").text_size(11).font_medium().text_color(t.blocked)
              .tooltip(`あなたの判断・返事を待っています（Claude の判定）${waits(x).reason ? `\n${waits(x).reason}` : ""}`).child("判断待ち")))
            .children(labelsOf(x).map(reactTag))
            .child(div().flex_none().text_color(x.replies ? t.muted : t.dim).child(x.replies ? `返信 ${x.replies}` : "返信なし"))
            .child(div().flex_none().child(`${ago(x.latestAt)}に動いた`)))
          .child(div().truncate().text_size(12).text_color(t.foreground).child(x.text || "（本文なし）")));
    };
    const note = this.threadsLoading ? "Claude が Slack を読んでいます…（1 分ほど）"
      : this.threads?.error ? `読めませんでした: ${this.threads.error}`
      : this.threads?.at ? `${clock(this.threads.at)} 時点。表示中は ${THREADS_MS / 60000} 分おきに読み直します${this.threadJudging ? "・判断待ちを判定中…" : this.threadJudgeError ? `・判断待ちを判定できませんでした: ${this.threadJudgeError}` : ""}` : "";
    const filters = v_flex().flex_none().px(16).py(10).gap(8).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(label("チャンネル"))
        .child(chip("thr-chan-all", !this.threadChans.length, "すべて", all.length, () => toggle("threadChans", null)))
        .children(channels.map((c) => chip(`thr-chan-${c.id}`, this.threadChans.includes(c.id), `#${c.name}`, all.filter((x) => x.channel === c.id).length, () => toggle("threadChans", c.id))))
        .child(div().flex_1())
        .child(div().flex_none().text_size(11).text_color(this.threads?.error && !this.threadsLoading ? t.blocked : t.dim).child(note))
        .child(h_flex().id("thr-refresh").h(26).px(10).flex_none().items_center().rounded(R.sm).border(1).border_color(t.input).text_size(12)
          .when(!this.threadsLoading, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.readThreads(cx, true)))
          .text_color(this.threadsLoading ? t.dim : t.foreground).child("更新")))
      .child(h_flex().gap(8).items_start()
        .child(div().mt(5).child(label("Bot")))
        .child(h_flex().flex_1().min_w(0).gap(6).flex_wrap()
          .child(chip("thr-bot-all", !botPicks.length, "すべて", inChan.length, () => toggle("threadBots", null)))
          .children(roster.filter((b) => botCount.has(b.id)).sort((a, b) => botCount.get(b.id) - botCount.get(a.id))
            .map((b) => chip(`thr-bot-${b.id}`, this.threadBots.includes(b.id), short(b), botCount.get(b.id), () => toggle("threadBots", b.id), avatar(b, 16))))))
      .child(h_flex().gap(8).items_center()
        .child(label("リアクション"))
        .child(h_flex().flex_1().min_w(0).gap(6).flex_wrap()
          .child(chip("thr-react-all", !reactPicks.length, "すべて", inChan.length, () => toggle("threadReacts", null)))
          .children([...reactCount].sort((a, b) => b[1] - a[1]).map(([r, n], k) => chip(`thr-react-${k}`, this.threadReacts.includes(r), r, n, () => toggle("threadReacts", r), div().size(8).flex_none().rounded(R.full).bg(colorOf(r)))))
          .child(chip("thr-react-none", this.threadReacts.includes("none"), "なし", inChan.filter((x) => x.reactions.length === 0).length, () => toggle("threadReacts", "none")))));
    const list = v_flex().id("thr-scroll").flex_1().min_w(0).min_h(0).p(8).gap(2).overflow_y_scrollbar()
      .children(items.map(row))
      .when(!channels.length, (e) => e.child(div().p(8).text_size(12).text_color(t.dim).child("me.json の botChannels に Slack のチャンネルを書くと、ここにスレッドが出ます。")))
      .when(channels.length > 0 && !this.threads && this.threadsLoading, (e) => e.child(div().p(8).text_size(12).text_color(t.dim).child("読み込み中…")))
      .when(Boolean(this.threads) && items.length === 0 && !this.threadsLoading, (e) => e.child(div().p(8).text_size(12).text_color(t.dim).child("この条件のスレッドはありません。")));
    return v_flex().flex_1().min_h(0)
      .child(filters)
      .child(h_flex().flex_1().min_h(0).items_start()
        .child(list.h_full())
        .when(Boolean(picked), (el) => el.child(this.threadNoteView(t, picked, botsOf.get(keyOf(picked)) ?? { first: null, all: [] }, botById, avatar, nameOf, ws ? urlOf(picked) : null))));
  }

  // The thread pressed in the list: its post, what its replies came to and what to do next, by Claude.
  threadNoteView(t, x, bots, botById, avatar, nameOf, url) {
    const key = `${x.channel}:${x.ts}`;
    const n = this.notes[key];
    const busy = this.noting.has(key);
    const fresh = n && n.latestAt === x.latestAt && !n.error;
    const first = botById.get(bots.first);
    const section = (text) => div().text_size(11).font_medium().text_color(t.muted).child(text);
    const button = (id, text, tip, onClick) => h_flex().id(id).h(26).px(10).gap(6).flex_none().items_center().rounded(R.sm).border(1).border_color(t.input)
      .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(tip).on_click(onClick).child(text);
    return v_flex().id("thr-note").w(520).flex_none().h_full().min_h(0).border_l(1).border_color(t.border).px(20).py(16).gap(16).overflow_y_scrollbar()
      .child(h_flex().gap(10).items_center()
        .child(first ? avatar(first, 24) : div().size(24).flex_none().rounded(R.full).bg(t.raised))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(13).font_bold().text_color(t.foreground).child(first ? first.name : x.author))
          .child(div().text_size(11).text_color(t.dim).child(x.replies == null ? `#${nameOf(x.channel)} ・ 一覧の外のスレッド（各チャンネルの最新 25 件より前）` : `#${nameOf(x.channel)} ・ 返信 ${x.replies} ・ ${ago(x.latestAt)}に動いた`)))
        .when(Boolean(url), (e) => e.child(button("thr-open", h_flex().gap(4).items_center().child("Slack で開く").child(ico("external-link", 12, t.muted)), "このスレッドを Slack で開く", () => exec("open", [url]))))
        .child(div().id("thr-close").size(26).flex_none().flex().items_center().justify_center().rounded(R.sm).cursor_pointer().hover((s) => s.bg(t.hover))
          .tooltip("閉じる").on_click((_e, cx) => { this.threadPick = null; cx.notify(); }).child(ico("x", 14, t.muted))))
      .child(div().text_size(12).text_color(t.muted).child(x.text || "（本文なし）"))
      .when(bots.all.length > 1, (e) => e.child(h_flex().gap(6).items_center().flex_wrap().text_size(11).text_color(t.dim)
        .child("関わった Bot").children(bots.all.map((id) => h_flex().gap(4).items_center().child(avatar(botById.get(id), 14)).child(botById.get(id).name.split(" · ")[0])))))
      .when(Boolean(n?.waiting) && fresh, (e) => e.child(h_flex().gap(6).items_center().px(10).py(6).rounded(R.md).bg(t.blocked + "1f").text_size(12).text_color(t.foreground)
        .child(ico("triangle-alert", 12, t.blocked)).child("あなたの返事・判断を待っています")))
      .child(v_flex().gap(6)
        .child(section("返信のまとめ"))
        .child(div().text_size(13).text_color(n?.summary ? t.foreground : t.dim)
          .child(n?.summary ?? (busy ? "Claude がスレッドを読んでいます…（20 秒ほど）" : "まだまとめていません。"))))
      .child(v_flex().gap(6)
        .child(section("次にやること"))
        .when(Boolean(n?.summary) && !n.next?.length, (e) => e.child(div().text_size(12).text_color(t.dim).child("あなたがやることはありません。")))
        .children((n?.next ?? []).map((s) => h_flex().gap(8).items_start().text_size(13).text_color(t.foreground)
          .child(div().mt(7).size(5).flex_none().rounded(R.full).bg(t.accent)).child(div().flex_1().min_w(0).child(s)))))
      .child(h_flex().gap(8).items_center().text_size(11).text_color(n?.error ? t.blocked : t.dim)
        .child(div().flex_1().min_w(0).child(busy && n?.summary ? "最新の返信まで読み直しています…"
          : n?.error ? `まとめられませんでした: ${n.error}`
          : n?.summary && !fresh ? "このあとに返信があります。「読み直す」で最新にします。"
          : n?.summary ? "Claude（Haiku）がスレッドを読んでまとめたものです。" : ""))
        .when(!busy, (e) => e.child(button("thr-reread", "読み直す", "Claude にもう一度スレッドを読ませる", (_e, cx) => this.readNote(x, cx, true)))));
  }

  // Grok Bot's roster is read by the bar, which is always shown, so the bar's tab turns red for a
  // waiting approval even when the bots view has never been opened. The view reads it from shared
  // state: `issue-map.roster` is `{ roster, error }`, `issue-map.bots` the counts the tab shows.
  watchBots(cx) {
    let last = null;
    const read = (cx) => cx.spawn(async () => {
      let next;
      try { next = { roster: await grokBots(), error: null }; }
      // A failed read keeps the roster last read, with why it couldn't be read again.
      catch (e) { next = { roster: shared("issue-map.roster")?.roster ?? null, error: String(e?.message ?? e) }; }
      const text = JSON.stringify(next);
      if (text === last) return;
      last = text;
      setShared("issue-map.roster", next);
      // The tab says how many wait: approvals first, else unread.
      const bots = next.roster?.bots ?? [];
      setShared("issue-map.bots", { pending: bots.reduce((n, b) => n + b.pending.length, 0), unread: bots.filter((b) => b.unread > 0).length });
    });
    if (checking()) return;
    cx.timer.every(SESSION_MS, read);
    read(cx);
  }

  // Reads bot `b`'s conversation; a new bot, or new entries while the end was in view, scroll to the end.
  readTalk(b, cx) {
    if (this.talkLoading) return;
    this.talkLoading = true;
    cx.spawn(async (cx) => {
      const same = this.talk?.id === b.id;
      let items = same ? this.talk.items : [], error = null;
      try { items = await grokTalk(b.id); } catch (e) { error = String(e?.message ?? e); }
      const s = this.talkScroll;
      const atEnd = s.offset().y + s.viewport_size().height >= s.content_size().height - 1;
      if (!same || (atEnd && items.length && items.at(-1)?.at !== this.talk.items.at(-1)?.at)) this.talkToEnd = true;
      this.talk = { id: b.id, talkAt: b.talkAt, items, error };
      this.talkLoading = false;
      cx.notify();
      // Markdown settles its height after the first layout: go to the end once more after it.
      if (this.talkToEnd) cx.timer.after(200, (cx) => { this.talkToEnd = true; cx.notify(); });
    });
  }

  // Bot `b`'s conversation, as a chat: the person's messages on the right, the rest on the left,
  // a line for each day, Grok Bot's own notes small in the middle.
  talkView(t, b, avatar) {
    const talk = this.talk?.id === b.id ? this.talk : null;
    const STATUS = { pending: "承認待ち", approved: "承認済み", expired: "期限切れ", denied: "却下", rejected: "却下", cancelled: "取り消し", canceled: "取り消し" };
    const day = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}（${"日月火水木金土"[d.getDay()]}）`; };
    const md = (x, i) => TextView.markdown(`talk-${b.id}-${i}`, x.text).selectable(true).on_link_click((url) => openLink(url));
    const label = (x) => x.who === "user" ? (x.name ? `${x.name} から` : "あなた")
      : x.who === "slack" ? `${b.name} ・ Slack に投稿`
      : x.who === "draft" ? `${b.name} ・ Slack の下書き${x.target ? `（${x.target}）` : ""}`
      : x.who === "file" ? `${b.name} ・ ファイル`
      : x.who === "choice" ? `${b.name} ・ 質問`
      : x.name ? `${b.name} → ${x.name}` : b.name;
    const head = (x, right) => h_flex().gap(6).items_center().when(right, (e) => e.justify_end()).text_size(11).text_color(t.dim)
      .when(!right, (e) => e.child(x.who === "user" ? div().size(16).flex_none() : avatar(b, 16)))
      .child(div().text_color(t.muted).font_medium().child(label(x))).child(clock(x.at));
    const entry = (x, i) => {
      if (x.who === "note") return div().flex_none().px(24).text_size(11).text_color(t.dim).text_center().child(x.text);
      if (x.who === "approval") {
        const waiting = x.status === "pending";
        return h_flex().flex_none().gap(8).items_start().px(10).py(6).rounded(R.md).border(1).border_color(waiting ? t.blocked : t.border).text_size(12)
          .child(div().mt(2).flex_none().child(ico("triangle-alert", 12, waiting ? t.blocked : t.dim)))
          .child(div().flex_1().min_w(0).text_color(t.foreground).child(`承認依頼: ${x.text}`))
          .child(div().flex_none().text_size(11).text_color(waiting ? t.blocked : t.dim).child(`${STATUS[x.status] ?? x.status} ・ ${clock(x.at)}`));
      }
      const mine = x.who === "user" && !x.name;
      const bubble = div().min_w(0).max_w_full().px(12).py(8).rounded(R.lg).text_size(13).text_color(t.foreground)
        .bg(mine ? t.selected : t.surface).border(1).border_color(mine ? t.selected : t.border)
        .when(x.who === "slack" || x.who === "draft", (e) => e.border_color(t.input))
        .child(md(x, i));
      return v_flex().flex_none().gap(4).when(mine, (e) => e.pl(64).items_end()).when(!mine, (e) => e.pr(64).items_start())
        .child(head(x, mine)).child(bubble);
    };
    const rows = [];
    if (talk?.items.length) rows.push(div().flex_none().text_size(11).text_color(t.dim).text_center()
      .child(`${SESSION_NAME} アプリが手元に残している直近 ${talk.items.length} 件です。それより前はアプリで見られます。`));
    let last = null;
    (talk?.items ?? []).forEach((x, i) => {
      const d = day(x.at);
      if (d !== last) {
        last = d;
        rows.push(h_flex().flex_none().gap(8).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_1().h(1).bg(t.border)).child(d).child(div().flex_1().h(1).bg(t.border)));
      }
      rows.push(entry(x, i));
    });
    if (this.talkToEnd && talk && rows.length) { this.talkToEnd = false; this.talkScroll.scroll_to_item(rows.length - 1); }
    return v_flex().id(`bot-talk`).flex_1().min_h(0).px(24).py(16).gap(12).overflow_y_scrollbar().track_scroll(this.talkScroll)
      .children(rows)
      .when(!talk, (e) => e.child(div().text_size(12).text_color(t.dim).child("読み込み中…")))
      .when(Boolean(talk?.error), (e) => e.child(div().text_size(12).text_color(t.blocked).child(talk.error)))
      .when(Boolean(talk) && !talk.error && talk.items.length === 0, (e) => e.child(div().text_size(12).text_color(t.dim)
        .child(`この Bot の会話の控えがありません（${SESSION_NAME} アプリでこの Bot を一度開くと作られます）。`)));
  }

  botsView(t, cx) {
    // A thread the map asked to open (its 判断待ち): the thread list, that thread picked. Only a fresh
    // ask counts, so a reload doesn't open it again. A thread older than the list shows on its own.
    const ask = shared("issue-map.openThread");
    if (ask && ask.at > (this.openedAt ?? 0) && Date.now() - ask.at < 60000) {
      this.openedAt = ask.at;
      this.botMode = "slack";
      save("botMode", "slack");
      this.threadPick = `${ask.channel}:${ask.ts}`;
      const x = (this.threads?.items ?? []).find((y) => y.channel === ask.channel && y.ts === ask.ts);
      this.threadOutside = x ? null : { channel: ask.channel, ts: ask.ts, author: "", user: null, text: ask.title, replies: null, latestAt: 0, reactions: [] };
      this.readNote(x ?? this.threadOutside, cx);
      this.readThreads(cx);
    }
    const { roster = null, error: rosterError = null } = shared("issue-map.roster") ?? {};
    const { words = {}, error: wordsError = null } = shared("issue-map.botWords") ?? {};
    const all = roster?.bots ?? [];
    const q = this.botsQuery.value().trim().toLowerCase();
    const waits = (b) => b.pending.length > 0 || b.awaiting;
    // Bots waiting for an approval first, then those with something unread, then by when they last moved.
    const bots = all.filter((b) => !q || b.name.toLowerCase().includes(q))
      .sort((a, b) => Number(waits(b)) - Number(waits(a)) || Number(b.unread > 0) - Number(a.unread > 0) || b.at - a.at);
    const pending = all.reduce((n, b) => n + b.pending.length, 0);
    const unread = all.filter((b) => b.unread > 0).length;
    const tag = (label, color) => h_flex().flex_none().px(6).h(20).gap(6).items_center().rounded(R.sm).bg(color + "26").text_size(11).text_color(t.foreground)
      .child(div().size(8).flex_none().rounded(R.full).bg(color)).child(label);
    // Approvals and answers are given in the Grok Bot app: the header's button opens it where it was
    // left, the shown bot's button opens it on that bot (its link `grokbot://app/v1/agent?id=<id>`).
    const open = (args) => () => exec("open", args).then((r) => {
      if (r.code !== 0) notify({ title: `${SESSION_NAME} を開けませんでした`, body: (r.stderr.trim().split("\n")[0] || `exit ${r.code}`).slice(0, 200), level: "warning" });
    }, (e) => notify({ title: `${SESSION_NAME} を開けませんでした`, body: String(e?.message ?? e).slice(0, 200), level: "warning" }));
    const openApp = open(["-b", GROK_BOT_APP]);
    const openBot = (b) => (b.id ? open([`grokbot://app/v1/agent?id=${encodeURIComponent(b.id)}`]) : openApp);
    // A bot's icon: its photo from Grok Bot, else its first letter on its project's color on the map
    // (a bot without a photo stands for a project: its name starts with the project's), else on the
    // color Grok Bot named for it.
    const hues = shared("issue-map.projectHues") ?? {};
    const hueOf = (b) => {
      const head = b.name.split(" · ")[0].trim();
      return hues[Object.keys(hues).find((name) => head === name || head.startsWith(name) || name.startsWith(head)) ?? ""] ?? AVATAR_COLORS[b.color] ?? null;
    };
    const avatar = (b, size = 24) => (b.photo
      ? image(b.photo).size(size).flex_none().rounded(R.full)
      : div().size(size).flex_none().rounded(R.full).flex().items_center().justify_center().bg(hueOf(b) ?? t.raised)
        .text_size(Math.round(size * 0.46)).font_bold().text_color(hueOf(b) ? "#ffffff" : t.foreground).child(/[\p{L}\p{N}]/u.exec(b.name)?.[0]?.toUpperCase() ?? "?"));
    // The list on the left: a bot a row, the one shown on the right selected.
    const shown = bots.find((b) => b.id === this.botPick) ?? bots[0] ?? null;
    const dot = (color, label) => h_flex().flex_none().gap(4).items_center().text_size(11).text_color(t.muted)
      .child(div().size(6).flex_none().rounded(R.full).bg(color)).child(label);
    const row = (b, i) => v_flex().id(`bot-${i}`).flex_none().px(10).py(8).gap(4).rounded(R.md)
        .bg(b === shown ? t.selected : t.canvas).cursor_pointer().hover((s) => s.bg(b === shown ? t.selected : t.hover))
        .on_click((_e, cx) => { this.botPick = b.id; save("botPick", b.id); cx.notify(); })
        .child(h_flex().gap(8).items_center()
          .child(avatar(b))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(b.name)))
        .child(h_flex().pl(32).gap(8).items_center()
          .when(b.pending.length > 0, (e) => e.child(dot(t.blocked, `承認待ち ${b.pending.length}`)))
          .when(b.awaiting && b.pending.length === 0, (e) => e.child(dot(t.blocked, "返事待ち")))
          .when(b.unread > 0, (e) => e.child(dot(t.accent, `未読 ${b.unread}`)))
          .child(div().flex_1())
          .child(div().flex_none().text_size(11).text_color(t.dim).child(b.at ? `${ago(b.at)}に動いた` : "")));
    // The right: the shown bot, then its conversation (会話) or its approvals waiting and what it
    // did in the last BOT_HOURS hours (まとめ).
    const section = (label) => div().text_size(11).font_medium().text_color(t.muted).child(label);
    if (shown && (this.talk?.id !== shown.id || this.talk.talkAt !== shown.talkAt)) this.readTalk(shown, cx);
    const tab = (id, label) => div().id(`bot-tab-${id}`).h(30).px(4).flex().items_center().border_b(2).cursor_pointer()
      .border_color(this.botTab === id ? t.accent : "#00000000").text_size(12)
      .text_color(this.botTab === id ? t.foreground : t.muted).when(this.botTab === id, (e) => e.font_medium())
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.botTab = id; save("botTab", id); if (id === "talk") this.talkToEnd = true; cx.notify(); })
      .child(label);
    const detail = (b) => {
      const w = words[b.id];
      const head = v_flex().flex_none().px(24).pt(20).gap(12).border_b(1).border_color(t.border)
        .child(h_flex().gap(12).items_center()
          .child(avatar(b))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().truncate().text_size(14).font_bold().text_color(t.foreground).child(b.name))
            .child(div().text_size(11).text_color(t.dim).child(b.at ? `${ago(b.at)}に動いた` : "")))
          .when(b.pending.length > 0, (e) => e.child(tag(`承認待ち ${b.pending.length}`, t.blocked)))
          .when(b.awaiting && b.pending.length === 0, (e) => e.child(tag("返事待ち", t.blocked)))
          .when(b.unread > 0, (e) => e.child(tag(`未読 ${b.unread}`, t.accent)))
          .child(h_flex().id("bot-open").h(28).px(10).gap(6).flex_none().items_center().rounded(R.sm).border(1).border_color(t.input)
            .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(openBot(b))
            .tooltip(`${SESSION_NAME} アプリでこの Bot を開く（承認と返事はアプリで）`)
            .child("アプリで開く").child(ico("external-link", 12, t.muted))))
        .child(h_flex().gap(16).child(tab("talk", "会話")).child(tab("words", "まとめ")));
      if (this.botTab === "talk") return v_flex().flex_1().h_full().min_w(0).min_h(0).child(head).child(this.talkView(t, b, avatar));
      return v_flex().flex_1().h_full().min_w(0).min_h(0).child(head).child(v_flex().id("bot-detail").flex_1().min_h(0).px(24).py(20).gap(20).overflow_y_scrollbar()
        .when(b.pending.length > 0, (e) => e.child(v_flex().gap(6)
          .child(section("承認待ち"))
          .children(b.pending.map((x, k) => h_flex().id(`bot-p${k}`).gap(8).items_start().text_size(12)
            .child(div().mt(2).flex_none().child(ico("triangle-alert", 12, t.blocked)))
            .child(div().flex_1().min_w(0).text_color(t.foreground).child(x.summary || "（要約なし）"))
            .when(x.status !== "pending", (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(x.status)))))))
        .child(v_flex().gap(8)
          .child(section(`直近 ${BOT_HOURS} 時間のまとめ${w?.at ? `（${clock(w.at)} 作成）` : ""}`))
          .child(div().text_size(13).text_color(w ? t.foreground : t.dim).child(w?.summary ?? `直近 ${BOT_HOURS} 時間の動きはありません（または、まとめを作成中です）。`))
          .when(Boolean(w?.points?.length), (e) => e.child(v_flex().gap(4)
            .children(w.points.map((x) => h_flex().gap(8).items_start().text_size(12).text_color(t.muted)
              .child(div().mt(7).size(5).flex_none().rounded(R.full).bg(t.dim)).child(div().flex_1().min_w(0).child(x)))))))
        .when(!b.talkAt, (e) => e.child(div().text_size(11).text_color(t.dim).child("この Bot の会話の控えがないため、承認待ちは分かりません。"))));
    };
    return v_flex().id("bots").size_full().min_h(0).bg(t.canvas)
      // Dragging the line beside the list: positions are window px, widths px at zoom 1.
      .on_window_mouse_move((e, cx) => {
        if (!this.botResize) return;
        if (e.pressed_button !== "left") { this.botResize = null; save("botListW", this.botListW); cx.notify(); return; }
        const zoom = settings()?.zoom ?? 1;
        const w = Math.round(Math.max(BOT_LIST.min, Math.min(BOT_LIST.max, this.botResize.width + (e.position.x - this.botResize.x) / zoom)));
        if (w !== this.botListW) { this.botListW = w; cx.notify(); }
      })
      .on_window_mouse_up("left", (_e, cx) => { if (this.botResize) { this.botResize = null; save("botListW", this.botListW); cx.notify(); } })
      .child(h_flex().h(48).flex_none().px(16).gap(12).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().text_size(14).font_bold().text_color(t.foreground).child(`${SESSION_NAME} の Bot`))
        .child(h_flex().flex_none().p(2).gap(2).rounded(R.md).bg(t.surface).border(1).border_color(t.border)
          .children([["bots", "Bot"], ["slack", "Slack スレッド"]].map(([id, label]) => div().id(`bots-mode-${id}`).h(24).px(10).flex().items_center().rounded(R.sm)
            .text_size(12).cursor_pointer().bg(this.botMode === id ? t.selected : t.surface).text_color(this.botMode === id ? t.foreground : t.muted)
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.botMode = id; save("botMode", id); this.readThreads(cx); cx.notify(); })
            .child(label))))
        .when(pending > 0, (e) => e.child(tag(`承認待ち ${pending}`, t.blocked)))
        .when(unread > 0, (e) => e.child(tag(`未読あり ${unread}`, t.accent)))
        .child(div().flex_1())
        .when(this.botMode === "bots", (e) => e.child(h_flex().id("bots-search").w(220).h(28).px(8).flex_none().items_center().rounded(R.sm).border(1).border_color(t.input).bg(t.background)
          .on_mouse_down("left", stop).child(Input.new(this.botsQuery).flex_1().h_full().text_size(12).text_color(t.foreground))))
        .child(h_flex().id("bots-open").h(28).px(10).gap(6).flex_none().items_center().rounded(R.sm).bg(t.solid).text_size(12).font_medium().text_color(t.solid_foreground)
          .cursor_pointer().hover((s) => s.opacity(0.9)).on_mouse_down("left", stop).on_click(openApp).tooltip(`${SESSION_NAME} アプリを開く（承認と返事はアプリで）`)
          .child(image(GROK_BOT_ICON).size(16).flex_none().rounded(4)).child(`${SESSION_NAME} を開く`).child(ico("external-link", 12, t.solid_foreground))))
      .when(Boolean(rosterError), (el) => el.child(div().mx(16).mt(12).px(12).py(8).flex_none().rounded(R.md).bg(t.blocked + "1f").text_size(12).text_color(t.foreground).child(rosterError)))
      .when(this.botMode === "slack", (el) => el.child(this.threadsView(t, all, avatar)))
      .when(this.botMode === "bots", (el) => el.child(h_flex().flex_1().min_h(0)
        .child(v_flex().id("bots-scroll").w(this.botListW).flex_none().min_h(0).p(8).gap(2).overflow_y_scrollbar()
          .children(bots.map(row))
          .when(!roster && !rosterError, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("読み込み中…")))
          .when(Boolean(roster) && bots.length === 0, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(q ? "この名前の Bot はいません。" : "Bot がいません。"))))
        // The line between: drag it for the list's width, double-click for the usual one.
        .child(div().id("bots-grip").w(5).flex_none().self_stretch().flex().justify_center().cursor_col_resize()
          .tooltip("ドラッグで幅を変える（ダブルクリックで元の幅）")
          .on_mouse_down("left", (e, cx) => {
            cx.stop_propagation();
            if (e.click_count >= 2) { this.botListW = BOT_LIST.start; save("botListW", this.botListW); this.botResize = null; }
            else this.botResize = { x: e.position.x, width: this.botListW };
            cx.notify();
          })
          .child(div().w(this.botResize ? 2 : 1).h_full().bg(this.botResize ? t.accent : t.border)))
        .when(Boolean(shown), (el) => el.child(detail(shown)))))
      .child(div().h(32).flex_none().px(16).flex().items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(roster ? `${SESSION_NAME} アプリの ${clock(roster.at)} 時点の控えです。承認と返事は ${SESSION_NAME} アプリで行います。` : `${SESSION_NAME} アプリの控えが見つかりません（${SESSION_NAME} を一度開くと作られます）。`))
        .child(div().id("bots-words-note").flex_none().text_color(wordsError ? t.blocked : t.dim)
          .tooltip(`各 Bot の直近 ${BOT_HOURS} 時間を、${SESSION_NAME} アプリの会話の控えと、その Bot が動かしたこの Mac のセッションから Claude（Haiku）がまとめます。Bot に動きがあれば、最短 ${BOT_WORDS_GAP / 60000} 分おきに作り直します${wordsError ? `\n前回は作成に失敗しました: ${wordsError}` : ""}`)
          .child(wordsError ? "まとめを作れませんでした" : `まとめは直近 ${BOT_HOURS} 時間`)));
  }

  // ---- usage limits ---------------------------------------------------------

  initUsage(cx) {
    this.usage = load("usage", []);
    this.usageAt = load("usageAt", null);
    this.usageError = null;
    this.usageBusy = false;
    this.days = load("days", 7);
    this.history = [];
    this.charts = [];
    // Left by an earlier version of this strip.
    localStorage.removeItem("cost");
    localStorage.removeItem("costAt");
    this.historyError = null;
    this.size = null;
    cx.timer.every(USAGE_MS, (cx) => this.readUsage(cx));
    this.readUsage(cx);
    this.readHistory(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "trend") run("layout.resize", { id: "usage", px: this.trendOpen() ? USAGE_STRIP : USAGE_STRIP + TREND_H });
        else if (c === "usage-refresh") this.readUsage(cx);
      }
    });
  }

  trendOpen() {
    return (find(layout(), "usage")?.size?.px ?? USAGE_STRIP) > USAGE_STRIP;
  }

  // CodexBar's own record of past usage, then the pictures drawn from it.
  readHistory(cx) {
    cx.spawn(async (cx) => {
      try {
        this.history = await usageHistory(this.days);
        this.historyError = null;
      } catch (e) {
        this.historyError = String(e?.message ?? e);
      }
      await this.drawCharts();
      cx.notify();
    });
  }

  async drawCharts() {
    if (!this.size || this.history.length === 0) { this.charts = []; return; }
    const t = theme(), dark = settings()?.dark ?? true;
    const n = this.history.length, gap = 16;
    const width = (this.size.width - 24 - gap * (n - 1)) / n;
    const height = TREND_H - 30 - 16 - 10;
    const stamp = Date.now();
    try {
      this.charts = await Promise.all(this.history.map((p) => buildChart(p, this.days, width, height, t, dark, stamp).then((c) => ({ ...c, title: PROVIDER_NAME[p.provider] ?? p.provider }))));
    } catch (e) {
      this.historyError = String(e?.message ?? e);
    }
  }

  trend(t) {
    const dark = settings()?.dark ?? true;
    const pill = (r) => div().id(`range-${r.days}`).h(20).px(8).flex_none().flex().items_center().rounded(4).text_size(11)
      .bg(this.days === r.days ? t.selected : t.chrome).text_color(this.days === r.days ? t.foreground : t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.days = r.days; save("days", r.days); this.readHistory(cx); cx.notify(); }).child(r.label);
    return v_flex().w_full().h(TREND_H).flex_none().px(12).pt(6).gap(4).border_t(1).border_color(t.border)
      .child(h_flex().h(24).flex_none().gap(6).items_center().text_size(11)
        .child(div().flex_none().pr(4).font_medium().text_color(t.dim).child("使用率の推移（上限に対する %）"))
        .children(RANGES.map(pill))
        .child(div().flex_1()))
      .child(h_flex().flex_1().min_h(0).gap(16)
        .children(this.charts.map((c) => chart(c, c.title, t, dark)))
        .when(this.charts.length === 0, (el) => el.child(div().text_size(12).text_color(this.historyError ? t.blocked : t.dim)
          .child(this.historyError ?? "CodexBar の記録がまだありません。"))));
  }

  readUsage(cx) {
    if (this.usageBusy) return;
    this.usageBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.usage = await usage();
        this.usageAt = Date.now();
        this.usageError = null;
        save("usage", this.usage);
        save("usageAt", this.usageAt);
        // A check loads the mod for real: it must not write a sample.
        if (!checking()) await recordUsage(this.usage);
      } catch (e) {
        this.usageError = String(e?.message ?? e);
      }
      this.usageBusy = false;
      cx.notify();
      // The trend follows: it includes the sample just written.
      this.readHistory(cx);
    });
  }

  // One meter per rate window: how much of the limit is used. The number carries the value;
  // the fill is one color, and turns to the warning color (with a mark) only when nearly used up.
  usageStrip(t) {
    const when = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${clock(d.getTime())}`; };
    const meter = (p, w, i) => {
      const used = Math.max(0, Math.min(100, w.used ?? 0));
      const high = used >= USAGE_HIGH;
      return h_flex().id(`use-${p.provider}-${i}`).h(22).px(6).gap(6).flex_none().items_center().rounded(4).hover((s) => s.bg(t.hover))
        .tooltip([`${PROVIDER_NAME[p.provider] ?? p.provider} ・ ${w.label}: ${used.toFixed(used % 1 ? 1 : 0)}% 使用`, w.resetsAt ? `リセット: ${when(w.resetsAt)}` : null, w.note].filter(Boolean).join("\n"))
        .child(div().flex_none().text_color(t.muted).child(w.label))
        .child(div().w(56).h(5).flex_none().rounded(4).bg(t.input)
          .child(div().h_full().w(Math.max(used > 0 ? 3 : 0, Math.round(56 * used / 100))).rounded(4).bg(high ? t.blocked : t.accent)))
        .when(high, (el) => el.child(ico("triangle-alert", 12, t.blocked)))
        .child(div().flex_none().text_color(t.foreground).child(`${Math.round(used)}%`));
    };
    const group = (p) => h_flex().flex_none().items_center().gap(2)
      .child(div().flex_none().pr(4).font_bold().text_color(t.foreground).child(PROVIDER_NAME[p.provider] ?? p.provider))
      .children(p.windows.map((w, i) => meter(p, w, i)))
      .when(Boolean(p.error) && p.windows.length === 0, (el) => el.child(div().id(`use-err-${p.provider}`).text_color(t.dim).tooltip(p.error ?? "").child("取得できません")));
    const status = this.usageBusy ? "更新中…" : this.usageAt ? `${clock(this.usageAt)} 時点` : "";
    const open = this.trendOpen();
    const strip = h_flex().w_full().h(USAGE_STRIP).flex_none().min_w(0).px(12).gap(8).items_center().border_t(1).border_color(t.border).text_size(11)
      .child(div().flex_none().text_size(11).font_medium().text_color(t.dim).child("使用量"))
      .child(h_flex().id("usage-scroll").flex_1().min_w(0).h_full().gap(16).items_center().overflow_x_scrollbar()
        .children(this.usage.map(group))
        .when(this.usage.length === 0 && !this.usageError, (el) => el.child(div().text_color(t.dim).child(this.usageBusy ? "CodexBar から読み込み中…" : "CodexBar で有効なプロバイダーがありません。")))
        .when(Boolean(this.usageError), (el) => el.child(div().flex_none().text_color(t.blocked).child(this.usageError))))
      .child(div().id("usage-refresh").flex_none().text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .tooltip("CodexBar から取り直す").on_click((_e, cx) => { this.readUsage(cx); this.readHistory(cx); }).child(status ? `${status} ・ 更新` : "更新"))
      .child(div().id("usage-trend").h(20).px(8).flex_none().flex().items_center().rounded(4).text_size(11)
        .bg(open ? t.selected : t.chrome).text_color(open ? t.foreground : t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip("使用率の推移を折れ線で見る").on_click(() => run("layout.resize", { id: "usage", px: open ? USAGE_STRIP : USAGE_STRIP + TREND_H }))
        .child(h_flex().gap(4).items_center().child("推移").child(ico(open ? "chevron-down" : "chevron-up", 12, open ? t.foreground : t.muted))));
    return v_flex().id("usage-root").size_full().min_w(0).bg(t.chrome)
      .on_size_change((size, cx) => {
        if (this.size && Math.abs(this.size.width - size.width) < 1) return;
        this.size = size;
        cx.spawn(async (cx) => { await this.drawCharts(); cx.notify(); });
      })
      .when(open, (el) => el.child(this.trend(t)))
      .child(strip);
  }

  // ---- the agents-only view's list -----------------------------------------

  list(t) {
    setAgentOrder([...shownAgents()].sort((x, y) => (RANK[y.status] ?? 0) - (RANK[x.status] ?? 0) || y.seq - x.seq).map((a) => a.address));
    // Every tab, most urgent agents first, plain terminals after them in their own order.
    const sp = spaceNow();
    const all = spaces().filter((s) => !sp || s.id === sp)
      .flatMap((s) => s.tabs.map((x) => ({ ...x, shown: s.active && x.active })))
      .sort((x, y) => (RANK[y.status] ?? 0) - (RANK[x.status] ?? 0));
    return v_flex().size_full().min_h(0).bg(t.chrome).border_r(1).border_color(t.border).text_size(12)
      .child(div().px(16).pt(12).pb(6).flex_none().text_size(11).font_medium().text_color(t.dim).child(`タブ ${all.length}`))
      .child(v_flex().id("list-scroll").flex_1().min_h(0).px(6).overflow_y_scrollbar()
        .children(all.map((x) => {
          const color = t[x.status] ?? t.dim;
          return h_flex().id(`li-${x.id}`).h(32).px(8).gap(8).flex_none().items_center().rounded(R.sm)
            .when(x.shown, (el) => el.bg(t.selected))
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click(() => run("tab.select", { id: x.id }))
            .child(div().size(8).flex_none().rounded(R.full).when(Boolean(x.status), (el) => el.bg(color)).when(!x.status, (el) => el.border(1.5).border_color(t.dim)))
            .child(div().flex_1().min_w(0).truncate().text_color(x.status && x.status !== "idle" ? t.foreground : t.muted).child(x.named ? clean(x.name) : `ターミナル ${x.name}`))
            .when(Boolean(x.status), (el) => el.child(div().flex_none().text_size(11).text_color(color).child(stateFor(x.status, agents().find((a) => a.tab === x.id && a.status === x.status)?.since ?? x.changed_at))));
        }))
        .when(all.length === 0, (el) => el.child(div().px(8).py(12).text_color(t.muted).child("タブはありません。上の + から起動できます。"))));
  }
}
