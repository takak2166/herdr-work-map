// The usage-over-time line charts: one small chart per provider, a line per rate window.
// The lines are an SVG picture written next to the mod's data; axes, labels and the
// hover layer are ordinary elements laid over it, so text follows the app's font.

import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome } from "herdr";
import * as fs from "fs/promises";

// A line's color is its slot: its fixed place among its provider's rate windows, so the
// same window keeps its color whatever else is drawn. Validated as a categorical set on
// both surfaces; on light the last two lean on the labels written at each line's end.
const SLOTS = { dark: ["#3987e5", "#d95926", "#199e70", "#c98500"], light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"] };
/** How many lines one chart can tell apart; further windows are not drawn. */
export const MAX_SERIES = SLOTS.dark.length;
const AXIS_W = 34, LABEL_W = 92, TICKS_H = 16, MARK = 4;
const DIR = "data/issue-map/charts";

export const seriesColor = (slot, dark) => SLOTS[dark ? "dark" : "light"][slot % MAX_SERIES];

const pad = (n) => String(n).padStart(2, "0");
const dayLabel = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}`; };
const timeLabel = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// The value a line shows at a moment: its last sample at or before it.
function valueAt(points, ms) {
  let lo = 0, hi = points.length - 1;
  if (ms < points[0][0]) return null;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid][0] <= ms) lo = mid; else hi = mid - 1;
  }
  return points[lo][1];
}

/** Lays one provider's chart out for a plot of `width` x `height` px and writes its picture.
 *  Returns what `chart()` needs to draw it. */
export async function buildChart(provider, days, width, height, t, dark, stamp) {
  const w = Math.max(60, Math.floor(width - AXIS_W - LABEL_W));
  const h = Math.max(40, Math.floor(height - TICKS_H));
  const to = Date.now(), from = to - days * 86400000;
  const x = (ms) => Math.max(0, Math.min(w - MARK - 1, ((ms - from) / (to - from)) * (w - MARK - 1)));
  const y = (v) => MARK + (1 - Math.max(0, Math.min(100, v)) / 100) * (h - 2 * MARK);
  const series = provider.series.slice(0, MAX_SERIES);

  const grid = [0, 50, 100].map((v) => `<line x1="0" x2="${w}" y1="${y(v)}" y2="${y(v)}" stroke="${t.border}" stroke-width="1"/>`).join("");
  const lines = series.map((s) => {
    const color = seriesColor(s.slot, dark);
    const pts = s.points.map(([ms, v]) => `${x(ms).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const [lastMs, lastV] = s.points.at(-1);
    return `<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>`
      + `<circle cx="${x(lastMs).toFixed(1)}" cy="${y(lastV).toFixed(1)}" r="${MARK}" fill="${color}" stroke="${t.chrome}" stroke-width="2"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${grid}${lines}</svg>`;

  // A fresh name each time: a picture is cached by its path.
  const dir = `${appHome()}/${DIR}`;
  await fs.mkdir(dir, { recursive: true });
  for (const old of await fs.readdir(dir)) if (old.startsWith(`${provider.provider}-`)) await fs.unlink(`${dir}/${old}`);
  const file = `${DIR}/${provider.provider}-${stamp}.svg`;
  await fs.writeFile(`${appHome()}/${file}`, svg);

  // The value at each line's end, written beside it; two that would touch are moved apart.
  const ends = series.map((s) => ({ label: s.label, slot: s.slot, value: s.points.at(-1)[1], top: y(s.points.at(-1)[1]) - 8 })).sort((a, b) => a.top - b.top);
  for (let i = 1; i < ends.length; i++) if (ends[i].top - ends[i - 1].top < 15) ends[i].top = ends[i - 1].top + 15;
  const over = ends.length ? ends.at(-1).top + 16 - h : 0;
  if (over > 0) for (const e of ends) e.top -= over;

  // Ticks at midnights (or every six hours for a single day), thinned to fit.
  const stepMs = days <= 1 ? 6 * 3600000 : 86400000;
  const first = new Date(from);
  if (days <= 1) first.setHours(Math.ceil((first.getHours() + 1) / 6) * 6, 0, 0, 0); else first.setHours(24, 0, 0, 0);
  const all = [];
  for (let ms = first.getTime(); ms < to; ms += stepMs) all.push(ms);
  const every = Math.max(1, Math.ceil(all.length / Math.max(2, Math.floor(w / 56))));
  const ticks = all.filter((_, i) => i % every === 0).map((ms) => ({ left: x(ms), label: days <= 1 ? timeLabel(ms) : dayLabel(ms) }));

  // The hover layer: columns across the plot, each knowing every line's value at its middle.
  const count = Math.max(8, Math.min(72, Math.floor(w / 10)));
  const columns = Array.from({ length: count }, (_, i) => {
    const ms = from + ((i + 0.5) / count) * (to - from);
    const values = series.map((s) => { const v = valueAt(s.points, ms); return `${s.label}: ${v == null ? "記録なし" : `${Math.round(v)}%`}`; });
    return { tip: [`${dayLabel(ms)} ${timeLabel(ms)}`, ...values].join("\n") };
  });
  return {
    key: provider.provider, legend: series.map((s) => ({ label: s.label, slot: s.slot })), file, w, h, ticks, columns,
    axis: [100, 50, 0].map((v) => ({ label: `${v}%`, top: y(v) })),
    ends: ends.map((e) => ({ ...e, text: `${Math.round(e.value)}%` })),
  };
}

/** One chart, from what `buildChart` returned. */
export function chart(c, title, t, dark) {
  const axis = (label, top) => div().absolute().left(0).top(top - 7).w(AXIS_W - 6).text_size(10).text_color(t.dim).flex().justify_end().child(label);
  const hover = (col, i) => div().id(`hov-${c.key}-${i}`).flex_1().h_full().hover((s) => s.bg(t.foreground + "14")).tooltip(col.tip);
  return v_flex().flex_1().min_w(0).h_full()
    .child(h_flex().h(16).flex_none().pl(AXIS_W).gap(10).items_center().text_size(10.5)
      .child(div().flex_none().text_size(11).font_semibold().text_color(t.foreground).child(title))
      .children(c.legend.length > 1 ? c.legend.map((l) => h_flex().flex_none().gap(4).items_center().text_color(t.muted)
        .child(div().w(10).h(2).rounded(1).bg(seriesColor(l.slot, dark))).child(l.label)) : []))
    .child(div().relative().w(AXIS_W + c.w + LABEL_W).h(c.h + TICKS_H).flex_none()
      .children(c.axis.map((a) => axis(a.label, a.top)))
      .child(div().absolute().left(AXIS_W).top(0).child(image(c.file).w(c.w).h(c.h)))
      .child(h_flex().absolute().left(AXIS_W).top(0).w(c.w).h(c.h).children(c.columns.map(hover)))
      .children(c.ends.map((e) => h_flex().absolute().left(AXIS_W + c.w + 4).top(e.top).h(16).gap(4).items_center().text_size(10.5)
        .child(div().size(6).flex_none().rounded(3).bg(seriesColor(e.slot, dark)))
        .child(div().max_w(58).truncate().text_color(t.muted).child(e.label))
        .child(div().text_color(t.foreground).child(e.text))))
      .children(c.ticks.map((k) => div().absolute().left(AXIS_W + k.left - 14).top(c.h + 2).w(28).flex().justify_center().text_size(10).text_color(t.dim).child(k.label))));
}
