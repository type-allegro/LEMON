// Claude Code's .claude.json in a demo with the real agents. Every live Claude Code session of the
// account writes this one file (counters, the trust and the settings of its own project), so putting
// back the bytes of before a run would drop what another session wrote meanwhile. The demo takes out
// only what the run added: the members whose key is the run's folder or a path below it (the projects
// of its workspaces and worktrees, with LEMON's server in them) and a server "lemon" that points into
// the run's folder. Every other byte stays. The comparison names members of the file, never their
// values and never another project. The code is G8-GAPSCAN-1's
// (tests/ext/evidence/driver/shared.cjs).
import fs from "node:fs";
import path from "node:path";

const slashes = (text) => text.replaceAll("\\", "/");
const under = (key, folder) => (slashes(key) + "/").startsWith(slashes(folder) + "/");
/** Whether JSON text names the folder anywhere (a key, a path in a value). */
const names = (json, folder) =>
  json.includes(JSON.stringify(folder).slice(1, -1)) || json.includes(slashes(folder));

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

/** The members of the object that opens at `open`: key, and where the member and its value lie. */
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

/** The text without the first member the run added, or null when there is none. */
function withoutOne(text, folder, open = skip(text, 0), parent = "") {
  if (text[open] !== "{") return null;
  const list = membersOf(text, open);
  for (const [i, m] of list.entries()) {
    const own =
      under(m.key, folder) ||
      (parent === "mcpServers" && m.key === "lemon" && names(text.slice(m.value, m.to), folder));
    if (own) {
      if (list[i + 1]) return text.slice(0, m.from) + text.slice(list[i + 1].from);
      if (list[i - 1]) return text.slice(0, list[i - 1].to) + text.slice(m.to);
      return text.slice(0, open + 1) + text.slice(skip(text, m.to));
    }
    const inner = withoutOne(text, folder, m.value, m.key);
    if (inner !== null) return inner;
  }
  return null;
}

/** The text without everything the run added, and how many members that were. */
export function withoutRun(text, folder) {
  JSON.parse(text); // It throws on text that is not JSON: nothing is spliced then.
  let left = text;
  let taken = 0;
  for (let next = withoutOne(left, folder); next !== null; next = withoutOne(left, folder)) {
    left = next;
    taken += 1;
  }
  return { text: left, taken };
}

/**
 * Compares two states of the file member by member, without the projects of others: how many of the
 * other members are the same, the names of those that differ, the run's own projects in each, whether
 * the second still names the run's folder, and how many projects of others are gone in it.
 */
export function compare(before, after, folder) {
  const [a, b] = [JSON.parse(before), JSON.parse(after)];
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== "projects");
  const equal = (k) => JSON.stringify(a[k]) === JSON.stringify(b[k]);
  const own = (doc) => Object.entries(doc.projects ?? {}).filter(([k]) => under(k, folder));
  const others = Object.keys(a.projects ?? {}).filter((k) => !under(k, folder));
  return {
    same: keys.filter(equal).length,
    changed: keys.filter((k) => k in a && k in b && !equal(k)),
    added: keys.filter((k) => !(k in a)),
    removed: keys.filter((k) => !(k in b)),
    ownBefore: own(a).length,
    ownAfter: own(b).length,
    lemonAfter: own(b).some(([, project]) => project?.mcpServers?.lemon !== undefined),
    namesRun: names(after, folder),
    lost: others.filter((k) => !(k in (b.projects ?? {}))).length,
  };
}

/** How many MCP servers "lemon" of this run the text registers, for all folders and for the run's. */
export function lemonServers(text, folder) {
  const doc = JSON.parse(text);
  const own = Object.entries(doc.projects ?? {}).filter(([key]) => under(key, folder));
  return [doc, ...own.map(([, project]) => project)].filter(
    ({ mcpServers }) => mcpServers?.lemon && names(JSON.stringify(mcpServers.lemon), folder),
  ).length;
}

/** The comparison in words, for the demo's log. */
export function compareWords(c) {
  const list = (what, keys) => (keys.length ? [`${what}: ${keys.join(", ")}`] : []);
  return [
    `${c.same} members the same`,
    ...list("changed", c.changed),
    ...list("added", c.added),
    ...list("removed", c.removed),
    `projects of this run: ${c.ownBefore} before, ${c.ownAfter} after`,
    ...(c.lost > 0 ? [`projects of others gone: ${c.lost}`] : []),
  ].join("; ");
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Takes what the run added out of the file as it is now. The new text is written only when the file
 * still holds what was read (else it is read again), and the file is looked at again afterwards: a
 * session that had read it earlier may have written the run's entries back. Synchronous, because
 * the demo restores on process exit. `between` runs between read and write, for a test.
 */
export function takeOut(file, folder, { between = () => undefined, settleMs = 400 } = {}) {
  const target = fs.realpathSync(file);
  const mode = fs.statSync(target).mode & 0o777;
  const temporary = path.join(path.dirname(target), `.claude.json.${process.pid}.lemon-demo`);
  let taken = 0;
  let quiet = 0;
  for (let attempt = 0; attempt < 100 && quiet < 2; attempt += 1) {
    const read = fs.readFileSync(target);
    let next;
    try {
      next = withoutRun(read.toString("utf8"), folder);
    } catch {
      pause(100); // Another session is writing it.
      continue;
    }
    if (next.taken === 0) {
      quiet += 1;
      if (quiet < 2) pause(settleMs);
      continue;
    }
    quiet = 0;
    try {
      fs.writeFileSync(temporary, next.text, { mode });
      fs.chmodSync(temporary, mode);
      between();
      if (!fs.readFileSync(target).equals(read)) continue;
      fs.renameSync(temporary, target);
      taken += next.taken;
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  if (quiet < 2)
    throw new Error("the file did not come to rest: the run's entries may still be in it");
  return taken;
}
