// A session's turns (transcript.sh: { role: "user" | "assistant" | "tool", text, at }) drawn as a chat:
// who speaks, with an icon and the time, then what they said. The agent's tool calls are short lines
// with a check, between its words; its words are Markdown.

import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";

const R = { sm: 4, md: 8, full: 9999 };

function clock(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The turns as runs by one speaker: the person's turns, and the agent's words with its tool calls. */
export function groupTurns(turns) {
  const out = [];
  turns.forEach((x, i) => {
    const who = x.role === "user" ? "user" : "agent";
    const last = out.at(-1);
    if (last?.who === who) last.items.push({ ...x, i });
    else out.push({ who, at: x.at, items: [{ ...x, i }] });
  });
  return out;
}

/** The turns as chat rows. `id` keeps each Markdown view's id apart; `agent` is { name, icon, tint }
 *  (a programs.json-style icon); `person` the name shown for the person's turns; `mark` true marks
 *  the agent's last run, the one being answered. */
export function chatRows(t, turns, { id, agent, person, mono, mark = false }) {
  const groups = groupTurns(turns);
  const lastAgent = mark ? groups.findLastIndex((g) => g.who === "agent") : -1;
  const avatar = (who) => who === "user"
    ? div().size(26).flex_none().rounded(R.full).bg(t.accent + "33").flex().items_center().justify_center()
      .text_size(12).font_bold().text_color(t.accent).child((person || "?").slice(0, 1))
    : div().size(26).flex_none().rounded(R.md).bg(t.raised).border(1).border_color(t.border).flex().items_center().justify_center()
      .child(agent?.icon ? (agent.tint ? svg(agent.icon).size(16).text_color(t.foreground) : image(agent.icon).size(16))
        : div().text_size(12).text_color(t.muted).child((agent?.name || "•").slice(0, 1)));
  const tool = (x) => {
    const [name, ...rest] = x.text.split("  ");
    return h_flex().gap(8).items_center().min_w(0).text_size(11)
      .child(svg("mods/issue-map/icons/check.svg").size(12).flex_none().text_color(t.ansi2))
      .child(div().flex_none().text_color(t.muted).child(name))
      .child(div().flex_1().min_w(0).truncate().font_family(mono).text_color(t.dim).child(rest.join("  ")));
  };
  const said = (x) => x.role === "user"
    ? div().text_size(12).text_color(t.foreground).child(x.text)
    : div().text_size(12).text_color(t.foreground).child(TextView.markdown(`${id}-${x.i}`, x.text).selectable(true));
  return groups.map((g, n) => h_flex().id(`${id}-g${n}`).gap(10).items_start().px(10).py(8).rounded(R.md)
    .when(n === lastAgent, (el) => el.bg(t.surface).border(1).border_color(t.accent + "66"))
    .child(avatar(g.who))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(12).font_bold().text_color(t.foreground).child(g.who === "user" ? person || "あなた" : agent?.name ?? "Agent"))
        .child(div().text_size(11).text_color(t.dim).child(clock(g.at))))
      .children(g.items.map((x) => (x.role === "tool" ? tool(x) : said(x))))));
}
