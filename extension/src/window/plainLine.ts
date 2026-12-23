// The plain words of a text an agent or a person wrote in Markdown, for a place that shows one line
// of it (docs/extension.md section 6.4): DOING, WHY, a step, a row of the list, a title, a toast.
// Pure, so the page and the extension read a text the same way.

/** Kept aside while the marks are read: code and escaped characters are no marks. */
const OPEN = "\uE000";
const CLOSE = "\uE001";

/** `\*` or a code span: what comes first in the text wins, as in Markdown. */
const LITERAL = /\\([*_`~[\]#|])|(`+)([^`]|[^`][^]*?[^`])\2(?!`)/g;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const RULE = /^\s*(?:([-*_])(?:\s*\1){2,}|=+)\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
const TABLE_ROW = /^\s*\|(?!\|)[^|]*\|/;

const IMAGE_OR_LINK =
  /!?(?<![\w\])])\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:(?:[^()]|\([^()]*\))*\)|(?:[^()\s]|\([^()\s]*\))*$)/g;
const REFERENCE = /(?<![\w\])])\[([^[\]]+)\]\[[^[\]]*\]/g;
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^<>\s]+)>/g;

/** What a pair of marks holds goes on without them; a glob, a power and a name are no pairs. */
const PAIRS: [RegExp, (whole: string, inside: string) => string][] = [
  [/(?<![\w*/])\*{2,3}(?=[^\s*/])([^]*?[^\s*])\*{2,3}(?![\w*/])/g, (_, inside) => inside],
  [/(?<![\w*/.])\*(?=[^\s*/.])([^*]*?[^\s*])\*(?![\w*/]|\.\w)/g, (_, inside) => inside],
  // `__init__` is a name; `__Read this__` is not.
  [
    /(?<![\w/.])__(?=[^\s_])([^]*?[^\s_])__(?![\w]|\.\w)/g,
    (whole, inside) => (/^[a-z0-9_]+$/.test(inside) ? whole : inside),
  ],
  [/(?<![\w/.])_(?=[^\s_])([^]*?[^\s_])_(?![\w]|\.\w)/g, (_, inside) => inside],
  [/~~(?=\S)([^]*?\S)~~/g, (_, inside) => inside],
];
/** A mark whose other half was cut off with the rest of the text. */
const HALVES = [
  /(?<![\w*/])\*{2,3}(?=[\p{L}\p{N}"'“‘([\uE000])/gu,
  /(?<=[\p{L}\p{N}"'”’)\].,!?:;\uE001])\*{2,3}(?![\w*/])/gu,
  // A link cut inside its label: "at the top of [src/…".
  /!?(?<![\w\])])\[(?=[^[\]]*…$)/g,
  /`+/g,
];

/** The marks a line opens with: quotes, a list's mark with its box, a heading's. */
function unmarked(line: string): string {
  if (RULE.test(line) || TABLE_RULE.test(line)) return "";
  if (TABLE_ROW.test(line))
    return line
      .split("|")
      .map((cell) => cell.trim())
      .filter((cell) => cell !== "")
      .join(" · ");
  const words = line
    .replace(/^\s*(?:>\s+)+/, "")
    .replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, "");
  const heading = words.replace(/^\s*#{1,6}\s+/, "");
  return heading === words ? words : heading.replace(/\s+#+\s*$/, "");
}

/**
 * `text` as plain words in one line: a link says its label, code, emphasis, heading and list marks
 * go, and a table's row says its cells. Names, globs and code keep every character. "" for a text
 * of marks alone, such as the opening line of a code block.
 */
export function plainLine(text: string): string {
  const kept: string[] = [];
  const keep = (literal: string) => `${OPEN}${kept.push(literal) - 1}${CLOSE}`;
  let fence: string | null = null;
  const lines: string[] = [];
  for (const line of text.split(/\r\n?|\n/)) {
    const mark = FENCE.exec(line)?.[1];
    // "```js" opens a block; "```a``` b" is code in a sentence.
    if (
      mark &&
      (fence === null ? !line.trim().slice(mark.length).includes("`") : mark.startsWith(fence))
    ) {
      fence = fence === null ? mark : null;
      continue;
    }
    lines.push(fence === null ? line : keep(line));
  }
  let words = lines
    .join("\n")
    .replace(LITERAL, (_, escaped: string | undefined, _ticks, code: string) =>
      keep(escaped ?? code.trim()),
    )
    .split("\n")
    .map(unmarked)
    .join(" ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(IMAGE_OR_LINK, "$1")
    .replace(REFERENCE, "$1")
    .replace(AUTOLINK, "$1");
  // A mark inside another one shows once the outer pair is gone.
  for (let depth = 0; depth < 3; depth++) {
    const before = words;
    for (const [pair, inside] of PAIRS) words = words.replace(pair, inside);
    if (words === before) break;
  }
  for (const half of HALVES) words = words.replace(half, "");
  return words
    .replace(/\uE000(\d+)\uE001/g, (whole, index: string) => kept[Number(index)] ?? whole)
    .replace(/\s+/g, " ")
    .trim();
}
