// The file kinds Connect edits (docs/extension.md section 4.14), each as a `FileSpec`: a JSON or
// JSON-with-comments file, a TOML table, a whole file LEMON owns, a line of a file and a block of
// a file. Every edit is a text splice that records its members, so Disconnect can take it back.
import { JsonText, SpliceError, pathOfPointer, pointerOf, type Key } from "./jsonc";
import type { FileSpec, Item, MemberRecord } from "./restore";
import { BLOCK_END, BLOCK_START } from "./skills";
import { deepEqual, isObject, newlineOf, withoutBom } from "./text";
import { findTable, parseToml, removeTable, setTable } from "./toml";

/** A member of an object LEMON sets to a value. */
export interface MemberEdit {
  kind: "member";
  path: string[];
  value: unknown;
  /** A key of `connect.reason.*`. */
  reason: string;
  /** Whether a value found there is LEMON's (for removal without a record). */
  owned: (value: unknown) => boolean;
}

/** An element of an array LEMON owns: the array holds at most one, `desired`. */
export interface ElementsEdit {
  kind: "elements";
  path: string[];
  desired: unknown;
  /** `undefined` when the element is entirely LEMON's, the element without LEMON's part, else the element. */
  strip: (element: unknown) => unknown;
  reason: string;
  /** Remove emptied arrays and objects from this path length on (when sweeping). */
  prune?: number;
}

/** A member an earlier Connect wrote where no agent reads it: Connect and Disconnect remove it. */
export interface GoneEdit {
  kind: "gone";
  path: string[];
  owned: (value: unknown) => boolean;
}

export type JsonEdit = MemberEdit | ElementsEdit | GoneEdit;

/** Removes a member that is LEMON's, and the objects around it that this leaves empty. */
function removeOwned(doc: JsonText, { path, owned }: MemberEdit | GoneEdit): void {
  const current = doc.get(path);
  if (current === undefined || !owned(current)) return;
  doc.remove(path);
  for (let n = path.length - 1; n >= 1; n--) {
    if (!doc.removeIfEmpty(path.slice(0, n))) break;
  }
}

const unchanged = (before: unknown, after: unknown) => deepEqual(before, after);

function fresh(text: string | null): boolean {
  return text === null || withoutBom(text).trim() === "";
}

function apply(doc: JsonText, edits: JsonEdit[]): MemberRecord[] {
  const members: MemberRecord[] = [];
  for (const edit of edits) {
    if (edit.kind === "gone") {
      removeOwned(doc, edit);
      continue;
    }
    if (edit.kind === "member") {
      const { before, created } = doc.set(edit.path, edit.value);
      if (before !== undefined && unchanged(before, edit.value)) continue;
      for (const p of created) members.push({ at: pointerOf(p) });
      members.push(
        before === undefined ? { at: pointerOf(edit.path) } : { at: pointerOf(edit.path), before },
      );
      continue;
    }
    const current = doc.get(edit.path);
    if (current === undefined) {
      const { created } = doc.append(edit.path, edit.desired);
      for (const p of created) members.push({ at: pointerOf(p) });
      members.push(
        { at: pointerOf(edit.path) },
        { at: pointerOf(edit.path), element: edit.desired },
      );
      continue;
    }
    if (!Array.isArray(current)) throw new SpliceError("A list is expected.");
    const ops: { index: number; value?: unknown }[] = [];
    let placed = false;
    let added = false;
    current.forEach((element, index) => {
      const stripped = edit.strip(element);
      if (stripped === undefined) {
        if (!placed) {
          placed = true;
          if (!deepEqual(element, edit.desired)) {
            ops.push({ index, value: edit.desired });
            added = true;
          }
        } else ops.push({ index });
      } else if (!deepEqual(stripped, element)) {
        ops.push({ index, value: stripped });
      }
    });
    for (const op of ops.sort((a, b) => b.index - a.index)) {
      const at: Key[] = [...edit.path, op.index];
      if ("value" in op) doc.replace(at, op.value);
      else doc.remove(at);
    }
    if (!placed) {
      doc.append(edit.path, edit.desired);
      added = true;
    }
    if (added) members.push({ at: pointerOf(edit.path), element: edit.desired });
  }
  return members;
}

