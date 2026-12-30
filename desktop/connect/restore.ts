// Connect and Disconnect of single files (docs/desktop.md section 4.3). Before the first change of
// a file its bytes go into a record; Disconnect puts them back, or, when somebody changed the file
// since, takes out the app's entries only. Each file stands for itself: one that cannot be changed
// leaves the others done.
import type { Stats } from "node:fs";
import {
  access,
  chmod,
  chown,
  constants,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentFile } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import { isHeld, patiently } from "../files.ts";
import { SpliceError } from "./jsonc.ts";
import { sha256 } from "./text.ts";

/** One member the app changed: a JSON pointer or the name of a TOML table, and what it held. */
export interface MemberRecord {
  at: string;
  /** The member's previous value; absent when the member did not exist. */
  before?: unknown;
  /** For a list: the element the app added. */
  element?: unknown;
  /** For a member that is no list: the value the app wrote last. */
  wrote?: unknown;
}

/** `<root>/connect/<agent>/<16 hex of sha256(path)>.json`. The host reads the hashes. */
export interface ConnectRecord {
  path: string;
  existed: boolean;
  /** The bytes before Connect in base64; empty when they are longer than `MAX_BEFORE`. */
  before: string;
  beforeSha256: string;
  /**
   * The bytes Connect left. A later Connect takes its own only when it found these: when somebody
   * had changed the file in between, `before` lacks that change, and Disconnect must take out the
   * app's entries and not write `before` back.
   */
  afterSha256: string;
  /** The bytes the app wrote last, also where `afterSha256` stays: they are nobody's change. */
  wroteSha256?: string;
  members: MemberRecord[];
  /** The folders Connect created for the file, outermost first. */
  created?: string[];
}

const MAX_BEFORE = 4 * 1024 * 1024;

export type Adds = AgentFile["adds"][number];

/**
 * How one entry stands. `older`: written by an earlier version, or new in this one. `changed`: the
 * person changed or removed it, which only Connect takes back. `kept`: the file of somebody else.
 */
export interface Item {
  adds: Adds;
  state: "ok" | "older" | "changed" | "absent" | "kept";
}

/** The new text of a file and the members that changed in it. */
export interface Planned {
  text: string;
  members: MemberRecord[];
}

/** What Connect does to one file, and how to take it back. A `SpliceError` says it cannot be read. */
export interface FileSpec {
  /** The absolute path. */
  path: string;
  adds: Adds[];
  /** Holds account details: when Connect creates it, only its owner may read it. */
  secret?: boolean;
  /** The agent writes it while it runs, so it is not restored as a whole then. */
  live?: boolean;
  /** The app writes the whole file or none of it: the skill (section 2.4). */
  whole?: boolean;
  /** The text with every entry as this version writes it. */
  connect(text: string | null, record: ConnectRecord | null): Planned;
  /** The text with the entries of an older version renewed, and nothing else. */
  renew(text: string | null, record: ConnectRecord | null): Planned;
  /** The text without the app's entries; what they replaced comes back from the record. */
  undo(text: string, record: ConnectRecord | null): string;
  /** Whether nothing is left in a text that `undo` returned. */
  isEmpty(text: string): boolean;
  inspect(text: string | null, record: ConnectRecord | null): Item[];
}

/**
 * Why a file is left as it is: it cannot be read; it is a link that leads nowhere, or one to another
 * link; it, or its folder, is read-only; another program keeps writing it; or the system refused.
 */
export type Trouble =
  "unreadable" | "nowhere" | "chain" | "readOnly" | "folder" | "busy" | "notWritten";

/** A file that could not be changed. */
export interface Refusal {
  path: string;
  why: Trouble;
  /** What the system answered, for `notWritten`. */
  code?: string;
}

export interface Outcome {
  /** The paths that were written or removed. */
  changed: string[];
  failed: Refusal[];
}

export interface Context {
  root: string;
  tool: Tool;
  /** Whether the agent runs now; true when that cannot be told. */
  running?: () => Promise<boolean>;
}

