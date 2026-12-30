// What repairs a settings file of an agent that Connect could not write, and the repairs themselves
// (docs/inside.md section 10, `Repairs (37)`): the right to write it, and its text for the view that
// opens it. Which files there are is known by index.ts, which hands over one it found.
import { chmod, stat } from "node:fs/promises";
import type { ConnectResult } from "../../shared/bridge.ts";
import type { Coded } from "../../shared/journal.ts";
import { isHeld } from "../files.ts";
import type { HostError } from "../host/client.ts";
import type { Platform } from "../host/paths.ts";
import { coded, refusal } from "../update/words.ts";
import { SpliceError } from "./jsonc.ts";
import {
  decode,
  locate,
  lockOf,
  locked,
  readBytes,
  settled,
  writeAtomic,
  type FileSpec,
  type Refusal,
} from "./restore.ts";
import { sha256 } from "./text.ts";
import { problemSaid } from "./words.ts";

/** Files up to this size are edited in LEMON, as in a project. */
export const MOST = 1024 * 1024;

/** Whose files this program may change. */
export interface Rights {
  platform: Platform;
  /** The user this program runs as, null on Windows, where Node knows none. */
  uid: number | null;
  /** The system's own, unless a test looks at what is asked of it. */
  chmod?: (path: string, mode: number) => Promise<void>;
}

export type Repair = Pick<ConnectResult["failed"][number], "repair" | "line">;

// ---- the sentences --------------------------------------------------------------------------

const UNKNOWN = coded(
  "agentFile.refused.unknown",
  "LEMON does not find this file among the settings files of the agent.",
);
const GONE = coded("agentFile.refused.gone", "This file does not exist any more.");
const LARGE = coded("agentFile.refused.large", "Files above 1 MB cannot be edited here.");
const NO_TEXT = coded(
  "agentFile.refused.noText",
  "This file is not a text in UTF-8, so it cannot be edited here.",
);
const CHANGED = coded(
  "agentFile.refused.changed",
  "This file changed after it was opened, so nothing was saved.",
);
const NOT_YOURS = coded(
  "agentFile.refused.notYours",
  "This file or its folder belongs to somebody else, so LEMON does not change who may write it.",
);
const noRight = (code: string) =>
  coded("agentFile.refused.right", `The system did not make this file writable (${code}).`, {
    code,
  });
const notRead = (code: string) =>
  coded("agentFile.refused.read", `The system did not let LEMON read this file (${code}).`, {
    code,
  });
/** All of them, for the test that compares them with the texts of the app. */
export const SENTENCES: readonly Coded[] = [
  ...[UNKNOWN, GONE, LARGE, NO_TEXT, CHANGED, NOT_YOURS],
  ...[noRight("EPERM"), notRead("EACCES")],
];

export const unknownFile = (): HostError => refusal("not_found", UNKNOWN);

/** Why a file is left as it is, in the words Connect has for it. */
const left = (why: Refusal["why"], path: string, code = ""): HostError =>
  refusal("conflict", problemSaid({ path, why, code }));

const codeOf = (error: unknown): string =>
  (error as NodeJS.ErrnoException | null)?.code ?? String(error);

// ---- what repairs a failure -----------------------------------------------------------------

/** The text of a file as a field can hold it and give it back, null when it is none. */
function textIn(bytes: Buffer): string | null {
  try {
    const text = decode(bytes);
    return text.includes("\0") ? null : text;
  } catch (error) {
    if (error instanceof SpliceError) return null;
    throw error;
  }
}

/**
 * Whether the person owns what keeps the file from being written, and lacks only the right to write
 * it. Windows names no owner to Node: there it is the read-only mark, which the system lets nobody
 * take away who may not change the file.
 */
async function canGive(path: string, { platform, uid }: Rights): Promise<number | null> {
  const { uid: owner, mode } = await stat(path);
  const isTheirs = platform === "win32" || owner === uid;
  return isTheirs && (mode & 0o200) === 0 ? mode : null;
}