function undoJson(doc: JsonText, members: MemberRecord[]): void {
  // 1. the elements LEMON added
  for (const m of members) {
    if (!("element" in m)) continue;
    const path = doc.resolve(pathOfPointer(m.at));
    const list = doc.get(path);
    if (!Array.isArray(list)) continue;
    for (let i = list.length - 1; i >= 0; i--) {
      if (deepEqual(list[i], m.element)) {
        doc.remove([...path, i]);
        break;
      }
    }
  }
  // 2. the members that held a value before
  for (const m of members) {
    if (!("before" in m) || "element" in m) continue;
    const segments = pathOfPointer(m.at);
    if (doc.has(doc.resolve(segments))) doc.replace(doc.resolve(segments), m.before);
    else doc.set(segments, m.before);
  }
  // 3. the members that were absent: LEMON's own value goes, a container goes when it is empty
  const absent = members.filter((m) => !("before" in m) && !("element" in m));
  const depth = (m: MemberRecord) => pathOfPointer(m.at).length;
  for (const m of [...absent].sort((a, b) => depth(b) - depth(a))) {
    const path = doc.resolve(pathOfPointer(m.at));
    if (!doc.has(path)) continue;
    const container = members.some(
      (o) => o !== m && (o.at.startsWith(m.at + "/") || (o.at === m.at && "element" in o)),
    );
    if (container) doc.removeIfEmpty(path);
    else doc.remove(path);
  }
}

/** Every container on the way to an edit holds an object, and its list holds a list. */
function checkShape(doc: JsonText, edit: JsonEdit): void {
  for (let n = 1; n < edit.path.length; n++) {
    const value = doc.get(edit.path.slice(0, n));
    if (value !== undefined && !isObject(value))
      throw new SpliceError("A value on the way is not an object.");
  }
  if (edit.kind === "elements") {
    const value = doc.get(edit.path);
    if (value !== undefined && !Array.isArray(value)) throw new SpliceError("A list is expected.");
  }
}

function sweepJson(doc: JsonText, edits: JsonEdit[]): void {
  for (const edit of edits) checkShape(doc, edit);
  for (const edit of edits) {
    if (edit.kind !== "elements") {
      removeOwned(doc, edit);
      continue;
    }
    const current = doc.get(edit.path);
    if (!Array.isArray(current)) continue;
    let touched = false;
    for (let i = current.length - 1; i >= 0; i--) {
      const stripped = edit.strip(current[i]);
      if (stripped === undefined) {
        doc.remove([...edit.path, i]);
        touched = true;
      } else if (!deepEqual(stripped, current[i])) {
        doc.replace([...edit.path, i], stripped);
        touched = true;
      }
    }
    const prune = edit.prune;
    if (touched && prune !== undefined) {
      for (let n = edit.path.length; n >= prune; n--) {
        if (!doc.removeIfEmpty(edit.path.slice(0, n))) break;
      }
    }
  }
}

function inspectJson(doc: JsonText, edits: JsonEdit[], file: string): Item[] {
  return edits.flatMap((edit): Item[] => {
    if (edit.kind === "gone") return [];
    const base = { reason: edit.reason, file };
    if (edit.kind === "member") {
      const current = doc.get(edit.path);
      if (current === undefined) return [{ ...base, state: "absent" }];
      return [{ ...base, state: deepEqual(current, edit.value) ? "ok" : "differs" }];
    }
    const current = doc.get(edit.path);
    const list = Array.isArray(current) ? current : [];
    const ours = list.filter((e) => !deepEqual(edit.strip(e), e));
    if (ours.length === 0) return [{ ...base, state: "absent" }];
    const exact = ours.length === 1 && deepEqual(ours[0], edit.desired);
    return [{ ...base, state: exact ? "ok" : "differs" }];
  });
}

