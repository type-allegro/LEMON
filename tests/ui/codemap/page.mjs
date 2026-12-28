// Draws what the calculations answer with plain boxes and lines in the colours of the approved
// screens. It is a test: the product's components draw the same answers with React.
import { CARD, SHEET } from "../../../ui/pro/map/calc/sizes.ts";
import { squareAt } from "../../../ui/pro/map/calc/names.ts";
import { tintOf } from "../../../ui/pro/map/calc/marks.ts";
import { minutes } from "./sample.mjs";

const esc = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const box = ({ x, y, w, h }) => `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
const AGENT = { "claude-code": "cc", codex: "cx", cursor: "cu" };
const PICTURE = { "claude-code": "claude-code", codex: "codex", cursor: "cursor" };
const logo = (who, base) =>
  `<img class="lg${who === "claude-code" ? "" : " flip"}" src="${base}/icons/${PICTURE[who]}.svg" alt="">`;
const DOING = {
  wait: "Waiting",
  edit: "Editing",
  read: "Reading",
  check: "Checks",
  run: "Benchmark",
};
const clock = (time) =>
  `${Math.floor(time / 3_600_000)}:${String(Math.floor(time / 60_000) % 60).padStart(2, "0")}`;

/** Right angles with rounded corners. */
export function rounded(points, r = 5) {
  return points
    .map(({ x, y }, i) => {
      if (i === 0) return `M${x} ${y}`;
      if (i === points.length - 1) return `L${x} ${y}`;
      const [a, b] = [points[i - 1], points[i + 1]];
      const near = Math.min(r, Math.hypot(x - a.x, y - a.y) / 2);
      const far = Math.min(r, Math.hypot(b.x - x, b.y - y) / 2);
      const from = { x: x + Math.sign(a.x - x) * near, y: y + Math.sign(a.y - y) * near };
      const to = { x: x + Math.sign(b.x - x) * far, y: y + Math.sign(b.y - y) * far };
      return `L${from.x} ${from.y}Q${x} ${y} ${to.x} ${to.y}`;
    })
    .join("");
}

const svg = ({ w, h }, inner, over = false) =>
  `<svg class="${over ? "over" : "under"}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`;
const arrow = ({ x, y, dir }) =>
  `<path d="M${x - 6 * dir} ${y - 3.6}L${x} ${y}L${x - 6 * dir} ${y + 3.6}Z" fill="var(--hot)" stroke="none"/>`;
const hot = (points, tip) => {
  const line = points.map((p) => ({ ...p }));
  line[line.length - 1].x -= 5 * tip.dir;
  const { x, y } = points[0];
  return `<path d="${rounded(line)}"/>${arrow(tip)}<circle cx="${x}" cy="${y}" r="2.75" fill="var(--hot)" stroke="none"/>`;
};
const hotGroup = (size, inner) =>
  svg(size, `<g fill="none" stroke="var(--hot)" stroke-width="1.5">${inner}</g>`, true);

const counts = (change) =>
  change
    ? `<span class="num">${change.added ? `<span class="add">+${change.added}</span>` : ""}${change.added && change.removed ? " " : ""}${change.removed ? `<span class="del">−${change.removed}</span>` : ""}</span>`
    : "";
const LETTER = { added: "A", modified: "M", deleted: "D", renamed: "R" };
const TINT = {
  wait: "wait",
  "claude-code": "cc",
  codex: "cx",
  cursor: "cu",
  next: "next",
  start: "sel",
};

const doing = (mark, base, now) =>
  mark?.work
    ? `<p>${mark.work.who.map((who) => logo(who, base)).join("")}${mark.work.until !== null && mark.work.kind === "read" ? "Read" : DOING[mark.work.kind]}<time>${
        mark.work.until === null ? `${minutes(mark.work.since, now)} min` : clock(mark.work.until)
      }</time></p>`
    : "";

function row(one, { base, now }) {
  const at = `top:${one.y}px;height:${one.h}px`;
  if (one.kind === "rest")
    return `<div class="r rest" style="${at}"><i class="g"></i><code>${one.files} files</code></div>`;
  if (one.kind === "tests") {
    const { run, files, passed } = one.numbers;
    const said = run ? `${run.passed}/${run.total}` : `${passed}/${files}`;
    return `<div class="r" style="${at}"><i class="g A">✓</i><code>${said}</code>${run ? `<code class="when">${clock(run.at)}</code>` : ""}</div>`;
  }
  const { mark } = one;
  const letter = mark?.change ? LETTER[mark.change.status] : "";
  const aside = mark?.reach
    ? mark.reach.how === "direct"
      ? `<code class="f">${esc(mark.reach.names[0] ?? "")}</code>`
      : mark.reach.how === "indirect"
        ? `<span class="ink3">indirect</span>`
        : ""
    : mark?.later
      ? `<time>from ${clock(mark.later)}</time>`
      : counts(mark?.change);
  const check = mark?.check ? `<i class="ck ${mark.check.state}"></i>` : "";
  const cls = [
    mark?.work ? "act" : "",
    one.selected ? "sel" : (TINT[tintOf(mark)] ?? ""),
    one.dim ? "dim" : "",
  ];
  return `<div class="r ${cls.join(" ")}" style="${at}" title="${esc(one.path)}"><i class="g ${letter}">${letter}</i><code class="name">${esc(one.label)}</code><span>${aside}${check}</span>${doing(mark, base, now)}</div>`;
}

