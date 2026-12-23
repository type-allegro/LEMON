// Byte-identical Connect and Disconnect (docs/extension.md section 4.14). For every file it
// changes, Connect first stores a record of what the file was; Disconnect puts those bytes back,
// or, when another program changed the file since, splices out only LEMON's own members.
// No vscode import: the files are read and written here, so the tests use temporary folders.
import type { Stats } from "node:fs";
import {
  access,
  chmod,
  chown,
  constants,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { sha256 } from "./text";

/** One member LEMON changed: a JSON pointer or TOML table name, and what it held before. */
export interface MemberRecord {
  at: string;
  /** The member's previous value; absent when the member did not exist. */
  before?: unknown;
  /** For an array member: the element LEMON added. */
  element?: unknown;
}

/** `<root>/connect/<tool>/<16 hex of sha256(path)>.json`. */
export interface ConnectRecord {
  path: string;
  existed: boolean;
  /** The bytes before Connect in base64; empty when they are longer than `MAX_BEFORE`. */
  before: string;
  beforeSha256: string;
  /**
   * The bytes Connect left. A later Connect takes its own only when it found these: when a person or
   * a program had changed the file in between, `before` lacks that change, and Disconnect must
   * remove LEMON's members and not write `before` back.
   */
  afterSha256: string;
  /**
   * The bytes LEMON wrote last, also where `afterSha256` stays: the host takes them for LEMON's own
   * configuration and for no change of an agent, a command or a person (section 4.8).
   */
  wroteSha256?: string;
  members: MemberRecord[];
  /** The folders Connect created for the file, outermost first. */
  created?: string[];
}

export const MAX_BEFORE = 4 * 1024 * 1024;

/** What Connect does to one file, and how to take it back. */
export interface FileSpec {
  /** The absolute path. */
  path: string;
  /** The name used in sentences. */
  name: string;
  /** The new text and the members it changed; refused when the file cannot be read. */
  connect(existing: string | null): { text: string; members: MemberRecord[] } | { refuse: true };
  /** A file only LEMON writes: after another program changed it, Disconnect leaves it as it is. */
  whole?: boolean;
  /** A file that holds account details: when Connect creates it, only its owner may read it. */
  secret?: boolean;
  /** Splices recorded members back to their `before` values. */
  undo(text: string, members: MemberRecord[]): string;
  /** Removes what Connect adds, found by recognition, for files with no record. */
  sweep(text: string): string;
  /** How the file stands against what Connect would write now. */
  inspect(text: string | null): Item[];
}

/** One thing a tool needs, and whether it is in place. */
export interface Item {
  /** A key of the `connect.reason.*` messages. */
  reason: string;
  file: string;
  state: "ok" | "differs" | "absent";
}

/**
 * Why a file is left as it is: it cannot be read; it is a link that points nowhere, or one to
 * another link; it, or its folder, is read-only; or the system refused the write.
 */
export type Trouble = "unreadable" | "nowhere" | "chain" | "readOnly" | "folder" | "notWritten";

/** A file Connect or Disconnect cannot change. The extension says it through its catalog. */
export interface Refusal {
  /** The name used in sentences. */
  file: string;
  /** The absolute path. */
  path: string;
  why: Trouble;
  /** What the system answered, for `notWritten`. */
  code?: string;
}

/** The English sentence of a refused Connect, as the catalog has it (`connect.refused.*`). */
const REFUSED: Record<Trouble, string> = {
  unreadable: "LEMON could not read {file}. Fix it, then connect again.",
  nowhere:
    "LEMON changed nothing: {file} is a link to a file that does not exist. Create that file or remove the link, then connect again.",
  chain:
    "LEMON changed nothing: {file} is a link to another link. Point it at the file itself, then connect again.",
  readOnly: "LEMON changed nothing: {file} is read-only. Make it writable, then connect again.",
  folder:
    "LEMON changed nothing: the folder of {file} is read-only. Make it writable, then connect again.",
  notWritten: "LEMON changed nothing: {file} could not be written ({code}).",
};

export const refusalText = ({ file, why, code }: Refusal) =>
  REFUSED[why].replace("{file}", file).replace("{code}", code ?? "");

export interface Context {
  root: string;
  /** `claude-code`, `codex` or `cursor`. */
  tool: string;
}

export function recordPath(ctx: Context, file: string): string {
  return join(ctx.root, "connect", ctx.tool, sha256(file).slice(0, 16) + ".json");
}

async function readBytes(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? String(error);

/** Where the bytes of a file are: at its own path, or at the one its link leads to. */
interface Place {
  path: string;
  /** Null when there is no file yet. */
  stats: Stats | null;
  linked: boolean;
}

/** Finds a file through its link. A link to another link is not followed: whose it is is not clear. */
async function locate(file: string): Promise<Place | { why: Trouble }> {
  let stats: Stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    return codeOf(error) === "ENOENT"
      ? { path: file, stats: null, linked: false }
      : { why: "unreadable" };
  }
  const linked = stats.isSymbolicLink();
  let path = file;
  if (linked) {
    try {
      const to = await readlink(file);
      // Not joined: `..` of a link is taken from the folder the system is in, not from its name.
      stats = await lstat(isAbsolute(to) ? to : (await realpath(dirname(file))) + sep + to);
      if (stats.isSymbolicLink()) return { why: "chain" };
      path = await realpath(file);
    } catch (error) {
      return { why: ["ENOENT", "ENOTDIR"].includes(codeOf(error)) ? "nowhere" : "unreadable" };
    }
  }
  return stats.isFile() ? { path, stats, linked } : { why: "unreadable" };
}

/** Why `place` cannot be replaced, or null: the file is read-only, or its folder is. */
async function locked({ path, stats }: Place): Promise<Trouble | null> {
  const writable = (at: string) =>
    access(at, constants.W_OK).then(
      () => true,
      () => false,
    );
  if (stats && ((stats.mode & 0o222) === 0 || !(await writable(path)))) return "readOnly";
  const missing = await missingFolders(path);
  return (await writable(dirname(missing[0] ?? path))) ? null : "folder";
}

/** What only its owner may read. */
const PRIVATE = 0o600;
const POSIX = process.platform !== "win32";

/**
 * Writes `file` whole: beside it first, then over it. `like` is the file it replaces, whose mode and
 * (where the system lets us) owner the new one gets, or the mode of a new file. Until it has them
 * only this user can read it.
 */
async function writeAtomic(
  file: string,
  data: Uint8Array | string,
  like: Stats | number | null,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await rm(temp, { force: true });
  try {
    await writeFile(temp, data, { flag: "wx", mode: like === null ? 0o666 : PRIVATE });
    if (POSIX && like !== null) {
      if (typeof like !== "number") await own(temp, like);
      await chmod(temp, typeof like === "number" ? like : like.mode & 0o7777);
    }
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Gives `file` the owner and group of `like`; only the group when the owner may not be changed. */
async function own(file: string, like: Stats): Promise<void> {
  const made = await stat(file);
  if (made.uid === like.uid && made.gid === like.gid) return;
  await chown(file, like.uid, like.gid)
    .catch(() => chown(file, made.uid, like.gid))
    .catch(() => undefined);
}

/** A backup that an earlier version left readable for others becomes private. */
async function hide(file: string): Promise<void> {
  if (!POSIX) return;
  const mode = await stat(file).then(
    (s) => s.mode,
    () => 0,
  );
  if (mode & 0o077) await chmod(file, PRIVATE).catch(() => undefined);
}

async function readRecord(ctx: Context, file: string): Promise<ConnectRecord | null> {
  const bytes = await readBytes(recordPath(ctx, file));
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(bytes.toString("utf8")) as ConnectRecord;
    return Array.isArray(parsed.members) && typeof parsed.afterSha256 === "string" ? parsed : null;
  } catch {
    return null;
  }
}

/** The folders of `file`'s path that do not exist yet, outermost first. */
async function missingFolders(file: string): Promise<string[]> {
  const out: string[] = [];
  let at = dirname(file);
  for (;;) {
    try {
      await stat(at);
      return out;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return out;
    }
    out.unshift(at);
    const up = dirname(at);
    if (up === at) return out;
    at = up;
  }
}

const sameMember = (a: MemberRecord, b: MemberRecord) =>
  a.at === b.at &&
  "element" in a === "element" in b &&
  JSON.stringify(a.element) === JSON.stringify(b.element);

/** The first record's members win: a second Connect keeps the first `before`. */
export function mergeMembers(old: MemberRecord[], added: MemberRecord[]): MemberRecord[] {
  const out = [...old];
  for (const m of added) if (!out.some((o) => sameMember(o, m))) out.push(m);
  return out;
}

export type ConnectResult =
  { ok: true; changed: string[] } | ({ ok: false; message: string } & Refusal);

function refused(spec: FileSpec, why: Trouble, code?: string): ConnectResult {
  const refusal: Refusal = { file: spec.name, path: spec.path, why, ...(code ? { code } : {}) };
  return { ok: false, ...refusal, message: refusalText(refusal) };
}

/** `text` without the entries of any LEMON, or as it is when it cannot be read. */
function withoutLemon(spec: FileSpec, bytes: Buffer): Buffer {
  try {
    const text = bytes.toString("utf8");
    const swept = spec.sweep(text);
    return swept === text ? bytes : Buffer.from(swept, "utf8");
  } catch {
    return bytes;
  }
}

/**
 * Connects every file, or none: when one file cannot be read or written, everything is as it was.
 * A file whose text does not change is not written and its record is not touched.
 */
export async function connectFiles(ctx: Context, specs: FileSpec[]): Promise<ConnectResult> {
  const plans: {
    spec: FileSpec;
    place: Place;
    before: Buffer | null;
    /** `before` without the entries of any LEMON. */
    theirs: Buffer | null;
    old: ConnectRecord | null;
    text: string;
    members: MemberRecord[];
  }[] = [];
  for (const spec of specs) {
    const place = await locate(spec.path);
    if ("why" in place) return refused(spec, place.why);
    let before: Buffer | null;
    try {
      before = place.stats && (await readBytes(place.path));
    } catch {
      return refused(spec, "unreadable");
    }
    const planned = spec.connect(before === null ? null : before.toString("utf8"));
    if ("refuse" in planned) return refused(spec, "unreadable");
    if (before !== null && planned.text === before.toString("utf8")) {
      await hide(recordPath(ctx, spec.path));
      continue;
    }
    const why = await locked(place);
    if (why) return refused(spec, why);
    const old = before === null ? null : await readRecord(ctx, spec.path);
    // What another LEMON root left in the file is not the person's: the record is about the file
    // without it, so that Disconnect does not bring it back.
    const theirs = before !== null && !spec.whole ? withoutLemon(spec, before) : before;
    if (!old && theirs !== null && theirs !== before) {
      const clean = spec.connect(theirs.toString("utf8"));
      if (!("refuse" in clean)) planned.members = clean.members;
    }
    plans.push({ spec, place, before, theirs, old, ...planned });
  }
  // The folders each file needs are looked up before the first write: the first file creates
  // them, and every record of a file in them lists them, so the last one removed takes them away.
  const missing = new Map<string, string[]>();
  for (const { spec, before } of plans) {
    if (before === null) missing.set(spec.path, await missingFolders(spec.path));
  }
  const changed: string[] = [];
  const back: (() => Promise<unknown>)[] = [];
  for (const { spec, place, before, theirs, old, text, members } of plans) {
    const after = Buffer.from(text, "utf8");
    // A file only LEMON writes holds nothing of anybody else once Connect wrote it.
    const untouched = spec.whole || (before !== null && sha256(before) === old?.afterSha256);
    const record: ConnectRecord = old
      ? {
          ...old,
          afterSha256: untouched ? sha256(after) : old.afterSha256,
          wroteSha256: sha256(after),
          members: mergeMembers(old.members, members),
        }
      : {
          path: spec.path,
          existed: theirs !== null,
          before: theirs !== null && theirs.length <= MAX_BEFORE ? theirs.toString("base64") : "",
          beforeSha256: sha256(theirs ?? ""),
          afterSha256: sha256(after),
          wroteSha256: sha256(after),
          members,
          created: missing.get(spec.path) ?? [],
        };
    if (!record.created?.length) delete record.created;
    const file = recordPath(ctx, spec.path);
    try {
      const earlier = await readBytes(file);
      back.push(() => (earlier ? writeAtomic(file, earlier, PRIVATE) : rm(file, { force: true })));
      await writeAtomic(file, JSON.stringify(record, null, 2) + "\n", PRIVATE);
      back.push(async () => {
        if (before !== null) return writeAtomic(place.path, before, place.stats);
        await rm(place.path, { force: true });
        await removeFolders(record);
      });
      await writeAtomic(place.path, after, place.stats ?? (spec.secret ? PRIVATE : null));
      await rm(tracePath(ctx, spec.path), { force: true });
    } catch (error) {
      for (const undo of back.reverse()) await undo().catch(() => undefined);
      return refused(spec, "notWritten", codeOf(error));
    }
    changed.push(spec.name);
  }
  return { ok: true, changed };
}

export interface DisconnectResult {
  /** The files that were put back or changed. */
  changed: string[];
  /** Files another program changed after Connect: LEMON removed only its own entries, or left the file. */
  notes: { file: string; kind: "removed" | "left" }[];
  /** A file that could not be read or written. The other files are as they were, except after a failed write. */
  failed?: Refusal;
}

async function removeFolders(record: ConnectRecord): Promise<void> {
  for (const folder of [...(record.created ?? [])].reverse()) {
    try {
      await rmdir(folder);
    } catch {
      return;
    }
  }
}

/** `<root>/connect/removed/<name>.json`: what the last Disconnect wrote into a file (section 4.8). */
const tracePath = (ctx: Context, file: string) =>
  join(ctx.root, "connect", "removed", sha256(file).slice(0, 16) + ".json");

/** Leaves word for the host that LEMON wrote `data`: it is nobody's change. */
async function leaveTrace(ctx: Context, file: string, data: Uint8Array): Promise<void> {
  const hash = sha256(data);
  const trace = { path: file, existed: true, beforeSha256: hash, afterSha256: hash };
  await writeAtomic(tracePath(ctx, file), JSON.stringify(trace, null, 2) + "\n", PRIVATE);
}

/** What Disconnect does to one file. */
interface Undo {
  spec: FileSpec;
  place: Place;
  record: ConnectRecord | null;
  /** The new bytes; null removes the file, undefined leaves it. */
  data?: Buffer | null;
  note?: "removed" | "left";
}

/** Reads one file and decides; a `Trouble` when it has LEMON's entries and cannot be changed. */
async function planUndo(ctx: Context, spec: FileSpec): Promise<Undo | Trouble | null> {
  const record = await readRecord(ctx, spec.path);
  const place = await locate(spec.path);
  if ("why" in place) {
    if (record) return place.why;
    // Without a record only a file that holds LEMON's entries matters.
    if (place.why === "nowhere") return null;
    try {
      const bytes = await readFile(spec.path);
      return withoutLemon(spec, bytes) === bytes ? null : place.why;
    } catch {
      return place.why;
    }
  }
  let bytes: Buffer | null;
  try {
    bytes = place.stats && (await readBytes(place.path));
  } catch {
    return "unreadable";
  }
  if (bytes === null) return record && { spec, place, record };
  const text = bytes.toString("utf8");
  if (!record) {
    if (spec.whole) {
      // Another root's Connect wrote it: with this text it is LEMON's and nobody else's.
      const ours = spec.inspect(text).every((item) => item.state === "ok");
      return ours ? { spec, place, record, data: null } : null;
    }
    try {
      const swept = spec.sweep(text);
      return swept === text ? null : { spec, place, record, data: Buffer.from(swept, "utf8") };
    } catch {
      return "unreadable";
    }
  }
  if (sha256(bytes) === record.afterSha256) {
    // A link that somebody put in the place of Connect's file is not Connect's to remove.
    if (!record.existed && !place.linked) return { spec, place, record, data: null };
    const original = Buffer.from(record.before, "base64");
    if (record.existed && sha256(original) === record.beforeSha256) {
      // The backup of an earlier version can hold the entries of another LEMON root.
      const data = spec.whole ? original : withoutLemon(spec, original);
      return { spec, place, record, data };
    }
  }
  if (spec.whole) return { spec, place, record, note: "left" };
  try {
    const left = spec.sweep(spec.undo(text, record.members));
    const undo: Undo = { spec, place, record, note: "removed" };
    return left === text ? undo : { ...undo, data: Buffer.from(left, "utf8") };
  } catch {
    return "unreadable";
  }
}

export async function disconnectFiles(ctx: Context, specs: FileSpec[]): Promise<DisconnectResult> {
  const result: DisconnectResult = { changed: [], notes: [] };
  const fail = ({ name, path }: FileSpec, why: Trouble, code?: string): DisconnectResult => ({
    ...result,
    failed: { file: name, path, why, ...(code ? { code } : {}) },
  });
  const plans: Undo[] = [];
  for (const spec of specs) {
    const plan = await planUndo(ctx, spec);
    if (plan === null) continue;
    if (typeof plan === "string") return fail(spec, plan);
    const why = plan.data === undefined ? null : await locked(plan.place);
    if (why) return fail(spec, why);
    plans.push(plan);
  }
  for (const { spec, place, record, data, note } of plans) {
    try {
      if (data === null) {
        await rm(place.path, { force: true });
        if (record) await removeFolders(record);
        // The folder of a skill is LEMON's; without a record only its name says so.
        else if (basename(dirname(place.path)) === "lemon")
          await rmdir(dirname(place.path)).catch(() => undefined);
      } else if (data) {
        await leaveTrace(ctx, spec.path, data);
        await writeAtomic(place.path, data, place.stats);
      }
      await rm(recordPath(ctx, spec.path), { force: true });
    } catch (error) {
      return fail(spec, "notWritten", codeOf(error));
    }
    if (data !== undefined || note === "removed") result.changed.push(spec.name);
    if (note) result.notes.push({ file: spec.name, kind: note });
  }
  return result;
}
