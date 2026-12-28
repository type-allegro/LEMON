// The rule LEMON's hook writes into a project for Cursor (docs/desktop.md section 4.6). Connect does
// not write it; the settings page lists it and Disconnect takes it back, by the hook's notes.
import { lstat, readFile, readdir, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { isHeld, patiently } from "../files.ts";
import {
  isGone,
  locate,
  locked,
  readBytes,
  remove,
  settled,
  writeAtomic,
  type Refusal,
  type Trouble,
} from "./restore.ts";
import { isObject, sha256 } from "./text.ts";

/** `<root>/connect/cursor/rules/<16 hex>.json`. */
export interface RuleNote {
  /** The note itself. */
  file: string;
  /** The rule file, and the SHA-256 of the text the hook wrote. */
  path: string;
  sha256: string;
  /** The exclude file of the project's Git with the line in it, null in a project without Git. */
  exclude: string | null;
  line: string;
  /** Before the line there was no exclude file, or its last line had no end. */
  was: "missing" | "open" | null;
}

export async function readNotes(root: string): Promise<RuleNote[]> {
  const folder = join(root, "connect", "cursor", "rules");
  const names = await readdir(folder).catch((): string[] => []);
  const notes: RuleNote[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    const file = join(folder, name);
    try {
      const note: unknown = JSON.parse(await patiently(() => readFile(file, "utf8")));
      if (!isObject(note) || typeof note.path !== "string" || !isAbsolute(note.path)) continue;
      const exclude = typeof note.exclude === "string" && isAbsolute(note.exclude);
      notes.push({
        file,
        path: note.path,
        sha256: String(note.sha256),
        exclude: exclude ? (note.exclude as string) : null,
        line: typeof note.line === "string" ? note.line : "",
        was: note.was === "missing" || note.was === "open" ? note.was : null,
      });
    } catch {
      // Half written, or not a note.
    }
  }
  return notes;
}

/** `gone`, `ours`, `changed` by somebody since the hook wrote it, or `held` by another program. */
export async function ruleState({ path, sha256: hash }: RuleNote) {
  try {
    if (!(await lstat(path)).isFile()) return "changed";
    return sha256(await patiently(() => readFile(path))) === hash ? "ours" : "changed";
  } catch (error) {
    if (isHeld(error)) return "held";
    return isGone(error) ? "gone" : "changed";
  }
}

/** The text without `line`, in the line ends it has. */
export const withoutLine = (text: string, line: string): string =>
  text
    .split(/(?<=\n)/)
    .filter((one) => one.replace(/\r?\n$/, "") !== line)
    .join("");

/** `withoutLine`, and the end that the line gave the one before it, unless something follows. */
function withoutAdded(text: string, { line, was }: Pick<RuleNote, "line" | "was">): string {
  const added = `\n${line}\n`;
  const open = was === "open" && text.endsWith(added) ? text.slice(0, -added.length) : text;
  return withoutLine(open, line);
}

export async function isExcluded({ exclude, line }: RuleNote): Promise<boolean> {
  const text =
    exclude && line ? await patiently(() => readFile(exclude, "utf8")).catch(() => "") : "";
  return withoutLine(text, line) !== text;
}

async function removeRule(note: RuleNote): Promise<boolean | Trouble> {
  const state = await ruleState(note);
  // Whose it is shows when it can be read, and its note stays until then.
  if (state === "held") return "busy";
  if (state !== "ours") return false;
  const place = await locate(note.path);
  const why = "why" in place ? place.why : await locked(place);
  if (why) return why;
  await remove(note.path);
  // `.cursor/rules` and `.cursor` when nothing else is in them.
  const rules = dirname(note.path);
  await patiently(() => rmdir(rules))
    .then(() => patiently(() => rmdir(dirname(rules))))
    .catch(() => undefined);
  return true;
}

async function removeLine(exclude: string, note: RuleNote): Promise<boolean | Trouble> {
  const place = await locate(exclude);
  if ("why" in place) return place.why === "nowhere" ? false : place.why;
  const bytes = await readBytes(place.path);
  // Bytes that are no UTF-8 stay as they are this way.
  const text = bytes?.toString("latin1") ?? "";
  const line = Buffer.from(note.line, "utf8").toString("latin1");
  const left = withoutAdded(text, { line, was: note.was });
  if (left === text) return false;
  const why = await locked(place);
  if (why) return why;
  if (left === "" && note.was === "missing") {
    await remove(place.path);
    return true;
  }
  await writeAtomic(place.path, Buffer.from(left, "latin1"), place.stats, bytes);
  return true;
}

/** What `removeRules` could not take back. `changed`: the person's now, so it stays. */
export type RuleRefusal = Refusal | { path: string; why: "changed" };

/** Takes back the rule of every project. A note goes unless something of it has to be tried again. */
export async function removeRules(root: string): Promise<RuleRefusal[]> {
  const failed: RuleRefusal[] = [];
  // Of the lines in one exclude file the first knows how the file was, which shows when no other is left.
  const isFirst = (note: RuleNote) => Number(note.was !== null);
  for (const note of (await readNotes(root)).sort((a, b) => isFirst(a) - isFirst(b))) {
    const changed = (await ruleState(note)) === "changed";
    const { exclude, line } = note;
    const done = [await settled(note.path, () => removeRule(note))];
    if (exclude && line) done.push(await settled(exclude, () => removeLine(exclude, note)));
    const refused = done.filter((one) => typeof one !== "boolean");
    failed.push(...refused);
    if (changed) failed.push({ path: note.path, why: "changed" });
    if (refused.length === 0) await remove(note.file);
  }
  return failed;
}