const frame = (one) =>
  `<div class="frame" style="${box(one)}"><code>${esc(one.title)}</code></div>`;

export function files(layout, calls, options) {
  const size = layout.bounds;
  const boxes = layout.boxes.map(
    (one) =>
      `<section class="node ${one.dim ? "dim" : ""} ${one.ghost ? "ghost" : ""}" style="${box(one)}">${
        one.title === null
          ? ""
          : `<header><code>${esc(one.title)}</code>${one.kind === "folder" ? (one.sum.next ? `<em class="next">if allowed</em>` : "") : `<em>${one.sum.files}</em>`}</header>`
      }${one.rows.map((r) => row(r, options)).join("")}</section>`,
  );
  const grey = `<g fill="none" stroke="var(--wire)" stroke-width="1.25">${layout.wires.map((wire) => `<path d="${rounded(wire.points)}"/>`).join("")}</g>`;
  const white = calls.flatMap((line) => line.callers.map((caller) => hot(caller.points, line.tip)));
  const labels = calls
    .filter((line) => line.label)
    .map(({ label }) => `<span class="fn" style="${box(label)}">${esc(label.text)}</span>`);
  return {
    size,
    html: `${layout.frames.map(frame).join("")}${svg(size, grey)}${boxes.join("")}${hotGroup(size, white.join(""))}${labels.join("")}`,
  };
}

const SQUARE = {
  wait: "wait",
  "claude-code": "cc",
  codex: "cx",
  cursor: "cu",
  both: "ink2",
  next: "wait",
  failed: "del",
  stale: "ink3",
  passed: "add",
  changed: "ink2",
  start: "hot",
  direct: "ink2",
  indirect: "ink3",
};

export function names(layout, { base, now }) {
  const cards = layout.cards.map((card) => {
    const lead = card.squares ? card.lines[0] : undefined;
    const tint = lead ? TINT[tintOf(lead.mark)] : "";
    const line = (one) =>
      `<code class="line ${one.state !== null || lead ? "busy" : ""}" style="top:${one.y - 1}px">${esc(one.label)}</code>${
        one.state === null
          ? ""
          : `<div class="state" style="top:${one.state - 1}px">${doing(one.mark, base, now)}</div>`
      }`;
    const plain = card.squares
      ? Array.from({ length: card.squares.count }, (_, i) => {
          const { x, y } = squareAt(card.squares, i);
          const own = card.squares.tints.find((t) => t.at === i);
          return `<rect x="${x - 1}" y="${y - 1}" width="6" height="6" rx="1" fill="var(--${own ? SQUARE[own.tint] : "wire"})"/>`;
        }).join("")
      : "";
    const title = card.title === null ? (lead ? null : `${card.sum.files} files`) : card.title;
    return `<article class="card ${lead ? "act" : ""} ${tint}" style="${box(card)}">${
      title === null
        ? ""
        : `<code class="line head" style="top:${CARD.inTop - 1}px">${esc(title)}</code>`
    }${card.lines.map(line).join("")}${plain ? svg({ w: card.w, h: card.h }, plain) : ""}</article>`;
  });
  return {
    size: layout.bounds,
    html: `${layout.frames.map((f) => frame(f).replace('class="frame"', 'class="frame pack"')).join("")}${cards.join("")}`,
  };
}

const KEY =
  /^(import|from|export|async|function|const|let|return|if|await|new|of|for|null|undefined)$/;
const colours = (text) =>
  text.replace(
    /("[^"]*"?|`[^`]*`?)|(\b\d+\b)|([A-Za-z_$][\w$]*)(?=(\(?))|([\s\S])/g,
    (all, str, n, id, call) =>
      str
        ? `<span class="ts">${esc(str)}</span>`
        : n
          ? `<span class="tn">${n}</span>`
          : id
            ? KEY.test(id)
              ? `<span class="tk">${id}</span>`
              : call
                ? `<span class="tf">${id}</span>`
                : id
            : esc(all),
  );

