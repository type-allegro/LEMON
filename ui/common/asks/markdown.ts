// Reads the Markdown an agent wrote as a plan into blocks. They are drawn as elements with text in
// them, so nothing an agent writes is ever markup (docs/desktop.md section 7.5). What is not known
// here stays as it was written.
export interface Words {
  kind: "text" | "code" | "strong" | "em";
  text: string;
}
export interface Item {
  words: Words[];
  /** What stands below its first lines, such as a list of its own. */
  blocks: Block[];
}
export type Block =
  | { kind: "heading"; words: Words[] }
  | { kind: "text"; words: Words[] }
  | { kind: "code"; text: string }
  /** `first` is the number it begins with; null for one without numbers. */
  | { kind: "list"; first: number | null; items: Item[] };

// No part of it can go over the same letters twice, however long the line is.
const MARKS =
  /`([^`]+)`|(?<![\w*])\*\*(?=\S)([^*]+)(?<=\S)\*\*|(?<![\w_])__(?=\S)([^_]+)(?<=\S)__(?!\w)|(?<![\w*])\*(?=\S)([^*]+)(?<=\S)\*(?!\w)|(?<![\w_])_(?=\S)([^_]+)(?<=\S)_(?!\w)|\[([^\][]*)\]\(([^()\s]*|(?:<|\/|[A-Za-z]:[\\/])[^()]{0,400})\)/g;

/** The name of the file on this computer an address leads to, without the line in it. */
const fileAt = (address: string): string | undefined =>
  /^<?(?:~?\/|[A-Za-z]:[\\/]|file:).*?([^\\/<>]+?)(?:#[^\\/]*|(?::\d+){1,2})?>?$/.exec(
    address,
  )?.[1];

/**
 * What a link says: its words and where it leads. Nobody can press it here, and where a file lies on
 * this computer is long: of a file it is the name.
 */
function linkOf(name: string, address: string): string {
  const file = fileAt(address);
  if (name === "" || name === address) return file ?? address;
  return file !== undefined && name.includes(file) ? name : `${name} (${file ?? address})`;
}

/** The words of a line: code, strong, emphasis and text. */
export function wordsOf(line: string): Words[] {
  const words: Words[] = [];
  const add = (kind: Words["kind"], text: string) => {
    const last = words.at(-1);
    if (text === "") return;
    if (last?.kind === kind) last.text += text;
    else words.push({ kind, text });
  };
  let end = 0;
  for (const match of line.matchAll(MARKS)) {
    const [whole, code, strong = match[3], , em = match[5], , name, address] = match;
    add("text", line.slice(end, match.index));
    if (code !== undefined) add("code", code);
    else if (strong !== undefined) add("strong", strong.replaceAll("`", ""));
    else if (em !== undefined) add("em", em.replaceAll("`", ""));
    else add("text", linkOf(name ?? "", address ?? ""));
    end = match.index + whole.length;
  }
  add("text", line.slice(end));
  return words;
}

const HEADING = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const FENCE = /^\s*(```|~~~)/;
const RULED = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])(?:\s+|$)/;
const BOX = /^\[([ xX])\]\s+/;

const isBlank = (line: string) => line.trim() === "";
const indentOf = (line: string) => line.length - line.trimStart().length;
/** Whether a line begins something of its own, so it does not go on with the lines above. */
const begins = (line: string) =>
  isBlank(line) || [HEADING, FENCE, RULED, ITEM].some((sign) => sign.test(line)) || line[0] === "|";

const task = (text: string) =>
  text.replace(BOX, (_whole, box: string) => (box === " " ? "☐ " : "☑ "));

function blocksIn(lines: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  /** The lines from here on that `test` takes. */
  const take = (test: (line: string) => boolean) => {
    const from = at;
    while (at < lines.length && test(lines[at] ?? "")) at += 1;
    return lines.slice(from, at);
  };
  const joined = (some: readonly string[]) => some.map((line) => line.trim()).join(" ");

  while (at < lines.length) {
    const line = lines[at] ?? "";
    const fence = FENCE.exec(line)?.[1];
    const item = RULED.test(line) ? null : ITEM.exec(line);
    if (isBlank(line) || RULED.test(line)) at += 1;
    else if (fence) {
      at += 1;
      const inside = take((one) => !one.trimStart().startsWith(fence));
      at += 1;
      blocks.push({ kind: "code", text: inside.join("\n") });
    } else if (HEADING.test(line)) {
      blocks.push({ kind: "heading", words: wordsOf(HEADING.exec(line)?.[1] ?? "") });
      at += 1;
    } else if (line.startsWith("|")) {
      blocks.push({ kind: "code", text: take((one) => one.startsWith("|")).join("\n") });
    } else if (item) {
      const outer = item[1]?.length ?? 0;
      at += 1;
      // Everything further in than its sign belongs to the item, over empty lines too. A line at the
      // edge goes on with it only right below.
      let isBelow = false;
      const below = take((one) => {
        isBelow ||= isBlank(one);
        return isBlank(one) || indentOf(one) > outer || (!isBelow && !begins(one));
      });
      const own = below.findIndex(begins);
      const first = own < 0 ? below : below.slice(0, own);
      const text = joined([task(line.slice(item[0].length)), ...first]).trim();
      const entry = { words: wordsOf(text), blocks: own < 0 ? [] : blocksIn(below.slice(own)) };
      const last = blocks.at(-1);
      const number = item[2] === undefined ? null : Number(item[2]);
      if (last?.kind === "list" && (last.first === null) === (number === null))
        last.items.push(entry);
      else blocks.push({ kind: "list", first: number, items: [entry] });
    } else {
      at += 1;
      const quote = (one: string) => one.replace(/^\s*>\s?/, "");
      const text = joined([line, ...take((one) => !begins(one))].map(quote));
      if (text !== "") blocks.push({ kind: "text", words: wordsOf(text) });
    }
  }
  return blocks;
}

export const blocksOf = (text: string): Block[] => blocksIn(text.split(/\r?\n/));
