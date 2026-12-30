// A TOML reader that validates a file and keeps where each table lies, and the splices Connect
// makes with it (docs/extension.md section 4.14): LEMON appends or replaces its own table and
// leaves every other byte as it was.
import { SpliceError } from "./jsonc.ts";
import { deepEqual, isObject, lineAt, newlineOf, withoutBom } from "./text.ts";

export interface TomlTable {
  path: string[];
  array: boolean;
  /** The start of the header line (0 for the root table). */
  start: number;
  /** The end of the table's last key line, including its line break. */
  contentEnd: number;
  /** Where the next table starts, or the end of the text. */
  limit: number;
  values: Record<string, unknown>;
}

export interface TomlDoc {
  tables: TomlTable[];
  /** Every key path of the file, from the root. */
  keys: string[][];
}

class Fail extends Error {}

const DATE = /\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d:\d\d(?:\.\d+)?(?:[Zz]|[+-]\d\d:\d\d)?)?/y;
const TIME = /\d\d:\d\d:\d\d(?:\.\d+)?/y;
const NUMBER =
  /[+-]?(?:0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|inf|nan)/y;

class Reader {
  pos = 0;
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }

  fail(): never {
    throw new Fail();
  }

  peek(offset = 0): string {
    return this.text[this.pos + offset] ?? "";
  }

  blanks(): void {
    while (this.peek() === " " || this.peek() === "\t") this.pos++;
  }

  comment(): void {
    if (this.peek() !== "#") return;
    while (this.pos < this.text.length && this.peek() !== "\n") {
      const c = this.peek();
      if ((c < " " && c !== "\t" && c !== "\r") || c === "\u007f") this.fail();
      this.pos++;
    }
  }

  /** The end of a statement: blanks, a comment, then a line break or the end of the text. */
  endOfLine(): void {
    this.blanks();
    this.comment();
    if (this.pos >= this.text.length) return;
    if (this.peek() === "\r" && this.peek(1) === "\n") this.pos++;
    if (this.peek() !== "\n") this.fail();
    this.pos++;
  }

  keyPart(): string {
    const c = this.peek();
    if (c === '"') return this.basicString();
    if (c === "'") return this.literalString();
    const bare = /[A-Za-z0-9_-]+/y;
    bare.lastIndex = this.pos;
    const m = bare.exec(this.text);
    if (!m) return this.fail();
    this.pos += m[0].length;
    return m[0];
  }

  key(): string[] {
    const parts = [this.keyPart()];
    for (;;) {
      this.blanks();
      if (this.peek() !== ".") return parts;
      this.pos++;
      this.blanks();
      parts.push(this.keyPart());
    }
  }

  escape(): string {
    const c = this.peek();
    this.pos++;
    const simple: Record<string, string> = {
      b: "\b",
      t: "\t",
      n: "\n",
      f: "\f",
      r: "\r",
      '"': '"',
      "\\": "\\",
    };
    if (c in simple) return simple[c] as string;
    const digits = c === "u" ? 4 : c === "U" ? 8 : 0;
    if (!digits) return this.fail();
    const hex = this.text.slice(this.pos, this.pos + digits);
    if (!new RegExp(`^[0-9A-Fa-f]{${digits}}$`).test(hex)) this.fail();
    this.pos += digits;
    const code = parseInt(hex, 16);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) this.fail();
    return String.fromCodePoint(code);
  }

  basicString(): string {
    this.pos++;
    let out = "";
    for (;;) {
      const c = this.peek();
      if (c === "" || c === "\n" || c === "\r") this.fail();
      this.pos++;
      if (c === '"') return out;
      if (c === "\\") out += this.escape();
      else {
        if ((c < " " && c !== "\t") || c === "\u007f") this.fail();
        out += c;
      }
    }
  }

  literalString(): string {
    const end = this.text.indexOf("'", this.pos + 1);
    if (end < 0) this.fail();
    const body = this.text.slice(this.pos + 1, end);
    if (/[\n\r\u0000-\u0008\u000a-\u001f\u007f]/.test(body)) this.fail();
    this.pos = end + 1;
    return body;
  }

  multiline(quote: '"' | "'"): string {
    const fence = quote.repeat(3);
    this.pos += 3;
    if (this.peek() === "\r" && this.peek(1) === "\n") this.pos += 2;
    else if (this.peek() === "\n") this.pos++;
    let out = "";
    for (;;) {
      if (this.pos >= this.text.length) this.fail();
      if (this.text.startsWith(fence, this.pos)) {
        // Up to two more quotes belong to the string.
        let extra = 0;
        while (extra < 2 && this.text[this.pos + 3 + extra] === quote) extra++;
        out += quote.repeat(extra);
        this.pos += 3 + extra;
        return out;
      }
      const c = this.peek();
      this.pos++;
      if (quote === '"' && c === "\\") {
        if (/[ \t\r\n]/.test(this.peek())) {
          const m = /[ \t]*\r?\n\s*/y;
          m.lastIndex = this.pos;
          const found = m.exec(this.text);
          if (!found) this.fail();
          this.pos += found[0].length;
        } else out += this.escape();
      } else {
        if ((c < " " && c !== "\t" && c !== "\n" && c !== "\r") || c === "\u007f") this.fail();
        out += c;
      }
    }
  }

  value(): unknown {
    const c = this.peek();
    if (c === '"') {
      return this.text.startsWith('"""', this.pos) ? this.multiline('"') : this.basicString();
    }
    if (c === "'") {
      return this.text.startsWith("'''", this.pos) ? this.multiline("'") : this.literalString();
    }
    if (c === "[") return this.array();
    if (c === "{") return this.inline();
    for (const [word, value] of [
      ["true", true],
      ["false", false],
    ] as const) {
      if (this.text.startsWith(word, this.pos)) {
        this.pos += word.length;
        return value;
      }
    }
    for (const pattern of [DATE, TIME]) {
      pattern.lastIndex = this.pos;
      const m = pattern.exec(this.text);
      if (m) {
        this.pos += m[0].length;
        return { datetime: m[0] };
      }
    }
    NUMBER.lastIndex = this.pos;
    const m = NUMBER.exec(this.text);
    if (!m) return this.fail();
    this.pos += m[0].length;
    const after = this.peek();
    if (after !== "" && !/[\s,\]}#]/.test(after)) this.fail();
    const clean = m[0].replace(/_/g, "");
    return /^[+-]?(?:0[xob]|inf|nan)/.test(clean) || /[.eE]/.test(clean)
      ? { number: clean }
      : Number(clean);
  }

  gap(): void {
    for (;;) {
      this.blanks();
      this.comment();
      if (this.peek() === "\r" && this.peek(1) === "\n") this.pos++;
      if (this.peek() === "\n") this.pos++;
      else return;
    }
  }

  array(): unknown[] {
    this.pos++;
    const out: unknown[] = [];
    for (;;) {
      this.gap();
      if (this.peek() === "]") {
        this.pos++;
        return out;
      }
      out.push(this.value());
      this.gap();
      if (this.peek() === ",") this.pos++;
      else if (this.peek() !== "]") this.fail();
    }
  }

  inline(): Record<string, unknown> {
    this.pos++;
    const out: Record<string, unknown> = {};
    this.blanks();
    if (this.peek() === "}") {
      this.pos++;
      return out;
    }
    for (;;) {
      this.blanks();
      const key = this.key();
      this.blanks();
      if (this.peek() !== "=") this.fail();
      this.pos++;
      this.blanks();
      assign(out, key, this.value());
      this.blanks();
      if (this.peek() === ",") {
        this.pos++;
        continue;
      }
      if (this.peek() !== "}") this.fail();
      this.pos++;
      return out;
    }
  }
}