// ---- records --------------------------------------------------------------------------------

const recordsOf = (ctx: Context): string => join(ctx.root, "connect", ctx.tool);

export const recordPath = (ctx: Context, file: string): string =>
  join(recordsOf(ctx), sha256(file).slice(0, 16) + ".json");

/**
 * The record of `file`, null when there is none. It throws when another program holds the record all
 * the time: without it nobody knows what the person had there.
 */
export async function readRecord(ctx: Context, file: string): Promise<ConnectRecord | null> {
  const path = recordPath(ctx, file);
  try {
    const parsed = JSON.parse(await patiently(() => readFile(path, "utf8"))) as ConnectRecord;
    const whole =
      Array.isArray(parsed.members) &&
      typeof parsed.afterSha256 === "string" &&
      typeof parsed.before === "string";
    return whole ? parsed : null;
  } catch (error) {
    if (isHeld(error)) throw error;
    return null;
  }
}

/**
 * The files that have a record. A record begins with the path and can hold megabytes behind it, so
 * only its beginning is parsed: this runs at each start of the window (section 4.3, `keep`).
 */
export async function recordedFiles(ctx: Context): Promise<string[]> {
  const folder = recordsOf(ctx);
  const names = await readdir(folder).catch((): string[] => []);
  const paths = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        const bytes = await patiently(() => readFile(join(folder, name))).catch(() => null);
        const head = bytes?.subarray(0, 64 * 1024).toString("utf8") ?? "";
        const text = /^\{\s*"path":\s*("(?:[^"\\]|\\.)*")/.exec(head)?.[1];
        return text === undefined ? null : (JSON.parse(text) as string);
      }),
  );
  return paths.filter((path) => path !== null && isAbsolute(path)) as string[];
}

/** `<root>/connect/removed/<name>.json`: what the last Disconnect wrote into a file. */
const tracePath = (ctx: Context, file: string) =>
  join(ctx.root, "connect", "removed", sha256(file).slice(0, 16) + ".json");

/**
 * Writes a record or a trace, for this user alone, with its folder and `connect` above it: the hook
 * keeps the notes of Cursor's rules there (section 4.6) and takes no folder that is open to others.
 */
async function writeRecord(file: string, data: Uint8Array | string): Promise<void> {
  for (const folder of [dirname(dirname(file)), dirname(file)]) {
    await mkdir(folder, { recursive: true, mode: PRIVATE_FOLDER });
    await hide(folder, PRIVATE_FOLDER);
  }
  await writeAtomic(file, data, PRIVATE);
}

/** Leaves word for the host that LEMON wrote `data`: it is nobody's change. */
async function leaveTrace(ctx: Context, file: string, data: Uint8Array): Promise<void> {
  const hash = sha256(data);
  const trace = { path: file, existed: true, beforeSha256: hash, afterSha256: hash };
  await writeRecord(tracePath(ctx, file), JSON.stringify(trace, null, 2) + "\n");
}

const sameMember = (a: MemberRecord, b: MemberRecord) =>
  a.at === b.at &&
  "element" in a === "element" in b &&
  JSON.stringify(a.element) === JSON.stringify(b.element);

/** A second Connect keeps the first `before` of a member and remembers what it wrote. */
function mergeMembers(old: MemberRecord[], added: MemberRecord[]): MemberRecord[] {
  const out = [...old];
  for (const member of added) {
    const at = out.findIndex((o) => sameMember(o, member));
    if (at < 0) out.push(member);
    else if ("wrote" in member) out[at] = { ...out[at], at: member.at, wrote: member.wrote };
  }
  return out;
}

// ---- files ----------------------------------------------------------------------------------

async function bytesNow(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
}

/** The bytes of a file, null when there is none. */
export const readBytes = (file: string): Promise<Buffer | null> => patiently(() => bytesNow(file));

/** Removes a file that may be gone already. */
export const remove = (file: string): Promise<void> => patiently(() => rm(file, { force: true }));

