// The timeline ("ガント"): one initiative's projects as bars from their start to their target date,
// grouped by priority, with their milestones on the bars and lines for what blocks what. It fits
// the width it is given: no sideways scroll; ‹ ›, a drag with the right button, and 今日 (back to
// today) move the span.
// Positions are percentages of the timeline's width, so nothing has to measure it.

import { div, svg, PathBuilder } from "gpui-kit";
import { nextCommand } from "herdr";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { KEYCHAIN_SERVICE, linearKey, fetchInitiatives, fetchInitiativeProjects, EVERY_PROJECT } from "./data.js";

// Read again this often while shown (and on 更新).
const GANTT_MS = 10 * 60000;
const LEFT = 400, HEAD = 44, GROUP = 36, ROW = 68;
const DAY = 86400000;
// How many days the timeline spans; today stands a quarter in from the left.
const SCALES = [{ id: "month", label: "月", days: 56 }, { id: "quarter", label: "Quarter", days: 182 }, { id: "year", label: "年", days: 400 }];
// Linear's priorities: 1 urgent … 4 low, 0 none (last).
const PRIORITY = [[1, "Urgent"], [2, "High"], [3, "Medium"], [4, "Low"], [0, "No priority"]];
const R = { sm: 4, md: 8, full: 9999 };
// How projects of the same priority follow one another: by start date (as Linear's timeline), by
// target date, or in Linear's own manual order. Undated ones go last.
const FAR = "9999";
const SORTS = [
  { id: "start", label: "開始日順", by: (a, b) => (a.start ?? a.target ?? FAR).localeCompare(b.start ?? b.target ?? FAR) },
  { id: "target", label: "目標日順", by: (a, b) => (a.target ?? FAR).localeCompare(b.target ?? FAR) },
  { id: "manual", label: "Linear の並び", by: (a, b) => a.order - b.order },
];

const dayOf = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY;
const today = () => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY; };
const md = (iso) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : "未定");
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; } catch { return fallback; } };

export function initGantt(v, cx) {
  v.gantt = { initiatives: [], pick: stored("gantt.initiative", null), projects: [], error: null, loading: false, at: null,
    scale: stored("gantt.scale", "quarter"), shift: 0, menu: false, drag: null, hideDone: stored("gantt.hideDone", true),
    sort: stored("gantt.sort", "start"), onlyMine: stored("gantt.onlyMine", false),
    query: InputState.new({ placeholder: "Project ID で探す" }) };
  v.gantt.query.on("change", (_e, cx) => cx.notify());
  loadInitiatives(v, cx);
  cx.timer.every(GANTT_MS, (cx) => loadProjects(v, cx));
  // `gantt-pick-<words>`: the first initiative whose name has them (for keys and scripts).
  cx.spawn(async (cx) => {
    for (;;) {
      const c = await nextCommand();
      if (!c.startsWith("gantt-pick-")) continue;
      const i = v.gantt.initiatives.find((x) => x.name.includes(c.slice(11)));
      if (i) pickInitiative(v, cx, i.id);
    }
  });
}

function pickInitiative(v, cx, id) {
  const g = v.gantt;
  g.pick = id;
  g.menu = false;
  g.projects = [];
  store("gantt.initiative", id);
  loadProjects(v, cx);
  cx.notify();
}

function withKey(v, cx, work) {
  v.gantt.loading = true;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const key = await linearKey();
      if (!key) throw new Error(`Linear の API キーがキーチェーン（${KEYCHAIN_SERVICE}）にありません`);
      await work(key);
      v.gantt.error = null;
    } catch (e) {
      v.gantt.error = String(e?.message ?? e);
    }
    v.gantt.loading = false;
    cx.notify();
  });
}

function loadInitiatives(v, cx) {
  withKey(v, cx, async (key) => {
    const g = v.gantt;
    g.initiatives = await fetchInitiatives(key);
    // The one picked last time (or every project), else the first active one.
    if (g.pick !== EVERY_PROJECT && !g.initiatives.some((i) => i.id === g.pick)) g.pick = g.initiatives[0]?.id ?? null;
    if (g.pick) { g.projects = await fetchInitiativeProjects(key, g.pick); g.at = Date.now(); }
  });
}