function assign(into: Record<string, unknown>, key: string[], value: unknown): void {
  let at = into;
  for (const part of key.slice(0, -1)) {
    const next = at[part];
    if (next === undefined) at = at[part] = {} as Record<string, unknown>;
    else if (typeof next === "object" && next !== null && !Array.isArray(next)) {
      at = next as Record<string, unknown>;
    } else throw new Fail();
  }
  const last = key[key.length - 1] as string;
  if (last in at) throw new Fail();
  at[last] = value;
}

/** The tables of a TOML text, or where the reader stopped because it is not valid TOML. */
function read(source: string): TomlDoc | { stop: number } {
  const text = withoutBom(source);
  const offset = source.length - text.length;
  const r = new Reader(text);
  const tables: TomlTable[] = [
    { path: [], array: false, start: 0, contentEnd: 0, limit: 0, values: {} },
  ];
  const keys: string[][] = [];
  const headers = new Set<string>();
  const defined = new Set<string>();
  let lineStart = 0;
  /** A table or a key that is there already is seen when its line was read. */
  const twice = (): never => {
    r.pos = lineStart;
    return r.fail();
  };
  try {
    for (;;) {
      r.gap();
      if (r.pos >= text.length) break;
      lineStart = r.pos;
      const current = tables[tables.length - 1] as TomlTable;
      if (r.peek() === "[") {
        const array = r.peek(1) === "[";
        r.pos += array ? 2 : 1;
        r.blanks();
        const path = r.key();
        r.blanks();
        if (r.peek() !== "]" || (array && r.peek(1) !== "]")) r.fail();
        r.pos += array ? 2 : 1;
        r.endOfLine();
        const id = JSON.stringify(path);
        if (array) {
          // A new element of an array of tables starts with no keys.
          const scope = id.slice(0, -1);
          for (const key of [...defined]) if (key.startsWith(scope + ",")) defined.delete(key);
        }
        if (!array && headers.has(id)) twice();
        if (array && headers.has("!" + id)) twice();
        headers.add(array ? id + "[]" : id);
        if (!array) headers.add("!" + id);
        const table: TomlTable = {
          path,
          array,
          start: lineStart + offset,
          contentEnd: r.pos + offset,
          limit: 0,
          values: {},
        };
        current.limit = lineStart + offset;
        tables.push(table);
      } else {
        const key = r.key();
        r.blanks();
        if (r.peek() !== "=") r.fail();
        r.pos++;
        r.blanks();
        const value = r.value();
        r.endOfLine();
        const full = JSON.stringify([...current.path, ...key]);
        if (defined.has(full)) twice();
        defined.add(full);
        const end = r.pos;
        r.pos = lineStart;
        assign(current.values, key, value);
        r.pos = end;
        keys.push([...current.path, ...key]);
        current.contentEnd = r.pos + offset;
      }
    }
  } catch (error) {
    if (error instanceof Fail) return { stop: r.pos + offset };
    throw error;
  }
  (tables[tables.length - 1] as TomlTable).limit = source.length;
  return { tables, keys };
}

