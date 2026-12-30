// The kinds of files Connect edits (docs/desktop.md section 4.1), each as a `FileSpec`: a JSON file,
// a table of a TOML file and the skill, which the app writes whole. Every edit is a splice of the
// text, so what the person wrote keeps its bytes.
import { JsonText, SpliceError, jsonStop, pointerOf, type Key } from "./jsonc.ts";
import type { Adds, ConnectRecord, FileSpec, Item, MemberRecord, Planned } from "./restore.ts";
import { deepEqual, isObject, sha256, withoutBom } from "./text.ts";
import {
  findTable,
  parseToml,
  removeTable,
  removeTablesUnder,
  setTable,
  tomlStop,
} from "./toml.ts";

/** A member of an object that the app sets to a value. */
export interface MemberEdit {
  kind: "member";
  adds: Adds;
  path: string[];
  value: unknown;
  /** Whether a value found there is the app's. */
  owned: (value: unknown) => boolean;
}

/**
 * An entry of a list, of which the app has one: a string, a handler, or, with `grouped`, a handler
 * in a group `{ matcher?, hooks: [...] }`, where others can stand beside it.
 */
export interface ListEdit {
  kind: "list";
  adds: Adds;
  path: string[];
  value: unknown;
  owned: (entry: unknown) => boolean;
  grouped?: boolean;
}

/** A member the file needs beside the app's entries, with any value: `version` of Cursor's hooks. */
export interface CompanionEdit {
  kind: "companion";
  adds: Adds;
  path: string[];
  value: unknown;
  /** It goes with the last member at this path, whoever needs it until then. */
  beside: string[];
}

export type JsonEdit = MemberEdit | ListEdit | CompanionEdit;

/** The object whose lists hold hooks: entries of the app in other events are of an older version. */
export type Hooks = Pick<ListEdit, "path" | "owned" | "grouped">;

/** A document whose values can be read: `JsonText`, or for a look alone the parsed value. */
type Values = Pick<JsonText, "get">;

/** Where an entry of the app stands in a list. */
interface Spot {
  index: number;
  /** The place inside a group that holds handlers of others too. */
  inner?: number;
  /** What stands there: the element of the list, or the handler inside its group. */
  found: unknown;
  /** Whether the entry can be written here as it is: the group has the matcher it needs. */
  fits: boolean;
  /** What has to stand here. */
  wanted: unknown;
}

const withoutHooks = ({ hooks: _hooks, ...rest }: Record<string, unknown>) => rest;

function spotsOf(list: readonly unknown[], edit: ListEdit): Spot[] {
  return list.flatMap((entry, index): Spot[] => {
    if (!edit.grouped)
      return edit.owned(entry) ? [{ index, found: entry, fits: true, wanted: edit.value }] : [];
    if (!isObject(entry) || !Array.isArray(entry.hooks)) return [];
    const ours = entry.hooks.flatMap((handler, inner) => (edit.owned(handler) ? [inner] : []));
    if (ours.length === 0) return [];
    if (ours.length === entry.hooks.length)
      return [{ index, found: entry, fits: true, wanted: edit.value }];
    const group = edit.value as { hooks: unknown[] } & Record<string, unknown>;
    const fits = deepEqual(withoutHooks(entry), withoutHooks(group));
    const { hooks } = entry;
    return ours.map((inner) => ({
      index,
      inner,
      found: hooks[inner],
      fits,
      wanted: group.hooks[0],
    }));
  });
}

const keysOf = (edit: ListEdit, { index, inner }: Spot): Key[] =>
  inner === undefined ? [...edit.path, index] : [...edit.path, index, "hooks", inner];

function listAt(doc: Values, path: string[]): unknown[] | undefined {
  const value = doc.get(path);
  if (value !== undefined && !Array.isArray(value)) throw new SpliceError("A list is expected.");
  return value;
}

/** Every value on the way to an entry is an object, and what holds a list is one. */
function checkShape(doc: Values, edit: JsonEdit): void {
  for (let n = 1; n < edit.path.length; n++) {
    const value = doc.get(edit.path.slice(0, n));
    if (value !== undefined && !isObject(value))
      throw new SpliceError("A value on the way is not an object.");
  }
  if (edit.kind === "list") listAt(doc, edit.path);
}

