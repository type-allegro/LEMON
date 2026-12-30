// How the files of an agent stand (docs/desktop.md sections 4.1 to 4.5), read from the disk at once
// and without a process.
import { readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { AgentFile, AgentState } from "../../shared/bridge.ts";
import { isHeld, patiently } from "../files.ts";
import type { Platform } from "../host/paths.ts";
import { t } from "../../ui/l10n/index.ts";
import type { Call } from "./calls.ts";
import { hookTrust, trustOf } from "./codex.ts";
import { isOurHook } from "./command.ts";
import type { Folder } from "./folders.ts";
import { SpliceError } from "./jsonc.ts";
import {
  locate,
  locked,
  readRecord,
  type Context,
  type FileSpec,
  type Item,
  type Trouble,
} from "./restore.ts";
import { isExcluded, ruleState, type RuleNote } from "./rules.ts";
import { isObject } from "./text.ts";
import { problemWords } from "./words.ts";

/** A path as people read it, with `~` for the home folder. */
export function shown(path: string, home: string): string {
  if (path === home) return "~";
  return path.startsWith(home.endsWith(sep) ? home : home + sep)
    ? "~" + sep + path.slice(home.length).replace(/^[\\/]+/, "")
    : path;
}

/**
 * The entries of a file. The record is long for a long file, so it is read only when an entry is
 * not as this version writes it.
 */
export async function itemsOf(ctx: Context, spec: FileSpec, text: string | null): Promise<Item[]> {
  const items = spec.inspect(text, null);
  if (items.every(({ state }) => state === "ok")) return items;
  const record = await readRecord(ctx, spec.path);
  return record ? spec.inspect(text, record) : items;
}

const readText = (path: string): Promise<string> => patiently(() => readFile(path, "utf8"));

/** The text of a file, null when there is none, or why it cannot be read. */
async function textOf(path: string): Promise<string | null | { why: Trouble }> {
  const place = await locate(path);
  if ("why" in place && place.why !== "chain") return place;
  try {
    return "why" in place || place.stats ? await readText(path) : null;
  } catch {
    return { why: "unreadable" };
  }
}

function stateOf(items: readonly Item[]): AgentFile["state"] {
  if (items.every(({ state }) => state === "ok")) return "connected";
  if (items.some(({ state }) => state === "kept")) return "kept";
  return items.every(({ state }) => state === "absent") ? "absent" : "older";
}

export async function fileState(ctx: Context, spec: FileSpec, home: string): Promise<AgentFile> {
  const file = { path: shown(spec.path, home), adds: spec.adds };
  const problem = (why: Trouble) => problemWords({ path: spec.path, why });
  const text = await textOf(spec.path);
  if (text !== null && typeof text !== "string")
    return { ...file, state: "absent", problem: problem(text.why) };
  let items: Item[];
  try {
    items = await itemsOf(ctx, spec, text);
  } catch (error) {
    if (!(error instanceof SpliceError || isHeld(error))) throw error;
    // Nobody can tell the entries of a broken file apart, or those that are not as this version writes
    // them without their record, but whether LEMON is in it can be seen.
    const state = text?.includes("lemonade-host") ? "older" : "absent";
    return { ...file, state, problem: problem(isHeld(error) ? "busy" : "unreadable") };
  }
  const state = stateOf(items);
  if (state === "connected" || state === "kept") return { ...file, state, problem: null };
  // What would stop Connect is said before the person tries.
  const place = await locate(spec.path);
  const why = "why" in place ? place.why : await locked(place);
  if (why) return { ...file, state, problem: problem(why) };
  const changed = items.some((item) => item.state === "changed");
  return { ...file, state, problem: changed ? t("connect.problem.changed") : null };
}

/**
 * Whether an agent is connected, by all its files. The skill alone does not make it so: the
 * published extension can put the app's text back when it leaves (section 2.4).
 */
export function connectedBy(files: readonly AgentFile[]): AgentState["connected"] {
  const ours = files.filter(({ state }) => state === "connected" || state === "older");
  if (ours.every(({ adds }) => adds.includes("skill"))) return "no";
  return files.every(({ state }) => state === "connected" || state === "kept") ? "yes" : "part";
}

/** A rule that is held now is the one the hook wrote, as far as anybody knows. */
const RULE_STATES = {
  ours: "connected",
  held: "connected",
  gone: "absent",
  changed: "kept",
} as const;

/** The projects with a rule of LEMON, each as a folder with the two files of its note. */
export function ruleFolders(
  notes: readonly RuleNote[],
  home: string,
): Promise<AgentState["folders"]> {
  return Promise.all(
    notes.map(async (note) => {
      const rule = await ruleState(note);
      const files: AgentFile[] = [
        {
          path: shown(note.path, home),
          adds: ["rule"],
          state: RULE_STATES[rule],
          problem: null,
        },
      ];
      if (note.exclude)
        files.push({
          path: shown(note.exclude, home),
          adds: ["rule"],
          state: (await isExcluded(note)) ? "connected" : "absent",
          problem: null,
        });
      // `<project>/.cursor/rules/lemonade.mdc`
      return { path: shown(join(note.path, "..", "..", ".."), home), files };
    }),
  );
}

/** Whether a call came from a hook of this folder after the last change of its `hooks.json`. */
async function ranSince(folder: Folder, file: string, calls: readonly Call[]): Promise<boolean> {
  const { mtimeMs } = await stat(file);
  const here = await realpath(folder.path);
  const inFolder = async ({ config }: Call) =>
    config === null ? folder.standard : (await realpath(config).catch(() => null)) === here;
  const later = calls.filter((call) => call.byHook && call.called > mtimeMs);
  return (await Promise.all(later.map(inFolder))).includes(true);
}

/**
 * Whether Codex runs the hooks of one settings folder (section 4.5). A hook that ran is the proof
 * where the record of Codex names none of them; otherwise the record decides, for a hook that ran says
 * nothing of another one whose limit has changed. Null when no hook of LEMON is there.
 */
export async function folderTrust(
  folder: Folder,
  calls: readonly Call[],
  platform: Platform,
): Promise<AgentState["trust"] | null> {
  const file = join(folder.path, "hooks.json");
  try {
    const hooks = await readText(file);
    const config = await readText(join(folder.path, "config.toml")).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    const files = [file, await realpath(file)];
    const trust = hookTrust({ files, hooks, config, windows: platform === "win32" });
    if (trust && Object.keys(trust).length === 0) return null;
    const isOnRecord = trust !== null && Object.values(trust).includes("ok");
    return !isOnRecord && (await ranSince(folder, file, calls)) ? "ok" : trustOf(trust);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "unknown";
  }
}

/**
 * Whether Cursor ran a hook of LEMON after its `hooks.json` was written (section 4.6): a window of
 * Cursor that was open then has to be reloaded first. Null when no hook of LEMON is there.
 */
export async function folderHeard(
  folder: Folder,
  calls: readonly Call[],
): Promise<AgentState["trust"] | null> {
  const file = join(folder.path, "hooks.json");
  try {
    const { hooks }: { hooks?: unknown } = JSON.parse(await readText(file));
    if (!isObject(hooks) || !Object.values(hooks).flat().some(isOurHook)) return null;
    return (await ranSince(folder, file, calls)) ? "ok" : "needed";
  } catch {
    return null;
  }
}

/** The worst of several folders: one that needs the person is what the window has to say. */
export function worstTrust(all: readonly (AgentState["trust"] | null)[]): AgentState["trust"] {
  if (all.includes("needed")) return "needed";
  return all.includes("unknown") ? "unknown" : "ok";
}