export function code(layout, { base, now }) {
  const sheets = layout.sheets.map((sheet) => {
    const rows = sheet.rows.map((one) => {
      const at = `top:${one.y - 1}px;height:${SHEET.line}px`;
      if (one.kind === "gap")
        return `<div class="ln gap" style="${at}"><u></u><s></s><span>${one.lines} lines</span></div>`;
      if (one.kind === "rest" || one.kind === "above") {
        const said = one.kind === "rest" ? "more changed lines" : "changed lines above";
        return `<div class="ln gap" style="${at}"><u></u><s></s><span>${one.changed} ${said}</span></div>`;
      }
      let text = "";
      let from = 0;
      for (const name of one.names) {
        text += `${colours(one.text.slice(from, name.from))}<mark>${esc(one.text.slice(name.from, name.to))}</mark>`;
        from = name.to;
      }
      text += colours(one.text.slice(from));
      const sign = one.type === "add" ? "+" : one.type === "del" ? "−" : " ";
      return `<div class="ln ${one.type === "add" ? "p" : one.type === "del" ? "m" : ""}" style="${at}"><u>${one.type === "del" ? "" : one.line}</u><s>${sign}</s><span>${text}</span></div>`;
    });
    const { mark } = sheet;
    const state = mark?.work
      ? doing(mark, base, now).replace(/<\/?p>/g, "")
      : mark?.next
        ? "if allowed"
        : "";
    return `<section class="sheet ${mark?.work?.kind === "wait" ? "wait" : mark?.next ? "next" : ""}" style="${box(sheet)}"><header><code>${esc(sheet.label)}</code>${counts(sheet.change)}<span class="st">${state}</span></header>${rows.join("")}</section>`;
  });
  return {
    size: layout.bounds,
    html: `${sheets.join("")}${hotGroup(layout.bounds, layout.lines.map((line) => hot(line.points, line.tip)).join(""))}`,
  };
}

const STYLE = `
html, body { margin: 0; background: var(--canvas); }
.map { position: absolute; overflow: hidden; background: var(--canvas); }
.world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.world > * { position: absolute; }
.world .node, .world .sheet, .world .frame, .world .card { box-sizing: border-box; }
.under { left: 0; top: 0; } .over { left: 0; top: 0; pointer-events: none; }
.world .node .r { position: absolute; left: 0; right: 0; margin-top: -1px; }
.world .r .name { overflow: hidden; } .world .r > span:not(.lgs) { display: flex; gap: 5px; align-items: center; }
.r.rest code { color: var(--ink3); } .ink3, .when { color: var(--ink3); } code.f { color: var(--f); font-size: 11px; }
.ck { width: 8px; height: 8px; border-radius: 50%; } .ck.passed { background: var(--add); } .ck.failed { background: var(--del); } .ck.stale { box-shadow: inset 0 0 0 1.5px var(--ink3); }
.world header em.next { color: var(--wait-ink); }
.world .fn { transform: none; text-align: center; padding: 0; }
.frame.pack > code { left: 9px; color: var(--ink2); font-weight: 600; font-size: 11.5px; }
.card { border: 1px solid var(--line2); border-radius: 3px; background: var(--node); }
.card > * { position: absolute; } .card .line { left: 7px; font-size: 11px; line-height: 15px; color: var(--ink2); white-space: pre; } .card .busy { color: var(--ink); font-weight: 600; }
.card .state { left: 7px; right: 7px; } .card p { display: flex; gap: 5px; align-items: center; font-size: 11.5px; line-height: 14px; white-space: nowrap; } .card p time { margin-left: auto; }
.card.wait { border-color: var(--wait); background: var(--wait-lo); } .card.wait p { color: var(--wait-ink); font-weight: 600; }
.card.cx { border-color: var(--cx); background: var(--cx-tint); } .card.cu { border-color: var(--cu); background: var(--cu-tint); } .card.cc { border-color: var(--cc); background: var(--cc-tint); }
.sheet header { height: 26px; } .sheet .ln { position: absolute; left: 0; right: 0; } .sheet .gap span { color: var(--ink3); } .sheet .st time { margin-left: 4px; } .sheet .st p { display: flex; }
.note { position: absolute; color: var(--ink2); }
`;

/** A page with the draft at the left and the drawing at the right, both `room` large. */
export function page({ base, room, theme, drawing, view, draft }) {
  const left = draft ? room.w + 16 : 0;
  const grid = `<svg class="under" width="${room.w}" height="${room.h}"><defs><pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20 .5H.5V20" fill="none" stroke="var(--grid)"/></pattern></defs><rect width="${room.w}" height="${room.h}" fill="url(#g)"/></svg>`;
  return `<!doctype html><html data-theme="${theme}"><meta charset="utf-8"><link rel="stylesheet" href="${base}/screens/pro.css"><style>${STYLE}</style><body>
${draft ? `<img src="${draft}" style="position:absolute;left:0;top:0;width:${room.w}px;height:${room.h}px" alt="">` : ""}
<div class="map" style="left:${left}px;top:0;width:${room.w}px;height:${room.h}px">${grid}<div class="world" style="width:${drawing.size.w}px;height:${drawing.size.h}px;transform:translate(${view.x}px,${view.y}px) scale(${view.scale})">${drawing.html}</div></div></body></html>`;
}