async function ofLocked(spec: FileSpec, rights: Rights): Promise<Repair | null> {
  const place = await locate(spec.path);
  if ("why" in place) return null;
  const lock = await lockOf(place);
  return lock && (await canGive(lock.path, rights)) !== null ? { repair: "writable" } : null;
}

/** A file that could not be read is read once more: what is wrong with it, and where. */
async function ofUnreadable(spec: FileSpec, { platform }: Rights): Promise<Repair | null> {
  const place = await locate(spec.path);
  if ("why" in place) return null;
  if ((place.stats?.size ?? 0) > MOST) return null;
  let bytes: Buffer | null;
  try {
    bytes = await readBytes(place.path);
  } catch (error) {
    return isHeld(error, platform) ? { repair: "again" } : null;
  }
  const text = bytes && textIn(bytes);
  if (bytes && text === null) return null;
  try {
    spec.connect(text, null);
  } catch (error) {
    if (!(error instanceof SpliceError)) throw error;
    return { repair: "open", ...(error.line === undefined ? {} : { line: error.line }) };
  }
  return { repair: "again" };
}

/** What repairs `failure` of Connect, null where nothing here does. */
export async function repairOf(
  spec: FileSpec,
  failure: Refusal,
  rights: Rights,
): Promise<Repair | null> {
  const { why, code } = failure;
  try {
    if (why === "readOnly" || why === "folder") return await ofLocked(spec, rights);
    if (why === "unreadable") return await ofUnreadable(spec, rights);
  } catch (error) {
    // The file went away while it was looked at: the sentence stays, and nothing is offered.
    if (typeof (error as NodeJS.ErrnoException).code !== "string") throw error;
    return null;
  }
  return why === "busy" || isHeld({ code }, rights.platform) ? { repair: "again" } : null;
}

// ---- the repairs ----------------------------------------------------------------------------

/**
 * `Make it writable`: the owner's right to write the file, or its folder when that is what keeps it.
 * Nothing beside it changes. What is in the way of it otherwise is said by the next Connect.
 */
export async function makeWritable(spec: FileSpec, rights: Rights): Promise<void> {
  const place = await locate(spec.path);
  const lock = "why" in place ? null : await lockOf(place);
  if (!lock) return;
  const mode = await canGive(lock.path, rights);
  if (mode === null) throw refusal("unsupported", NOT_YOURS);
  try {
    await (rights.chmod ?? chmod)(lock.path, (mode & 0o7777) | 0o200);
  } catch (error) {
    throw refusal("internal", noRight(codeOf(error)));
  }
}

/** `Open it`: the text of the file and the SHA-256 of its bytes. */
export async function readFileOf(spec: FileSpec): Promise<{ text: string; hash: string }> {
  const place = await locate(spec.path);
  if ("why" in place) throw left(place.why, spec.path);
  if ((place.stats?.size ?? 0) > MOST) throw refusal("invalid", LARGE);
  let bytes: Buffer | null;
  try {
    bytes = await readBytes(place.path);
  } catch (error) {
    throw refusal("internal", notRead(codeOf(error)));
  }
  if (bytes === null) throw refusal("not_found", GONE);
  const text = textIn(bytes);
  if (text === null) throw refusal("invalid", NO_TEXT);
  return { text, hash: sha256(bytes) };
}

/** `Save`: writes `text` in the place of the bytes with the hash `was`, and answers the new hash. */
export async function saveFileOf(spec: FileSpec, text: string, was: string): Promise<string> {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > MOST) throw refusal("invalid", LARGE);
  const done = await settled(spec.path, async () => {
    const place = await locate(spec.path);
    if ("why" in place) return place.why;
    const now = await readBytes(place.path);
    if (now === null || sha256(now) !== was) return false;
    const why = await locked(place);
    if (why) return why;
    await writeAtomic(place.path, bytes, place.stats, now);
    return true;
  });
  if (done === false) throw refusal("stale", CHANGED);
  if (done !== true) throw left(done.why, done.path, done.code);
  return sha256(bytes);
}
