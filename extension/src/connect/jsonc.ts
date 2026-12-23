// A JSON reader that keeps the offset of every value, and the text splices Connect makes with it
// (docs/extension.md section 4.14): only the text of the members LEMON owns changes, every other
// byte stays. Comments are read when asked for (`settings.local.json` is JSON with comments).
import { deepEqual, indentOf, isObject, newlineOf } from "./text";

export type Key = string | number;

export interface Node {
  kind: "object" | "array" | "string" | "number" | "literal";
  start: number;
  end: number;
  value?: unknown;
  members?: Member[];
  items?: Node[];
}

export interface Member {
  key: string;
  /** The start of the key's quote. */
  start: number;
  end: number;
  value: Node;
}

class Reader {
  pos = 0;
  constructor(
    readonly text: string,
    readonly comments: boolean,
  ) {
    if (text.charCodeAt(0) === 0xfeff) this.pos = 1;
  }

  fail(): never {
    throw new SyntaxError("invalid JSON");
  }

  skip(): void {
    for (;;) {
      const c = this.text[this.pos];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") {
        this.pos++;
      } else if (this.comments && c === "/" && this.text[this.pos + 1] === "/") {
        const end = this.text.indexOf("\n", this.pos);
        this.pos = end < 0 ? this.text.length : end + 1;
      } else if (this.comments && c === "/" && this.text[this.pos + 1] === "*") {
        const end = this.text.indexOf("*/", this.pos + 2);
        if (end < 0) this.fail();
        this.pos = end + 2;
      } else return;
    }
  }

  string(): { value: string; end: number } {
    const start = this.pos;
    if (this.text[start] !== '"') this.fail();
    let i = start + 1;
    for (;;) {
      const c = this.text[i];
      if (c === undefined || c < " ") this.fail();
      if (c === "\\") i += 2;
      else if (c === '"') break;
      else i++;
    }
    this.pos = i + 1;
    try {
      return { value: JSON.parse(this.text.slice(start, i + 1)) as string, end: i + 1 };
    } catch {
      return this.fail();
    }
  }

  value(): Node {
    this.skip();
    const start = this.pos;
    const c = this.text[start];
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"') {
      const s = this.string();
      return { kind: "string", start, end: s.end, value: s.value };
    }
    const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    number.lastIndex = start;
    const n = number.exec(this.text);
    if (n) {
      this.pos = start + n[0].length;
      return { kind: "number", start, end: this.pos, value: Number(n[0]) };
    }
    for (const [word, value] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (this.text.startsWith(word, start)) {
        this.pos = start + word.length;
        return { kind: "literal", start, end: this.pos, value };
      }
    }
    return this.fail();
  }

  object(): Node {
    const start = this.pos++;
    const members: Member[] = [];
    this.skip();
    if (this.text[this.pos] === "}") {
      this.pos++;
      return { kind: "object", start, end: this.pos, members };
    }
    for (;;) {
      this.skip();
      const keyStart = this.pos;
      const key = this.string().value;
      this.skip();
      if (this.text[this.pos++] !== ":") this.fail();
      const value = this.value();
      members.push({ key, start: keyStart, end: value.end, value });
      this.skip();
      const c = this.text[this.pos++];
      if (c === "}") break;
      if (c !== ",") this.fail();
      if (this.comments) {
        this.skip();
        if (this.text[this.pos] === "}") {
          this.pos++;
          break;
        }
      }
    }
    return { kind: "object", start, end: this.pos, members };
  }

  array(): Node {
    const start = this.pos++;
    const items: Node[] = [];
    this.skip();
    if (this.text[this.pos] === "]") {
      this.pos++;
      return { kind: "array", start, end: this.pos, items };
    }
    for (;;) {
      items.push(this.value());
      this.skip();
      const c = this.text[this.pos++];
      if (c === "]") break;
      if (c !== ",") this.fail();
      if (this.comments) {
        this.skip();
        if (this.text[this.pos] === "]") {
          this.pos++;
          break;
        }
      }
    }
    return { kind: "array", start, end: this.pos, items };
  }
}

/** The tree of `text`, or null when it is not valid JSON (or JSON with comments). */
export function parseTree(text: string, comments: boolean): Node | null {
  try {
    const reader = new Reader(text, comments);
    const root = reader.value();
    reader.skip();
    return reader.pos === text.length ? root : null;
  } catch {
    return null;
  }
}

export function valueOf(node: Node): unknown {
  if (node.kind === "object") {
    const out: Record<string, unknown> = {};
    for (const m of node.members ?? []) out[m.key] = valueOf(m.value);
    return out;
  }
  if (node.kind === "array") return (node.items ?? []).map(valueOf);
  return node.value;
}