/** What the system answered; empty for an error that is not the system's. */
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";

/** There is no such file, or something that is no folder stands where its folder was. */
export const isGone = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes(codeOf(error));

/** The text of a file; one that is not UTF-8 would lose bytes on its way back. */
export function decode(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new SpliceError("The file is not UTF-8.");
  return text;
}

/** Where the bytes of a file are: at its own path, or at the one its link leads to. */
export interface Place {
  path: string;
  /** Null when there is no file yet. */
  stats: Stats | null;
  linked: boolean;
}

/** Finds a file through its link. A link to another link is not followed: whose it is is not clear. */
export async function locate(file: string): Promise<Place | { why: Trouble }> {
  let stats: Stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    return isGone(error) ? { path: file, stats: null, linked: false } : { why: "unreadable" };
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
      return { why: isGone(error) ? "nowhere" : "unreadable" };
    }
  }
  return stats.isFile() ? { path, stats, linked } : { why: "unreadable" };
}

/** What keeps `place` from being replaced: the file is read-only, or its folder is. */
export async function lockOf({
  path,
  stats,
}: Place): Promise<{ why: "readOnly" | "folder"; path: string } | null> {
  const writable = (at: string) =>
    access(at, constants.W_OK).then(
      () => true,
      () => false,
    );
  if (stats && ((stats.mode & 0o222) === 0 || !(await writable(path))))
    return { why: "readOnly", path };
  const missing = await missingFolders(path);
  const folder = dirname(missing[0] ?? path);
  return (await writable(folder)) ? null : { why: "folder", path: folder };
}

/** Why `place` cannot be replaced, or null. */
export const locked = async (place: Place): Promise<Trouble | null> =>
  (await lockOf(place))?.why ?? null;

/** What only its owner may read. */
const PRIVATE = 0o600;
const PRIVATE_FOLDER = 0o700;
const POSIX = process.platform !== "win32";

/** The file is not as it was when the change was planned: it has to be read again. */
class Moved extends Error {}

const sameBytes = (a: Buffer | null, b: Buffer | null) =>
  a === null || b === null ? a === b : a.equals(b);

/**
 * Does `change` to `file` while its bytes are `was`. Who holds the file can be about to write it, so
 * they are looked at again before each new try.
 */
const unmoved = (
  file: string,
  was: Buffer | null | undefined,
  change: () => Promise<void>,
): Promise<void> =>
  patiently(async () => {
    if (was !== undefined && !sameBytes(await bytesNow(file), was)) throw new Moved();
    await change();
  });

/**
 * Writes `file` whole: beside it first, then over it. `like` is the file it replaces, whose mode and
 * (where the system lets us) owner the new one gets, or the mode of a new file. Until it has them
 * only this user can read it. `was` are the bytes the change was made from.
 */
export async function writeAtomic(
  file: string,
  data: Uint8Array | string,
  like: Stats | number | null,
  was?: Buffer | null,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await remove(temp);
  try {
    await writeFile(temp, data, { flag: "wx", mode: like === null ? 0o666 : PRIVATE });
    if (POSIX && like !== null) {
      if (typeof like !== "number") await own(temp, like);
      await chmod(temp, typeof like === "number" ? like : like.mode & 0o7777);
    }
    await unmoved(file, was, () => rename(temp, file));
  } catch (error) {
    await remove(temp).catch(() => undefined);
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

/** A record, or a folder of records, that became readable for others is made private again. */
async function hide(path: string, as = PRIVATE): Promise<void> {
  if (!POSIX) return;
  const mode = await stat(path).then(
    (s) => s.mode,
    () => 0,
  );
  if (mode & 0o077) await chmod(path, as).catch(() => undefined);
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
      if (codeOf(error) !== "ENOENT") return out;
    }
    out.unshift(at);
    const up = dirname(at);
    if (up === at) return out;
    at = up;
  }
}

const TRIES = 5;