/** The lists of other events with an entry of the app, each as an edit that says what is ours. */
function strays(doc: Values, hooks: Hooks | undefined, edits: JsonEdit[]): ListEdit[] {
  const lists = hooks && doc.get(hooks.path);
  if (!hooks || !isObject(lists)) return [];
  const used = new Set(edits.map((edit) => pointerOf(edit.path)));
  const value = hooks.grouped ? { hooks: [null] } : null;
  return Object.entries(lists).flatMap(([event, list]): ListEdit[] => {
    const path = [...hooks.path, event];
    if (used.has(pointerOf(path)) || !Array.isArray(list)) return [];
    const edit: ListEdit = { ...hooks, kind: "list", adds: "hooks", path, value };
    return spotsOf(list, edit).length > 0 ? [edit] : [];
  });
}

/** Takes the entries of the app out of a list. Returns whether there was one. */
function removeEntries(doc: JsonText, edit: ListEdit): boolean {
  const spots = spotsOf(listAt(doc, edit.path) ?? [], edit);
  for (const spot of spots.reverse()) doc.remove(keysOf(edit, spot));
  return spots.length > 0;
}

/** Writes one entry and says which members changed for it. */
function applyEdit(doc: JsonText, edit: JsonEdit): MemberRecord[] {
  const at = pointerOf(edit.path);
  if (edit.kind !== "list") {
    if (edit.kind === "companion" && doc.has(edit.path)) return [];
    const { before, created } = doc.set(edit.path, edit.value);
    if (before !== undefined && deepEqual(before, edit.value)) return [];
    const own = { at, wrote: edit.value };
    return [
      ...created.map((path) => ({ at: pointerOf(path) })),
      before === undefined ? own : { ...own, before },
    ];
  }
  const list = listAt(doc, edit.path);
  if (list === undefined) {
    const { created } = doc.append(edit.path, edit.value);
    return [...created.map(pointerOf), at]
      .map((path): MemberRecord => ({ at: path }))
      .concat({ at, element: edit.value });
  }
  const spots = spotsOf(list, edit);
  const keep = spots.find((spot) => spot.fits);
  let changed = !keep;
  for (const spot of [...spots].reverse()) {
    if (spot !== keep) doc.remove(keysOf(edit, spot));
    else if (!deepEqual(spot.found, spot.wanted)) {
      doc.replace(keysOf(edit, spot), spot.wanted);
      changed = true;
    }
  }
  if (!keep) doc.append(edit.path, edit.value);
  return changed ? [{ at, element: edit.value }] : [];
}

/** Whether the app wrote `value` at `at`, as far as the record can tell. */
function wroteMember(record: ConnectRecord | null, at: string, value: unknown): boolean {
  const known = record?.members.filter((m) => m.at === at && "wrote" in m) ?? [];
  return known.length === 0 || known.some((m) => deepEqual(m.wrote, value));
}

/** The same for an entry of a list; one inside a group of others is compared by its handler. */
function wroteEntry(record: ConnectRecord | null, at: string, spot: Spot): boolean {
  const known = record?.members.filter((m) => m.at === at && "element" in m) ?? [];
  const form = (element: unknown) =>
    spot.inner === undefined ? element : (element as { hooks: unknown[] }).hooks[0];
  return known.length === 0 || known.some((m) => deepEqual(form(m.element), spot.found));
}

function stateOf(doc: Values, edit: JsonEdit, record: ConnectRecord | null): Item["state"] {
  const current = doc.get(edit.path);
  const at = pointerOf(edit.path);
  if (edit.kind === "companion") return current === undefined ? "absent" : "ok";
  if (edit.kind === "member") {
    if (current === undefined || !edit.owned(current)) return "absent";
    if (deepEqual(current, edit.value)) return "ok";
    return wroteMember(record, at, current) ? "older" : "changed";
  }
  const spots = spotsOf(Array.isArray(current) ? current : [], edit);
  if (spots.length === 0) return "absent";
  if (spots.every((s) => s.fits && deepEqual(s.found, s.wanted))) {
    return spots.length === 1 ? "ok" : "older";
  }
  return spots.every((spot) => wroteEntry(record, at, spot)) ? "older" : "changed";
}

/**
 * How each entry stands. One that is missing beside others is new in this version when the record
 * does not know it, and one the person removed when it does or when there is no record.
 */