function loadProjects(v, cx) {
  const g = v.gantt;
  if (!g.pick || g.loading) return;
  const want = g.pick;
  withKey(v, cx, async (key) => {
    const projects = await fetchInitiativeProjects(key, want);
    if (g.pick === want) { g.projects = projects; g.at = Date.now(); }
  });
}

/** The timeline view. `openProject(p)` shows a project (its row or bar was pressed). */
export function ganttView(v, t, cx, { openProject }) {
  const g = v.gantt;
  const scale = SCALES.find((s) => s.id === g.scale) ?? SCALES[1];
  const span = scale.days;
  const now = today();
  const from = now - Math.round(span / 4) + g.shift;
  const to = from + span;
  const pct = (day) => ((day - from) / span) * 100;
  const clampPct = (day) => Math.max(0, Math.min(100, pct(day)));
  // A project's color says whose it is: yours in its Linear color, someone else's grey, nobody's white.
  const tint = (p) => (p.whose === "me" ? p.color ?? t.accent : p.whose === "none" ? t.foreground : t.dim);
  const HEALTH = { onTrack: ["順調", t.ansi2], atRisk: ["リスクあり", t.ansi3], offTrack: ["遅れ", t.ansi1] };

  const pill = (id, label, on, onClick) => div().id(id).h(24).px(10).flex_none().flex().items_center().rounded(R.sm).text_size(12)
    .bg(on ? t.selected : "#00000000").text_color(on ? t.foreground : t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => { onClick(); cx.notify(); }).child(label);

  const every = { id: EVERY_PROJECT, name: "すべての Project", color: t.foreground };
  const picked = g.pick === EVERY_PROJECT ? every : g.initiatives.find((i) => i.id === g.pick);
  const q = g.query.value().trim().toLowerCase();
  const shown = g.projects.filter((p) => !(g.hideDone && p.status?.type === "completed") && !(g.onlyMine && p.whose !== "me")
    && (!q || (p.identifier ?? "").toLowerCase().includes(q)));
  const sort = SORTS.find((x) => x.id === g.sort) ?? SORTS[0];
  const header = h_flex().h(HEAD).px(16).gap(8).flex_none().items_center().border_b(1).border_color(t.border).bg(t.surface)
    .child(div().id("gantt-initiative").h(26).px(10).gap(6).flex_none().flex().items_center().rounded(R.sm).border(1).border_color(t.input)
      .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Initiative を選ぶ")
      .on_click((_e, cx) => { g.menu = !g.menu; cx.notify(); })
      .child(div().size(8).flex_none().rounded(R.full).bg(picked?.color ?? t.dim))
      .child(div().max_w(320).truncate().text_size(12).font_bold().text_color(t.foreground).child(picked?.name ?? (g.loading ? "読み込み中…" : "Initiative なし")))
      .child(svg("mods/issue-map/icons/chevron-down.svg").size(12).flex_none().text_color(t.muted)))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(`${shown.length} Project`))
    .child(h_flex().id("gantt-search").w(160).h(26).px(8).flex_none().items_center().rounded(R.sm).border(1).border_color(t.input).bg(t.background)
      .child(Input.new(g.query).flex_1().h_full().text_size(12).text_color(t.foreground)))
    .child(pill("gantt-done", g.hideDone ? "完了も表示" : "完了を隠す", false, () => { g.hideDone = !g.hideDone; store("gantt.hideDone", g.hideDone); })
      .tooltip(g.hideDone ? "完了した Project も表示する" : "完了した Project を隠す"))
    .child(pill("gantt-mine", "自分の Project のみ", g.onlyMine, () => { g.onlyMine = !g.onlyMine; store("gantt.onlyMine", g.onlyMine); })
      .tooltip(g.onlyMine ? "ほかの人の Project も表示する" : "自分がリードの Project だけにする"))
    .child(div().w(1).h(16).mx(4).flex_none().bg(t.input))
    .children(SORTS.map((x) => pill(`gantt-sort-${x.id}`, x.label, x.id === sort.id, () => { g.sort = x.id; store("gantt.sort", x.id); })
      .tooltip("同じ優先度の中の並び順")))
    .child(div().flex_1())
    .child(pill("gantt-back", "‹", false, () => { g.shift -= Math.round(span / 3); }).tooltip("前へ"))
    .child(pill("gantt-today", "今日", g.shift === 0, () => { g.shift = 0; }))
    .child(pill("gantt-next", "›", false, () => { g.shift += Math.round(span / 3); }).tooltip("次へ"))
    .child(div().w(1).h(16).mx(4).flex_none().bg(t.input))
    .children(SCALES.map((s) => pill(`gantt-scale-${s.id}`, s.label, s.id === scale.id, () => { g.scale = s.id; store("gantt.scale", s.id); })))
    .child(div().w(1).h(16).mx(4).flex_none().bg(t.input))
    .child(div().id("gantt-reload").flex_none().text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .tooltip("Linear から読み直す").on_click((_e, cx) => (g.initiatives.length ? loadProjects(v, cx) : loadInitiatives(v, cx)))
      .child(g.loading ? "更新中…" : g.at ? `${new Date(g.at).getHours()}:${String(new Date(g.at).getMinutes()).padStart(2, "0")} 更新` : "更新"));

  // The initiatives to pick from, under the header.
  const menu = v_flex().id("gantt-menu").mx(16).mt(8).p(6).gap(2).flex_none().max_h(320).overflow_y_scrollbar().rounded(R.md).border(1).border_color(t.border).bg(t.surface)
    .children([every, ...g.initiatives].map((i) => h_flex().id(`gi-${i.id}`).h(28).px(8).gap(8).flex_none().items_center().rounded(R.sm)
      .bg(i.id === g.pick ? t.selected : "#00000000").cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => pickInitiative(v, cx, i.id))
      .child(div().size(8).flex_none().rounded(R.full).bg(i.color ?? t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(i.name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(i.status === "Active" ? "進行中" : i.status === "Planned" ? "予定" : i.status ?? ""))));

  // The time axis: months, then Mondays (except over a year), and today.
  const months = [];
  const weeks = [];
  for (let d = Math.floor(from); d <= to; d++) {
    const date = new Date(d * DAY);
    if (date.getUTCDate() === 1) months.push({ d, label: date.getUTCMonth() === 0 ? `${date.getUTCFullYear()}年1月` : `${date.getUTCMonth() + 1}月` });
    if (date.getUTCDay() === 1 && scale.id !== "year") weeks.push({ d, label: String(date.getUTCDate()) });
  }
  const at = (d) => `${pct(d)}%`;
  const axis = h_flex().h(40).flex_none().border_b(1).border_color(t.border).bg(t.canvas)
    .child(div().w(LEFT).flex_none())
    .child(div().flex_1().h_full().relative().overflow_hidden()
      .children(months.map((m) => div().absolute().top(4).left(at(m.d)).pl(4).border_l(1).border_color(t.input).text_size(11).font_medium().text_color(t.muted).whitespace_nowrap().child(m.label)))
      .children(weeks.map((w) => div().absolute().top(22).left(at(w.d)).text_size(10).text_color(t.dim).whitespace_nowrap().child(w.label)))
      .child(div().absolute().top(20).left(at(now)).ml(-20).w(40).h(16).flex().items_center().justify_center().rounded(R.full).bg(t.accent)
        .text_size(10).font_bold().text_color("#ffffff").child(`${new Date(now * DAY).getUTCMonth() + 1}/${new Date(now * DAY).getUTCDate()}`)));

  // Rows, grouped by priority, each group in Linear's own order.
  const rows = [];
  for (const [prio, label] of PRIORITY) {
    const list = shown.filter((p) => (p.priority ?? 0) === prio).sort((a, b) => sort.by(a, b) || a.order - b.order);
    if (!list.length) continue;
    rows.push({ group: label, count: list.length });
    for (const p of list) rows.push({ p });
  }
  const y = new Map();
  let top = 0;
  for (const r of rows) {
    if (r.p) y.set(r.p.id, top + 38);
    top += r.p ? ROW : GROUP;
  }
  const height = top;

  const leftCell = (r) => r.group
    ? h_flex().h(GROUP).px(16).gap(8).flex_none().items_center().bg(t.surface).text_size(12).font_bold().text_color(t.foreground)
      .child(r.group).child(div().text_size(11).font_medium().text_color(t.dim).child(String(r.count)))
    : (() => {
      const p = r.p;
      return h_flex().id(`gl-${p.id}`).h(ROW).px(16).gap(8).flex_none().items_center().border_b(1).border_color(t.border)
        .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`右に Project の内容を出す\n${p.identifier ? `${p.identifier}  ` : ""}${p.name}`).on_click(() => openProject(p))
        .child(div().size(8).flex_none().rounded(R.full).bg(tint(p)))
        .when(Boolean(p.identifier), (el) => el.child(div().flex_none().text_size(11).font_medium().text_color(t.muted).child(p.identifier)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(p.name))
        .when(Boolean(HEALTH[p.health]), (el) => el.child(div().id(`gh-${p.id}`).flex_none().size(8).rounded(R.full).bg(HEALTH[p.health][1]).tooltip(HEALTH[p.health][0])))
        .when(Boolean(p.status), (el) => el.child(h_flex().h(20).px(6).gap(4).flex_none().items_center().rounded(R.sm).bg(p.status.color + "26").text_size(11).text_color(t.foreground)
          .child(div().size(6).flex_none().rounded(R.full).bg(p.status.color)).child(p.status.name)))
        .child(div().w(72).flex_none().truncate().text_size(11).text_color(t.dim).child(p.lead ?? "リードなし"));
    })();

  const barCell = (r) => {
    if (r.group) return div().h(GROUP).flex_none().bg(t.surface);
    const p = r.p;
    const cell = div().id(`gb-${p.id}`).h(ROW).flex_none().relative().overflow_hidden().border_b(1).border_color(t.border);
    // A project with only one of its dates still shows where that date is.
    const s = p.start ? dayOf(p.start) : p.target ? dayOf(p.target) - 7 : null;
    const e = p.target ? dayOf(p.target) : p.start ? dayOf(p.start) + 7 : null;
    if (s == null) return cell.child(div().absolute().top(26).left(at(now)).ml(8).text_size(11).text_color(t.dim).whitespace_nowrap().child("日付なし"));
    const done = p.status?.type === "completed";
    const late = !done && p.target && dayOf(p.target) < now;
    const hue = tint(p);
    const l = clampPct(s), w = Math.max(0.4, clampPct(e) - l);
    const out = e < from || s > to;
    const next = p.milestones.find((m) => dayOf(m.target) >= now);
    return cell
      .when(!out, (el) => el.child(div().absolute().top(6).left(`${l}%`).text_size(12).text_color(done ? t.muted : t.foreground).whitespace_nowrap().child(p.name)))
      .when(out, (el) => el.child(div().absolute().top(6).left(e < from ? "0%" : "auto").text_size(11).text_color(t.dim).whitespace_nowrap()
        .child(`${e < from ? "← " : ""}${p.name}（${md(p.start)}〜${md(p.target)}）${s > to ? " →" : ""}`)))
      .when(!out, (el) => el.child(div().id(`bar-${p.id}`).absolute().top(28).left(`${l}%`).w(`${w}%`).h(18).rounded(R.sm).border(1).border_color(hue + "99").bg(t.raised).overflow_hidden()
        .cursor_pointer().hover((st) => st.border_color(hue)).tooltip(`${p.name}\n${md(p.start)} 〜 ${md(p.target)}（${Math.round(p.progress * 100)}% 完了）`).on_click(() => openProject(p))
        .child(div().h_full().w(`${Math.round(p.progress * 100)}%`).bg(hue + "55"))))
      // Past its target and not done: a dashed red tail up to today.
      .when(Boolean(late) && !out, (el) => el.child(div().absolute().top(28).left(`${clampPct(dayOf(p.target))}%`).w(`${Math.max(0, clampPct(now) - clampPct(dayOf(p.target)))}%`).h(18)
        .rounded(R.sm).border(1).border_dashed().border_color(t.ansi1 + "aa").bg(t.ansi1 + "1f")))
      .children(p.milestones.filter((m) => dayOf(m.target) >= from && dayOf(m.target) <= to).map((m) => {
        const x = pct(dayOf(m.target));
        const color = m === next ? t.ansi3 : t.muted;
        return div().id(`gm-${m.id}`).absolute().top(31).left(`${x}%`).ml(-6).tooltip(`${m.name}（${md(m.target)}）`)
          .child(svg("mods/issue-map/icons/diamond.svg").size(12).text_color(color));
      }))
      .children(p.milestones.filter((m) => dayOf(m.target) >= from && dayOf(m.target) <= to).map((m, i, list) => {
        const x = pct(dayOf(m.target));
        const room = (list[i + 1] ? pct(dayOf(list[i + 1].target)) : 100) - x;
        return div().absolute().top(48).left(`${x}%`).ml(-6).w(`${Math.max(1, room)}%`).truncate().text_size(10).text_color(m === next ? t.ansi3 : t.dim).child(m.name);
      }));
  };

  // What blocks what: a dashed curve from the blocking project's end (or start) to the other's
  // start (or end). Red when the order is broken (the other begins before this one ends).
  // Linear keeps a dependency on either project: `A end → B start` (A blocks B) or, written from the
  // waiting side, `B start → A end` (B's start waits for A's end; A still blocks B). The second is
  // turned round, so the line always runs from the blocking project to the waiting one.
  const anchor = (p, side) => (side === "start" ? (p.start ? dayOf(p.start) : null) : (p.target ? dayOf(p.target) : null));
  const byId = new Map(shown.map((p) => [p.id, p]));
  const ok = PathBuilder.stroke(1.5).dash_array([4, 3]);
  const broken = PathBuilder.stroke(1.5).dash_array([4, 3]);
  let okAny = false, brokenAny = false;
  for (const own of shown) for (const d of own.deps) {
    if (d.type !== "dependency") continue;
    const other = byId.get(d.to);
    if (!other) continue;
    const waits = d.from === "start" && d.at === "end";
    const [p, q] = waits ? [other, own] : [own, other];
    const a = anchor(p, waits ? d.at : d.from), b = anchor(q, waits ? d.from : d.at);
    if (a == null || b == null || !y.has(p.id) || !y.has(q.id)) continue;
    const x1 = pct(a), x2 = pct(b), y1 = y.get(p.id), y2 = y.get(q.id);
    const path = b < a ? broken : ok;
    path.move_to(`${x1}%`, y1).cubic_bezier_to(`${x2}%`, y2, `${x1 + 3}%`, y1, `${x2 - 3}%`, y2);
    if (b < a) brokenAny = true; else okAny = true;
  }
  const lines = [];
  if (okAny) lines.push(window.paint_path(ok.build(), t.ansi4 + "cc").absolute().top(0).left(0).size_full());
  if (brokenAny) lines.push(window.paint_path(broken.build(), t.ansi1 + "cc").absolute().top(0).left(0).size_full());

  const body = h_flex().items_start()
    .child(v_flex().w(LEFT).flex_none().border_r(1).border_color(t.border).children(rows.map(leftCell)))
    // Lines from a project beyond the span are cut at its edge, not drawn over the names.
    .child(div().flex_1().min_w(0).relative().h(height).overflow_hidden()
      .child(v_flex().w_full().children(rows.map(barCell)))
      .child(div().absolute().top(0).left(at(now)).w(1).h(height).bg(t.accent + "aa"))
      .children(lines));

  // A drag with the right button over the timeline moves it: the pointer's way in days, as the
  // timeline's width (the root's, less the names) holds the whole span.
  return v_flex().id("gantt-root").size_full().min_h(0).bg(t.canvas).text_color(t.foreground)
    .when(Boolean(g.drag), (el) => el.cursor_grabbing())
    .on_mouse_down("right", (e, cx) => {
      const width = (e.bounds?.width ?? 0) - LEFT;
      if (width <= 0 || (e.local_position?.x ?? 0) < LEFT) return;
      g.drag = { x: e.position.x, shift: g.shift, perDay: width / span };
      cx.notify();
    })
    .on_mouse_move((e, cx) => {
      if (!g.drag) return;
      const shift = g.drag.shift - Math.round((e.position.x - g.drag.x) / g.drag.perDay);
      if (shift !== g.shift) { g.shift = shift; cx.notify(); }
    })
    .on_mouse_up("right", (_e, cx) => { if (g.drag) { g.drag = null; cx.notify(); } })
    .child(header)
    .when(g.menu, (el) => el.child(menu))
    .when(Boolean(g.error), (el) => el.child(div().mx(16).mt(8).px(12).py(8).flex_none().rounded(R.md).bg(t.blocked + "1f").text_size(12).child(g.error)))
    .child(axis)
    .child(v_flex().id("gantt-scroll").flex_1().min_h(0).overflow_y_scrollbar()
      .child(body)
      .when(!g.loading && shown.length === 0 && !g.error, (el) => el.child(div().p(16).text_size(12).text_color(t.dim).child(q ? `ID に「${q}」を含む Project はありません。` : g.pick === EVERY_PROJECT ? "Project はありません。" : "この Initiative に Project はありません。"))));
}