/** The tables of a TOML text, or null when it is not valid TOML. */
export function parseToml(source: string): TomlDoc | null {
  const doc = read(source);
  return "stop" in doc ? null : doc;
}

/** The line, counted from 1, in which `source` stops being TOML. Undefined when all of it is. */
export function tomlStop(source: string): number | undefined {
  const doc = read(source);
  return "stop" in doc ? lineAt(source, doc.stop) : undefined;
}

export function findTable(doc: TomlDoc, path: string[]): TomlTable | undefined {
  return doc.tables.find((t) => !t.array && deepEqual(t.path, path));
}

/** The value at `path`, whichever tables, dotted keys or inline tables hold its parts. */
export function tomlAt(doc: TomlDoc, path: string[]): unknown {
  let found: unknown;
  for (const table of doc.tables) {
    if (table.array) continue;
    const inside = path.slice(0, table.path.length);
    if (!deepEqual(inside, table.path.slice(0, path.length))) continue;
    let value: unknown = table.values;
    if (table.path.length <= path.length)
      for (const key of path.slice(table.path.length))
        value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
    else
      value = table.path.slice(path.length).reduceRight((v: unknown, key) => ({ [key]: v }), value);
    if (value === undefined) continue;
    found = isObject(found) && isObject(value) ? { ...found, ...value } : value;
  }
  return found;
}

const tomlString = (text: string) => JSON.stringify(text);

