// The answers of the calculations as plain boxes in the colours of the drafts. It is a test: the
// product's components are written elsewhere.
const CLASS = { "claude-code": "cc", codex: "cx", cursor: "cu", person: "both", other: "both" };
const PICTURE = { "claude-code": "claude-code", codex: "codex", cursor: "cursor" };
const STRONG = ["edit", "run", "bench"];
/** The height of the axis in the drafts. */
export const RULE = 22;

export const WORDS = {
  en: {
    ...{ read: "Read", plan: "Plan", edit: "Edit", check: "Checks", run: "Run" },
    ...{ bench: "Benchmark", merge: "Merge", wait: "Wait" },
  },
  ko: {
    ...{ read: "읽기", plan: "계획", edit: "수정", check: "검사", run: "실행" },
    ...{ bench: "벤치마크", merge: "병합", wait: "대기" },
  },
};
/** The widths the drafts count with. */
export const widths = (language) =>
  Object.fromEntries(
    Object.entries(WORDS[language]).map(([kind, word]) => [
      kind,
      word.length * (language === "ko" ? 11 : 6.2),
    ]),
  );

const esc = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const px = (n) => `${n.toFixed(2)}px`;
const box = (o) =>
  Object.entries(o)
    .map(([name, value]) => `${name}:${px(value)}`)
    .join(";");

export function headText(row, moment, language, timeText) {
  if (row.state === "ahead") return "";
  if (row.merged) return language === "ko" ? "적용됨" : "on main";
  if (row.since === null) return row.ended === null ? "" : timeText(row.ended);
  const minutes = Math.floor((moment - row.since) / 60_000);
  if (minutes === 0) return language === "ko" ? "방금" : "now";
  return language === "ko" ? `${minutes}분` : `${minutes} min`;
}

/** The timeline below its bar, `side` pixels of heads and the tracks beside them. */
export function tracksHtml({ rows, tracks, axis, side, height, moment, language, timeText }) {
  const words = WORDS[language];
  const marks = axis.marks.map(
    (mark) =>
      `<i class="${mark.big ? "big" : ""}" style="left:${px(mark.x)}"></i>` +
      (mark.label ? `<span style="left:${px(mark.x)}">${esc(mark.label)}</span>` : ""),
  );
  const drawn = new Map(tracks.map((track) => [track.key, track]));
  const body = rows.map((row) => {
    const { clips = [], ticks = [] } = drawn.get(row.key) ?? {};
    const boxes = clips.map((clip) => {
      const sign = clip.mark ? (clip.mark === "passed" ? "✓" : "✕") : "";
      const text = `${clip.word ? words[clip.kind] : ""} ${sign}`.trim();
      const colour = clip.kind === "wait" ? "wait" : CLASS[clip.who];
      const low = clip.height < 24 ? "low" : "";
      const style = box({ left: side + clip.x, top: clip.top, width: clip.width });
      return `<span class="clip ${low} ${colour} ${STRONG.includes(clip.kind) ? "hi" : ""} ${clip.late ? "late" : ""}" style="${style};height:${clip.height}px">${text ? `<b>${text}</b>` : ""}</span>`;
    });
    const lines = ticks.map((tick) => {
      const clip = clips[tick.clip];
      const over = !clip || clip.late ? "var(--ink3)" : null;
      const colour = clip?.kind === "wait" ? "wait" : CLASS[tick.who];
      const strong = clip && STRONG.includes(clip.kind) ? "hi" : "";
      const low = tick.height < 24;
      const top = tick.top + tick.height - (low ? 4 : 7);
      const style = box({ left: side + tick.x, top, width: 1, height: low ? 3 : 5 });
      return `<span class="clip ${colour} ${strong}" style="${style};border-radius:0;opacity:.55;background:${over ?? "currentColor"} !important"></span>`;
    });
    const name = typeof row.name === "string" ? row.name : (row.name?.text ?? "Your own edits");
    const icons = row.who
      .filter((who) => PICTURE[who])
      .map(
        (who) =>
          `<img class="lg ${who === "claude-code" ? "" : "flip"}" src="../../docs/design/app/icons/${PICTURE[who]}.svg">`,
      );
    return `<div class="track ${row.chosen ? "on" : ""}" style="top:${RULE + row.top}px;height:${row.height}px">
      <div class="h" style="width:${side}px"><span class="lgs">${icons.join("")}</span><span>${esc(name)}</span><time class="${row.state === "waits" ? "w" : ""}">${headText(row, moment, language, timeText)}</time></div>
      ${boxes.join("")}${lines.join("")}</div>`;
  });
  return `<div class="tracks" style="height:${height}px;overflow:hidden;background:var(--pane)">
    <div class="ahead" style="left:${px(side + axis.ahead)}"></div>
    <div class="rule0" style="width:${side}px"><span style="position:absolute;right:8px;top:3px;color:var(--ink3)">${axis.day ?? ""}</span></div>
    <div class="rule" style="left:${side}px">${marks.join("")}</div>${body.join("")}
    ${axis.head.x < 0 ? "" : `<div class="headline" style="left:${px(side + axis.head.x)}"><span style="white-space:nowrap">${esc(axis.head.label)}</span></div>`}</div>`;
}

export const pageHtml = (theme, width, parts) => `<!doctype html>
<html data-theme="${theme}"><meta charset="utf-8">
<link rel="stylesheet" href="../../docs/design/app/screens/pro.css">
<style>body{width:${width}px} h2{font:600 12px/24px var(--sans);padding:0 8px;background:var(--chrome)} img.draft{display:block}</style>
<body>${parts.join("")}</body></html>`;