/** The pointer of RFC 6901 for a path of keys. */
export const pointerOf = (path: readonly Key[]): string =>
  path.map((k) => "/" + String(k).replace(/~/g, "~0").replace(/\//g, "~1")).join("");

/** The path a pointer names. */
export function pathOfPointer(pointer: string): string[] {
  if (pointer === "") return [];
  return pointer
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** An error that says why a splice cannot be made; Connect refuses the file with it. */
export class SpliceError extends Error {}

export class JsonText {
  readonly nl: "\n" | "\r\n";
  readonly unit: string;

  private constructor(
    public text: string,
    private root: Node,
    private readonly comments: boolean,
  ) {
    this.nl = newlineOf(text);
    this.unit = indentOf(text);
  }

  /** A document with a JSON object at its root, or null when `text` is not one. */
  static open(text: string, comments: boolean): JsonText | null {
    const root = parseTree(text, comments);
    return root?.kind === "object" ? new JsonText(text, root, comments) : null;
  }

  get value(): unknown {
    return valueOf(this.root);
  }

  private reparse(): void {
    const root = parseTree(this.text, this.comments);
    if (root === null) throw new SpliceError("The edit produced invalid JSON.");
    this.root = root;
  }

  private splice(start: number, end: number, insert: string): void {
    this.text = this.text.slice(0, start) + insert + this.text.slice(end);
    this.reparse();
  }

  find(path: readonly Key[]): Node | undefined {
    let node: Node | undefined = this.root;
    for (const key of path) {
      if (node?.kind === "object") {
        node = [...(node.members ?? [])].reverse().find((m) => m.key === String(key))?.value;
      } else if (node?.kind === "array" && typeof key === "number") {
        node = node.items?.[key];
      } else return undefined;
    }
    return node;
  }

  /** The keys of a pointer's segments: a segment is an index where the value on the way is a list. */
  resolve(segments: readonly string[]): Key[] {
    const out: Key[] = [];
    let node: Node | undefined = this.root;
    for (const segment of segments) {
      if (node?.kind === "array") {
        out.push(Number(segment));
        node = node.items?.[Number(segment)];
      } else {
        out.push(segment);
        node = [...(node?.members ?? [])].reverse().find((m) => m.key === segment)?.value;
      }
    }
    return out;
  }

  get(path: readonly Key[]): unknown {
    const node = this.find(path);
    return node === undefined ? undefined : valueOf(node);
  }

  has(path: readonly Key[]): boolean {
    return this.find(path) !== undefined;
  }

  // ----- layout ---------------------------------------------------------------------------

  private lineStart(pos: number): number {
    return this.text.lastIndexOf("\n", pos - 1) + 1;
  }

  private lineIndent(pos: number): string {
    const start = this.lineStart(pos);
    return /^[ \t]*/.exec(this.text.slice(start, pos))?.[0] ?? "";
  }

  /** `value` as text whose later lines are indented by `indent` more. */
  private render(value: unknown, indent: string, compact: boolean): string {
    if (compact) return JSON.stringify(value);
    return JSON.stringify(value, null, this.unit.slice(0, 10))
      .split("\n")
      .join(this.nl + indent);
  }

  private commaAfter(pos: number): number {
    const reader = new Reader(this.text, this.comments);
    reader.pos = pos;
    try {
      reader.skip();
    } catch {
      return -1;
    }
    return this.text[reader.pos] === "," ? reader.pos : -1;
  }

  /** Adds an entry (`text` is the member or element text) at the end of an object or array. */
  private insertEntry(
    container: Node,
    entries: { start: number; end: number }[],
    entry: (indent: string, compact: boolean) => string,
  ): void {
    const base = this.lineIndent(container.start);
    const last = entries[entries.length - 1];
    if (!last) {
      const inner = this.text.slice(container.start + 1, container.end - 1);
      const open = this.text[container.start] ?? "";
      const close = this.text[container.end - 1] ?? "";
      const indent = base + this.unit;
      if (inner.trim() === "") {
        this.splice(
          container.start,
          container.end,
          open + this.nl + indent + entry(indent, false) + this.nl + base + close,
        );
      } else {
        this.splice(
          container.start + 1,
          container.start + 1,
          this.nl + indent + entry(indent, false),
        );
      }
      return;
    }
    const first = entries[0] as { start: number };
    const multi = this.text.slice(container.start, first.start).includes("\n");
    const comma = this.commaAfter(last.end);
    if (multi) {
      const indent = this.lineIndent(first.start);
      if (comma >= 0) {
        this.splice(comma + 1, comma + 1, this.nl + indent + entry(indent, false) + ",");
      } else {
        this.splice(last.end, last.end, "," + this.nl + indent + entry(indent, false));
      }
    } else if (comma >= 0) {
      this.splice(comma + 1, comma + 1, " " + entry("", true) + ",");
    } else {
      this.splice(last.end, last.end, ", " + entry("", true));
    }
  }

  private removeEntry(
    container: Node,
    entries: { start: number; end: number }[],
    index: number,
  ): void {
    const e = entries[index];
    if (!e) return;
    if (entries.length === 1) {
      const comma = this.commaAfter(e.end);
      const end = comma >= 0 ? comma + 1 : e.end;
      const rest =
        this.text.slice(container.start + 1, e.start) + this.text.slice(end, container.end - 1);
      if (rest.trim() === "") this.splice(container.start + 1, container.end - 1, "");
      else this.splice(e.start, end, "");
    } else if (index < entries.length - 1) {
      this.splice(e.start, (entries[index + 1] as { start: number }).start, "");
    } else {
      this.splice((entries[index - 1] as { end: number }).end, e.end, "");
    }
  }

  // ----- operations -----------------------------------------------------------------------

  /**
   * Sets the member at `path` to `value`, creating the objects on the way. Returns the previous
   * value (undefined when absent) and the paths of the objects it created, outermost first.
   */
  set(path: string[], value: unknown): { before: unknown; created: string[][] } {
    const created: string[][] = [];
    let node: Node = this.root;
    let depth = 0;
    for (; depth < path.length; depth++) {
      if (node.kind !== "object") throw new SpliceError("A value on the way is not an object.");
      const key = path[depth] as string;
      const member = [...(node.members ?? [])].reverse().find((m) => m.key === key);
      if (!member) break;
      node = member.value;
    }
    if (depth === path.length) {
      const before = valueOf(node);
      if (!deepEqual(before, value)) {
        const parent = this.find(path.slice(0, -1)) as Node;
        const member = [...(parent.members ?? [])]
          .reverse()
          .find((m) => m.key === path[path.length - 1]);
        this.splice(
          node.start,
          node.end,
          this.render(value, this.lineIndent((member as Member).start), false),
        );
      }
      return { before, created };
    }
    if (node.kind !== "object") throw new SpliceError("A value on the way is not an object.");
    const key = path[depth] as string;
    const nested = path.slice(depth + 1).reduceRight<unknown>((v, k) => ({ [k]: v }), value);
    for (let i = depth + 1; i < path.length; i++) created.push(path.slice(0, i));
    this.insertEntry(node, node.members ?? [], (indent, compact) => {
      return `${JSON.stringify(key)}: ${this.render(nested, indent, compact)}`;
    });
    return { before: undefined, created };
  }

  /** Appends `element` to the array at `path`, creating the array and the objects on the way. */
  append(path: string[], element: unknown): { created: string[][] } {
    const found = this.find(path);
    if (found === undefined) return this.set(path, [element]);
    if (found.kind !== "array") throw new SpliceError("The value is not a list.");
    this.insertEntry(found, found.items ?? [], (indent, compact) =>
      this.render(element, indent, compact),
    );
    return { created: [] };
  }

  /** Replaces the value at `path` (a member or an array element). */
  replace(path: Key[], value: unknown): void {
    const node = this.find(path);
    if (!node) throw new SpliceError("Nothing is there to replace.");
    this.splice(node.start, node.end, this.render(value, this.lineIndent(node.start), false));
  }

  /** Removes the member or array element at `path`. */
  remove(path: Key[]): void {
    const parent = this.find(path.slice(0, -1));
    const key = path[path.length - 1];
    if (!parent || key === undefined) return;
    if (parent.kind === "object") {
      const members = parent.members ?? [];
      const at = members.map((m) => m.key).lastIndexOf(String(key));
      if (at >= 0) this.removeEntry(parent, members, at);
    } else if (parent.kind === "array" && typeof key === "number" && parent.items?.[key]) {
      this.removeEntry(parent, parent.items, key);
    }
  }

  /** Removes the object at `path` when it has no member left. */
  removeIfEmpty(path: Key[]): boolean {
    const node = this.find(path);
    if (!node || (node.kind === "object" && (node.members?.length ?? 0) > 0)) return false;
    if (node.kind === "array" && (node.items?.length ?? 0) > 0) return false;
    if (node.kind !== "object" && node.kind !== "array") return false;
    this.remove(path);
    return true;
  }
}

export { isObject };