export interface JsonSpecOptions {
  path: string;
  name: string;
  /** Whether comments and trailing commas are allowed (`settings.local.json`). */
  comments: boolean;
  /** Only its owner may read the file when Connect creates it. */
  secret?: boolean;
  /** The edits, given the file as it is now (a new file is `{}`). */
  edits: (doc: JsonText) => JsonEdit[];
}

export function jsonSpec(o: JsonSpecOptions): FileSpec {
  const open = (text: string | null) =>
    JsonText.open(fresh(text) ? "{}" : (text as string), o.comments);
  return {
    path: o.path,
    name: o.name,
    ...(o.secret ? { secret: true } : {}),
    connect(existing) {
      const doc = open(existing);
      if (!doc) return { refuse: true };
      try {
        const members = apply(doc, o.edits(doc));
        const text = fresh(existing) ? doc.text + "\n" : doc.text;
        return { text, members };
      } catch (error) {
        if (error instanceof SpliceError) return { refuse: true };
        throw error;
      }
    },
    undo(text, members) {
      const doc = open(text);
      if (!doc) throw new SpliceError("unreadable");
      undoJson(doc, members);
      return doc.text;
    },
    sweep(text) {
      const doc = open(text);
      if (!doc) throw new SpliceError("unreadable");
      sweepJson(doc, o.edits(doc));
      return doc.text;
    },
    inspect(text) {
      const doc = open(text);
      if (!doc) return [{ reason: "unreadable", file: o.name, state: "differs" }];
      return inspectJson(doc, o.edits(doc), o.name);
    },
  };
}

export interface TomlSpecOptions {
  path: string;
  name: string;
  table: string[];
  values: Record<string, unknown>;
  reason: string;
  /** Whether a table found there is LEMON's (for removal without a record). */
  owned: (values: Record<string, unknown>) => boolean;
}

export function tomlSpec(o: TomlSpecOptions): FileSpec {
  const at = o.table.join(".");
  return {
    path: o.path,
    name: o.name,
    connect(existing) {
      try {
        const edit = setTable(existing ?? "", o.table, o.values);
        if (!edit) return { refuse: true };
        if (!edit.changed) return { text: existing ?? "", members: [] };
        const member: MemberRecord =
          edit.before === undefined ? { at } : { at, before: edit.before };
        return { text: edit.text, members: [member] };
      } catch (error) {
        if (error instanceof SpliceError) return { refuse: true };
        throw error;
      }
    },
    undo(text, members) {
      const member = members.find((m) => m.at === at);
      if (!member) return text;
      return removeTable(
        text,
        o.table,
        typeof member.before === "string" ? member.before : undefined,
      );
    },
    sweep(text) {
      const doc = parseToml(text);
      const table = doc && findTable(doc, o.table);
      return table && o.owned(table.values) ? removeTable(text, o.table) : text;
    },
    inspect(text) {
      const base = { reason: o.reason, file: o.name };
      const table =
        text === null
          ? undefined
          : (() => {
              const doc = parseToml(text);
              return doc ? findTable(doc, o.table) : undefined;
            })();
      if (!table) return [{ ...base, state: "absent" }];
      const same =
        Object.entries(o.values).every(([k, v]) => deepEqual(table.values[k], v)) &&
        Object.keys(table.values).length === Object.keys(o.values).length;
      return [{ ...base, state: same ? "ok" : "differs" }];
    },
  };
}

export interface TextSpecOptions {
  path: string;
  name: string;
  /** The whole file. */
  content: string;
  reason: string;
}