/** Runs `change` until the file it changes holds still, `TRIES` times at most. */
export async function settled(
  path: string,
  change: () => Promise<boolean | Trouble>,
): Promise<boolean | Refusal> {
  for (let left = TRIES; left > 0; left--) {
    try {
      const done = await change();
      return typeof done === "boolean" ? done : { path, why: done };
    } catch (error) {
      if (error instanceof SpliceError) return { path, why: "unreadable" };
      if (!(error instanceof Moved)) {
        if (codeOf(error) === "") throw error;
        return { path, why: "notWritten", code: codeOf(error) };
      }
      await delay(20);
    }
  }
  return { path, why: "busy" };
}

async function each(
  specs: FileSpec[],
  change: (spec: FileSpec) => Promise<boolean | Trouble>,
): Promise<Outcome> {
  const out: Outcome = { changed: [], failed: [] };
  for (const spec of specs) {
    const done = await settled(spec.path, () => change(spec));
    if (done === true) out.changed.push(spec.path);
    else if (done !== false) out.failed.push(done);
  }
  return out;
}

// ---- Connect --------------------------------------------------------------------------------

/** The bytes without the app's entries, or as they are when they cannot be read. */
function withoutOurs(spec: FileSpec, bytes: Buffer): Buffer {
  try {
    const text = decode(bytes);
    const left = spec.undo(text, null);
    return left === text ? bytes : Buffer.from(left, "utf8");
  } catch (error) {
    if (error instanceof SpliceError) return bytes;
    throw error;
  }
}

/** Writes one file and its record. `created` are the folders that are missing for it. */
async function connectFile(
  ctx: Context,
  spec: FileSpec,
  how: "connect" | "renew",
  created: string[],
): Promise<boolean | Trouble> {
  const place = await locate(spec.path);
  if ("why" in place) return place.why;
  const before = place.stats && (await readBytes(place.path).catch(() => undefined));
  if (before === undefined) return "unreadable";
  const text = before === null ? null : decode(before);
  const old = before === null ? null : await readRecord(ctx, spec.path);
  const planned = spec[how](text, old);
  const file = recordPath(ctx, spec.path);
  if (planned.text === (text ?? "")) {
    if (old) await hide(file);
    return false;
  }
  const why = await locked(place);
  if (why) return why;
  // Entries of the app from before this record are not the person's: the record is about the file
  // without them, so that Disconnect does not bring them back.
  const theirs = before !== null && !spec.whole ? withoutOurs(spec, before) : before;
  const members =
    !old && theirs !== null && theirs !== before
      ? spec.connect(decode(theirs), null).members
      : planned.members;
  const after = Buffer.from(planned.text, "utf8");
  const afterSha = sha256(after);
  const record: ConnectRecord = old
    ? {
        ...old,
        afterSha256: before && sha256(before) === old.afterSha256 ? afterSha : old.afterSha256,
        wroteSha256: afterSha,
        members: mergeMembers(old.members, members),
      }
    : {
        path: spec.path,
        existed: theirs !== null,
        before: theirs !== null && theirs.length <= MAX_BEFORE ? theirs.toString("base64") : "",
        beforeSha256: sha256(theirs ?? ""),
        afterSha256: afterSha,
        wroteSha256: afterSha,
        members,
        ...(created.length > 0 ? { created } : {}),
      };
  const earlier = await readBytes(file);
  await writeRecord(file, JSON.stringify(record, null, 2) + "\n");
  try {
    await writeAtomic(place.path, after, place.stats ?? (spec.secret ? PRIVATE : null), before);
  } catch (error) {
    // Without the change the record would say something that is not so.
    await (earlier ? writeRecord(file, earlier) : remove(file)).catch(() => undefined);
    if (before === null) await removeFolders(created);
    throw error;
  }
  await remove(tracePath(ctx, spec.path));
  return true;
}

/**
 * Connects each file, or with `renew` changes only what an older version left in it. A file whose
 * text does not change is not written and its record is not touched.
 */