function inspectJson(doc: Values, edits: JsonEdit[], record: ConnectRecord | null): Item[] {
  const states = edits.map((edit) => stateOf(doc, edit, record));
  const connected = states.some((state, i) => state !== "absent" && edits[i]?.kind !== "companion");
  return edits.map((edit, i): Item => {
    let state = states[i] ?? "absent";
    if (state === "absent" && connected) {
      const at = pointerOf(edit.path);
      const unknown = record !== null && !record.members.some((m) => m.at === at);
      state = unknown ? "older" : "changed";
    }
    // Without an entry of the app the companion is not missing.
    if (edit.kind === "companion" && !connected) state = "absent";
    return { adds: edit.adds, state };
  });
}

const isEmptyValue = (value: unknown) =>
  Array.isArray(value) ? value.length === 0 : isObject(value) && Object.keys(value).length === 0;

/** The document without the entries of the app; members they replaced come back from the record. */
function undoJson(doc: JsonText, edits: JsonEdit[], record: ConnectRecord | null): void {
  for (const edit of edits) checkShape(doc, edit);
  const touched: string[][] = [];
  for (const edit of edits) {
    if (edit.kind === "companion") continue;
    if (edit.kind === "member") {
      const current = doc.get(edit.path);
      if (current === undefined || !edit.owned(current)) continue;
      const at = pointerOf(edit.path);
      const known = record?.members.find((m) => m.at === at && !("element" in m));
      if (known && "before" in known) doc.replace(edit.path, known.before);
      else {
        doc.remove(edit.path);
        touched.push(edit.path.slice(0, -1));
      }
      continue;
    }
    if (removeEntries(doc, edit)) touched.push(edit.path);
  }
  // What the app's entries stood in goes when nothing is left in it, unless it was empty before.
  const text = originalOf(record);
  const original = text === null ? null : JsonText.open(isBlank(text) ? "{}" : text, true);
  for (const path of touched)
    for (let n = path.length; n >= 1; n--) {
      const container = path.slice(0, n);
      if (original?.has(container) && isEmptyValue(original.get(container))) break;
      if (!doc.removeIfEmpty(container)) break;
    }
  for (const edit of edits) {
    if (edit.kind !== "companion" || doc.has(edit.beside)) continue;
    const at = pointerOf(edit.path);
    const own = record?.members.find((m) => m.at === at);
    if (own && deepEqual(doc.get(edit.path), own.wrote)) doc.remove(edit.path);
  }
}

/** The text before Connect, null when there was none or its record does not hold it. */
function originalOf(record: ConnectRecord | null): string | null {
  if (!record?.existed) return null;
  const bytes = Buffer.from(record.before, "base64");
  return sha256(bytes) === record.beforeSha256 ? bytes.toString("utf8") : null;
}

const isBlank = (text: string | null): boolean => text === null || withoutBom(text).trim() === "";

export interface JsonSpecOptions {
  path: string;
  /** Whether comments and commas at the end are allowed. */
  comments: boolean;
  secret?: boolean;
  live?: boolean;
  edits: JsonEdit[];
  hooks?: Hooks;
}

export function jsonSpec({
  path,
  comments,
  secret,
  live,
  edits,
  hooks,
}: JsonSpecOptions): FileSpec {
  const open = (text: string | null): JsonText => {
    if (isBlank(text)) text = "{}";
    const doc = JsonText.open(text as string, comments);
    if (doc) return doc;
    throw new SpliceError("The file is not valid JSON.", jsonStop(text as string, comments));
  };
  /**
   * The values alone. Without comments the parser of the system reads them, which is many times
   * faster: `.claude.json` can have megabytes, and every start of the window looks at it.
   */
  const look = (text: string | null): Values => {
    if (comments || isBlank(text)) return open(text);
    let value: unknown;
    try {
      value = JSON.parse(withoutBom(text as string));
    } catch {
      return open(text);
    }
    if (!isObject(value)) return open(text);
    const get = (keys: readonly Key[]) =>
      keys.reduce<unknown>(
        (at, key) => (isObject(at) && Object.hasOwn(at, key) ? at[String(key)] : undefined),
        value,
      );
    return { get };
  };
  const write = (text: string | null, wanted: (state: Item["state"]) => boolean) => {
    return (record: ConnectRecord | null): Planned => {
      const doc = open(text);
      for (const edit of edits) checkShape(doc, edit);
      const items = inspectJson(doc, edits, record);
      const members = edits.flatMap((edit, i) =>
        wanted(items[i]?.state ?? "absent") ? applyEdit(doc, edit) : [],
      );
      const old = strays(doc, hooks, edits);
      for (const edit of old) if (removeEntries(doc, edit)) doc.removeIfEmpty(edit.path);
      if (members.length === 0 && old.length === 0) return { text: text ?? "", members };
      return { text: isBlank(text) ? doc.text + "\n" : doc.text, members };
    };
  };
  return {
    path,
    adds: [...new Set(edits.map((edit) => edit.adds))],
    ...(secret ? { secret } : {}),
    ...(live ? { live } : {}),
    connect: (text, record) => write(text, (state) => state !== "ok")(record),
    renew: (text, record) => write(text, (state) => state === "older")(record),
    undo(text, record) {
      const doc = open(text);
      undoJson(doc, [...edits, ...strays(doc, hooks, edits)], record);
      if (isBlank(text)) return text;
      // A file with nothing in it gets back the nothing it had.
      const before = doc.empty ? originalOf(record) : null;
      return before !== null && isBlank(before) ? before : doc.text;
    },
    isEmpty: (text) => isBlank(text) || (JsonText.open(text, comments)?.empty ?? false),
    inspect(text, record) {
      const doc = look(text);
      for (const edit of edits) checkShape(doc, edit);
      const old = strays(doc, hooks, edits).map(({ adds }): Item => ({ adds, state: "older" }));
      return [...inspectJson(doc, edits, record), ...old];
    },
  };
}