/** A file only LEMON writes. When it changed after Connect, Disconnect leaves it as it is. */
export function textSpec(o: TextSpecOptions): FileSpec {
  return {
    path: o.path,
    name: o.name,
    whole: true,
    connect: () => ({ text: o.content, members: [] }),
    undo: (text) => text,
    sweep: (text) => text,
    inspect(text) {
      const base = { reason: o.reason, file: o.name };
      if (text === null) return [{ ...base, state: "absent" }];
      return [{ ...base, state: text === o.content ? "ok" : "differs" }];
    },
  };
}

export interface LineSpecOptions {
  path: string;
  name: string;
  line: string;
  reason: string;
}

/** Where the last line equal to `line` starts and ends (with its line break), or null. */
function lineRange(text: string, line: string): [number, number] | null {
  let found: [number, number] | null = null;
  let start = 0;
  for (;;) {
    const at = text.indexOf("\n", start);
    const end = at < 0 ? text.length : at;
    const stop = at < 0 ? text.length : at + 1;
    if (text.slice(start, end).replace(/\r$/, "") === line) found = [start, stop];
    if (at < 0) return found;
    start = stop;
  }
}

/** One line LEMON adds to a file such as `.git/info/exclude`. */
export function lineSpec(o: LineSpecOptions): FileSpec {
  const remove = (text: string) => {
    const range = lineRange(text, o.line);
    return range ? text.slice(0, range[0]) + text.slice(range[1]) : text;
  };
  return {
    path: o.path,
    name: o.name,
    connect(existing) {
      const text = existing ?? "";
      if (lineRange(text, o.line)) return { text, members: [] };
      const nl = newlineOf(text);
      const head = text === "" || text.endsWith("\n") ? text : text + nl;
      return { text: head + o.line + nl, members: [{ at: "line", element: o.line }] };
    },
    undo: remove,
    sweep: remove,
    inspect(text) {
      const present = text !== null && lineRange(text, o.line) !== null;
      return [{ reason: o.reason, file: o.name, state: present ? "ok" : "absent" }];
    },
  };
}

export interface BlockSpecOptions {
  path: string;
  name: string;
  /** From the start marker line to the end marker line, with a final line break. */
  block: string;
  reason: string;
}

function blockRange(text: string): [number, number] | null {
  const start = text.indexOf(BLOCK_START);
  if (start < 0) return null;
  const end = text.indexOf(BLOCK_END, start);
  if (end < 0) return null;
  const after = text.indexOf("\n", end);
  return [start, after < 0 ? text.length : after + 1];
}

/** A block between marker lines in a file LEMON shares with the person (Codex's AGENTS.md). */
export function blockSpec(o: BlockSpecOptions): FileSpec {
  const remove = (text: string) => {
    const range = blockRange(text);
    if (!range) return text;
    let [from] = range;
    const blank = /\r?\n(\r?\n)$/.exec(text.slice(0, from));
    if (blank) from -= blank[1]?.length ?? 0;
    return text.slice(0, from) + text.slice(range[1]);
  };
  return {
    path: o.path,
    name: o.name,
    connect(existing) {
      const text = existing ?? "";
      const nl = newlineOf(text);
      const block = o.block.replace(/\r?\n/g, nl);
      const range = blockRange(text);
      if (range) {
        if (text.slice(range[0], range[1]) === block) return { text, members: [] };
        const next = text.slice(0, range[0]) + block + text.slice(range[1]);
        return { text: next, members: [{ at: "block", element: block }] };
      }
      let head = text;
      if (head !== "") {
        if (!head.endsWith("\n")) head += nl;
        if (!/\n\r?\n$/.test(head)) head += nl;
      }
      return { text: head + block, members: [{ at: "block", element: block }] };
    },
    undo: remove,
    sweep: remove,
    inspect(text) {
      const base = { reason: o.reason, file: o.name };
      const range = text === null ? null : blockRange(text);
      if (text === null || !range) return [{ ...base, state: "absent" }];
      const same = text.slice(range[0], range[1]).replace(/\r\n/g, "\n") === o.block;
      return [{ ...base, state: same ? "ok" : "differs" }];
    },
  };
}