export async function connectFiles(
  ctx: Context,
  specs: FileSpec[],
  how: "connect" | "renew" = "connect",
): Promise<Outcome> {
  // Looked up before the first write: the first file creates the folders, and every record of a
  // file in them lists them, so the last one removed takes them away.
  const missing = new Map<string, string[]>();
  for (const { path } of specs) missing.set(path, await missingFolders(path));
  return each(specs, (spec) => connectFile(ctx, spec, how, missing.get(spec.path) ?? []));
}

// ---- Disconnect -----------------------------------------------------------------------------

/** Removes the folders Connect created, up to the first that something else is in. */
async function removeFolders(created: string[]): Promise<void> {
  for (const folder of [...created].reverse()) {
    try {
      await patiently(() => rmdir(folder));
    } catch (error) {
      if (codeOf(error) !== "ENOENT") return;
    }
  }
}

/** What Disconnect leaves in a file: its new bytes, null for none, undefined to leave it alone. */
async function leftOf(
  ctx: Context,
  spec: FileSpec,
  { linked }: Place,
  bytes: Buffer,
  record: ConnectRecord | null,
): Promise<Buffer | null | undefined> {
  const asWritten = record !== null && sha256(bytes) === record.afterSha256;
  if (asWritten && !record.existed && !linked) return null;
  if (asWritten && record.existed && !(spec.live && (await (ctx.running?.() ?? true)))) {
    const original = Buffer.from(record.before, "base64");
    // The bytes of a very long file are not in its record.
    if (sha256(original) === record.beforeSha256) return withoutOurs(spec, original);
  }
  const text = decode(bytes);
  const left = spec.undo(text, record);
  if (left === text) return undefined;
  const made = spec.whole || record?.existed === false;
  // A link that somebody put in the place of the file is theirs, and so is what it leads to.
  if (made && !linked && spec.isEmpty(left)) return null;
  return linked && spec.whole ? undefined : Buffer.from(left, "utf8");
}

async function disconnectFile(ctx: Context, spec: FileSpec): Promise<boolean | Trouble> {
  const record = await readRecord(ctx, spec.path);
  const place = await locate(spec.path);
  const forget = () => remove(recordPath(ctx, spec.path));
  if ("why" in place) {
    if (place.why === "nowhere") {
      // What the link led to is gone, and the app's entries with it.
      await forget();
      return false;
    }
    // Without a record only a file that holds entries of the app matters.
    const bytes = record ? null : await readBytes(spec.path).catch(() => null);
    return !record && (bytes === null || !bytes.includes("lemonade")) ? false : place.why;
  }
  const bytes = place.stats && (await readBytes(place.path).catch(() => undefined));
  if (bytes === undefined) return record ? "unreadable" : false;
  if (bytes === null) {
    await forget();
    if (record) await removeFolders(record.created ?? []);
    return false;
  }
  let data: Buffer | null | undefined;
  try {
    data = await leftOf(ctx, spec, place, bytes, record);
  } catch (error) {
    // Somebody else's broken file is not the app's business.
    if (error instanceof SpliceError && !record && !bytes.includes("lemonade")) return false;
    throw error;
  }
  if (data !== undefined) {
    const why = await locked(place);
    if (why) return why;
  }
  if (data === null) {
    await unmoved(place.path, bytes, () => rm(place.path, { force: true }));
    if (record) await removeFolders(record.created ?? []);
    // The folder of a skill is the app's; without a record only its name says so.
    if (spec.whole && basename(dirname(place.path)) === "lemon")
      await patiently(() => rmdir(dirname(place.path))).catch(() => undefined);
  } else if (data) {
    await leaveTrace(ctx, spec.path, data);
    await writeAtomic(place.path, data, place.stats, bytes);
  }
  await forget();
  return data !== undefined;
}

export const disconnectFiles = (ctx: Context, specs: FileSpec[]): Promise<Outcome> =>
  each(specs, (spec) => disconnectFile(ctx, spec));