export interface TomlSpecOptions {
  path: string;
  adds: Adds;
  table: string[];
  values: Record<string, unknown>;
  /** Whether a table found there is the app's. */
  owned: (values: Record<string, unknown>) => boolean;
}

/** One table of a TOML file. What the agent keeps below it, as `<table>.tools`, goes with it. */
export function tomlSpec({ path, adds, table, values, owned }: TomlSpecOptions): FileSpec {
  const at = table.join(".");
  const valuesIn = (text: string): Record<string, unknown> | undefined => {
    const doc = parseToml(text);
    if (!doc) throw new SpliceError("The file is not valid TOML.", tomlStop(text));
    return findTable(doc, table)?.values;
  };
  const stateIn = (text: string, record: ConnectRecord | null): Item["state"] => {
    const found = valuesIn(text);
    if (!found || !owned(found)) return "absent";
    if (deepEqual(found, values)) return "ok";
    return wroteMember(record, at, found) ? "older" : "changed";
  };
  const write = (text: string): Planned => {
    const edit = setTable(text, table, values);
    if (!edit) throw new SpliceError("The file is not valid TOML.", tomlStop(text));
    if (!edit.changed) return { text, members: [] };
    const member: MemberRecord = { at, wrote: values };
    if (edit.before !== undefined) member.before = edit.before;
    return { text: edit.text, members: [member] };
  };
  return {
    path,
    adds: [adds],
    connect: (text) => write(text ?? ""),
    renew: (text, record) =>
      stateIn(text ?? "", record) === "older"
        ? write(text ?? "")
        : { text: text ?? "", members: [] },
    undo(text, record) {
      const found = valuesIn(text);
      if (found && !owned(found)) return text;
      const before = record?.members.find((m) => m.at === at)?.before;
      const left = removeTable(text, table, typeof before === "string" ? before : undefined);
      return typeof before === "string" ? left : removeTablesUnder(left, table);
    },
    isEmpty: isBlank,
    inspect: (text, record) => [{ adds, state: stateIn(text ?? "", record) }],
  };
}

/**
 * The skill (docs/desktop.md section 2.4): written where there is no file. A file that is there is
 * left alone, whoever wrote it, except the text of an older version of the app, which its record
 * knows by its hash.
 */
export function skillSpec(path: string, content: string): FileSpec {
  const older = (text: string, record: ConnectRecord | null) =>
    record?.wroteSha256 !== undefined && sha256(text) === record.wroteSha256;
  const write = (text: string | null, record: ConnectRecord | null): Planned => ({
    text: text === null || older(text, record) ? content : text,
    members: [],
  });
  return {
    path,
    adds: ["skill"],
    whole: true,
    connect: write,
    renew: write,
    undo: (text, record) => (text === content || older(text, record) ? "" : text),
    isEmpty: (text) => text === "",
    inspect(text, record) {
      if (text === null) return [{ adds: "skill", state: "absent" }];
      const state = text === content ? "ok" : older(text, record) ? "older" : "kept";
      return [{ adds: "skill", state }];
    },
  };
}