/** A value as TOML text: strings, whole numbers and lists of those. */
export function tomlValue(value: unknown): string {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(", ")}]`;
  throw new SpliceError("This value cannot be written as TOML.");
}

/** The note above a table LEMON adds. */
export const TOML_NOTE = "# Added by LEMON. Disconnect Codex in LEMON to remove it.";

const headerName = (path: string[]) =>
  path.map((p) => (/^[A-Za-z0-9_-]+$/.test(p) ? p : tomlString(p))).join(".");

function tableText(path: string[], values: Record<string, unknown>, nl: string): string {
  const lines = [`[${headerName(path)}]`];
  for (const [key, value] of Object.entries(values)) lines.push(`${key} = ${tomlValue(value)}`);
  return lines.join(nl) + nl;
}

/** Where the span of a table and its LEMON note starts: the note line above its header. */
function spanStart(text: string, table: TomlTable): number {
  const before = text.slice(0, table.start);
  const lines = before.split("\n");
  // `before` ends with a line break, so its last element is empty.
  const above = lines[lines.length - 2];
  if (above !== undefined && above.replace(/\r$/, "") === TOML_NOTE) {
    return table.start - above.length - 1;
  }
  return table.start;
}

export interface TableEdit {
  text: string;
  /** The text of the table that was replaced, undefined when the table was new. */
  before: string | undefined;
  changed: boolean;
}

/**
 * Makes `[path]` hold exactly `values`: replaces the table when it exists with other values,
 * appends it after one blank line and the LEMON note when it does not. Throws `SpliceError` when
 * the file defines the table in another way (dotted keys) and returns null when it is not TOML.
 */
export function setTable(
  text: string,
  path: string[],
  values: Record<string, unknown>,
): TableEdit | null {
  const doc = parseToml(text);
  if (!doc) return null;
  const nl = newlineOf(text);
  const existing = findTable(doc, path);
  const dotted = doc.keys.some(
    (key) => key.length >= path.length && path.every((p, i) => key[i] === p) && !existing,
  );
  if (dotted) throw new SpliceError("The file defines this table another way.");
  if (existing) {
    const same = Object.entries(values).every(([k, v]) => deepEqual(existing.values[k], v));
    if (same && Object.keys(existing.values).length === Object.keys(values).length) {
      return { text, before: undefined, changed: false };
    }
    const from = existing.start;
    const to = existing.contentEnd;
    return {
      text: text.slice(0, from) + tableText(path, values, nl) + text.slice(to),
      before: text.slice(spanStart(text, existing), to),
      changed: true,
    };
  }
  let head = text;
  if (head.length > 0) {
    if (!head.endsWith("\n")) head += nl;
    if (!/\n\r?\n$/.test(head)) head += nl;
  }
  return {
    text: head + TOML_NOTE + nl + tableText(path, values, nl),
    before: undefined,
    changed: true,
  };
}

/**
 * Removes `[path]` (and the LEMON note above it, and the blank line before the note), or puts
 * `restore` back in its place. Returns the text unchanged when the table is not there.
 */
export function removeTable(text: string, path: string[], restore?: string): string {
  const doc = parseToml(text);
  const table = doc && findTable(doc, path);
  if (!table) return text;
  if (restore !== undefined) {
    return text.slice(0, spanStart(text, table)) + restore + text.slice(table.contentEnd);
  }
  let from = spanStart(text, table);
  // One blank line before the note went with the table.
  const blank = /\r?\n(\r?\n)$/.exec(text.slice(0, from));
  if (blank) from -= blank[1]?.length ?? 0;
  return text.slice(0, from) + text.slice(table.contentEnd);
}

/** Removes every table that `gone` names, each with one blank line before it. */
export function removeTables(text: string, gone: (table: TomlTable) => boolean): string {
  let left = text;
  for (;;) {
    const table = parseToml(left)?.tables.findLast(gone);
    if (!table) return left;
    const blank = /\r?\n(\r?\n)$/.exec(left.slice(0, table.start));
    const from = table.start - (blank?.[1]?.length ?? 0);
    left = left.slice(0, from) + left.slice(table.contentEnd);
  }
}

/** Removes every table below `[path]`, such as the choices Codex keeps for the tools of a server. */
export const removeTablesUnder = (text: string, path: string[]): string =>
  removeTables(
    text,
    (table) => table.path.length > path.length && path.every((part, i) => table.path[i] === part),
  );
