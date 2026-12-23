// What the real Claude Code writes down about the run's own sessions in the person's home, and how it
// is taken out again. Every live Claude Code session of the account writes .claude.json, so the file
// is never put back: only the projects whose folder is the run's are spliced out, and every other
// byte stays (the evidence driver does the same, tests/ext/evidence/driver/shared.cjs). Nothing of
// the file is printed, and no credential file is touched.
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { removeFolder, sleep } from "./machine.mjs";

const slashes = (text) => text.replaceAll("\\", "/");
const under = (key, folder) => (slashes(key) + "/").startsWith(slashes(folder) + "/");

/** The end (exclusive) of the JSON value that starts at `at`. The text is valid JSON. */
function valueEnd(text, at) {
  if (text[at] === '"') {
    let i = at + 1;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    return i + 1;
  }
  if (text[at] !== "{" && text[at] !== "[") {
    let i = at;
    while (i < text.length && !/[\s,\]}]/.test(text[i])) i += 1;
    return i;
  }
  let depth = 0;
  for (let i = at; i < text.length;) {
    if (text[i] === '"') {
      i = valueEnd(text, i);
      continue;
    }
    if (text[i] === "{" || text[i] === "[") depth += 1;
    if ((text[i] === "}" || text[i] === "]") && --depth === 0) return i + 1;
    i += 1;
  }
  return text.length;
}

const skip = (text, at) => {
  let i = at;
  while (/\s/.test(text[i] ?? "")) i += 1;
  return i;
};

/** The members of the object that opens at `open`: the key, where the member and its value lie. */
function membersOf(text, open) {
  const out = [];
  let i = skip(text, open + 1);
  while (text[i] !== "}") {
    const keyEnd = valueEnd(text, i);
    const value = skip(text, skip(text, keyEnd) + 1);
    const to = valueEnd(text, value);
    out.push({ key: JSON.parse(text.slice(i, keyEnd)), from: i, value, to });
    i = skip(text, to);
    if (text[i] === ",") i = skip(text, i + 1);
  }
  return out;
}

/** The text without the first member whose key is the folder or below it, or null without one. */
function withoutOne(text, folder, open = skip(text, 0)) {
  if (text[open] !== "{") return null;
  const list = membersOf(text, open);
  for (const [i, m] of list.entries()) {
    if (under(m.key, folder)) {
      if (list[i + 1]) return text.slice(0, m.from) + text.slice(list[i + 1].from);
      if (list[i - 1]) return text.slice(0, list[i - 1].to) + text.slice(m.to);
      return text.slice(0, open + 1) + text.slice(skip(text, m.to));
    }
    const inner = withoutOne(text, folder, m.value);
    if (inner !== null) return inner;
  }
  return null;
}

/** The text without the run's entries, and how many they were. Throws on text that is not JSON. */
export function withoutRun(text, folder) {
  JSON.parse(text);
  let left = text;
  let taken = 0;
  for (let next = withoutOne(left, folder); next !== null; next = withoutOne(left, folder)) {
    left = next;
    taken += 1;
  }
  return { text: left, taken };
}

/**
 * Takes the run's entries out of the file as it is now. The new text is written only when the file
 * still holds what was read, and the file is looked at again afterwards: a session that had read it
 * earlier may have written the entries back. `between` is for the test: it runs before the write.
 */
export async function takeOut(file, folder, { between = () => undefined, settleMs = 400 } = {}) {
  if (!existsSync(file)) return 0;
  const target = realpathSync(file);
  const mode = statSync(target).mode & 0o777;
  const temporary = join(dirname(target), ".claude.json." + process.pid + ".lemon-remote-real");
  let taken = 0;
  let quiet = 0;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const read = readFileSync(target);
    let next;
    try {
      next = withoutRun(read.toString("utf8"), folder);
    } catch {
      await sleep(100); // Another session is writing it.
      continue;
    }
    if (next.taken === 0) {
      quiet += 1;
      if (quiet === 2) return taken;
      await sleep(settleMs);
      continue;
    }
    quiet = 0;
    try {
      writeFileSync(temporary, next.text, { mode });
      chmodSync(temporary, mode);
      between();
      if (!readFileSync(target).equals(read)) continue;
      renameSync(temporary, target);
      taken += next.taken;
    } catch (error) {
      // Windows refuses to replace a file another session has open at that moment.
      if (!["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      await sleep(100);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  throw new Error(".claude.json did not come to rest: entries of the run may still be in it");
}

/** Where Claude Code keeps more about one session, in files or folders that start with its ID. */
const BY_SESSION = ["file-history", "session-env", "tasks", "todos", "debug"];

/**
 * Removes what Claude Code kept of the run's own sessions: the transcript folders named after the
 * run's folder, and what lies elsewhere under the IDs of exactly those sessions.
 */
export async function removeSessions(claudeFolder, runName) {
  const projects = join(claudeFolder, "projects");
  if (!existsSync(projects)) return { folders: 0, sessions: 0 };
  const own = readdirSync(projects).filter((name) => name.includes(runName));
  const ids = own
    .flatMap((name) => readdirSync(join(projects, name)))
    .map((name) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(name)?.[0])
    .filter(Boolean);
  const sessions = new Set(ids);
  for (const name of own) await removeFolder(join(projects, name));
  for (const kind of BY_SESSION) {
    const folder = join(claudeFolder, kind);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder))
      if ([...sessions].some((id) => name.startsWith(id)))
        rmSync(join(folder, name), { recursive: true, force: true });
  }
  return { folders: own.length, sessions: sessions.size };
}
