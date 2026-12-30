// Shared helpers of the G3 audit scripts (docs/audit/G3-AUDIT-1.md). Not a test file itself.
//
// Every host starts through tests/host.mjs, which sets LEMON_EXTERNAL_PROVIDERS=off for the host
// process. Nothing here passes that variable, so no script can turn external providers on.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { binary, serve, scratch } from "../host.mjs";
import { end, processes as running, ready, table } from "../win/processes.mjs";

const WINDOWS = process.platform === "win32";
/** A Mac has no /proc: `ps` lists its processes, and `lsof` says where one works. */
const MAC = process.platform === "darwin";
export { delay, randomUUID };
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export const BUDGET = 256 * 1024;
export const local = { provider: "local", model: null };

/**
 * A second reader on the host connection that keeps the whole error object and every raw reply
 * line. tests/host.mjs rejects with the message only.
 */
function attach(server, transcript) {
  const waiting = new Map();
  const child = server.client.child;
  createInterface({ input: child.stdout }).on("line", (line) => {
    transcript.push(line);
    const message = JSON.parse(line);
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    clearTimeout(call.timer);
    if (message.error) {
      const error = new Error(message.error.message);
      error.kind = message.error.data?.kind;
      error.code = message.error.code;
      call.reject(error);
    } else {
      call.resolve(message.result);
    }
  });
  child.once("close", () => {
    for (const call of waiting.values()) {
      clearTimeout(call.timer);
      const error = new Error("Host disconnected");
      error.kind = "disconnected";
      call.reject(error);
    }
    waiting.clear();
  });
  const send = (method, params = {}, options = {}) =>
    new Promise((resolve, reject) => {
      const id = options.id ?? randomUUID();
      const timer = setTimeout(() => {
        waiting.delete(id);
        const error = new Error("RPC timeout " + method);
        error.kind = "timeout";
        reject(error);
      }, options.timeout ?? 30000);
      waiting.set(id, { resolve, reject, timer });
      const frame = {
        jsonrpc: "2.0",
        id,
        protocol: options.protocol ?? 1,
        method,
        params,
        ...options.extra,
      };
      child.stdin.write(JSON.stringify(frame) + "\n");
    });
  return send;
}

/**
 * One host root and the host process that serves it. `hold` is LEMON_STAND_IN_HOLD_MS, the only
 * variable a script passes to the host.
 */
export class Lab {
  constructor(root, hold) {
    this.root = root;
    this.hold = hold;
    this.transcript = [];
    this.server = null;
  }

  static async open(t, { hold = 0, label = "audit" } = {}) {
    const lab = new Lab(scratch(label), hold);
    await ready();
    await lab.start();
    t.after(async () => {
      await lab.stop();
      rmSync(lab.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    });
    return lab;
  }

  async start(hold = this.hold) {
    this.hold = hold;
    const server = await serve(this.root, undefined, { LEMON_STAND_IN_HOLD_MS: String(hold) });
    server.call = attach(server, this.transcript);
    this.server = server;
    return server;
  }

  get call() {
    return this.server.call;
  }

  get pid() {
    return this.server.process.pid;
  }

  get running() {
    const p = this.server?.process;
    return Boolean(p && p.exitCode === null && !p.signalCode);
  }

  async stop() {
    if (this.server) await this.server.stop();
    this.server = null;
  }

  /** Ends the host process at once (TerminateProcess on Windows). Nothing is flushed. */
  async kill() {
    const server = this.server;
    if (!server) return;
    this.killed = server.process.pid;
    if (server.process.exitCode === null && !server.process.signalCode) {
      const gone = once(server.process, "exit");
      server.process.kill("SIGKILL");
      await gone;
    }
    await server.client.close();
    this.server = null;
  }

  async restart(hold = this.hold) {
    await this.stop();
    return this.start(hold);
  }

  async killAndStart(hold = this.hold) {
    await this.kill();
    return this.start(hold);
  }
}

/**
 * Writes raw lines to a fresh `lemonade-host client` bridge of `root` and collects what comes back:
 * the reply lines, the exit code and the bridge's stderr.
 */
export function rawLines(root, lines, { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(binary, ["client", "--root", root], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out = [];
    let err = "";
    const timer = setTimeout(() => child.kill(), timeout);
    createInterface({ input: child.stdout }).on("line", (l) => out.push(l));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err: err.trim() });
    });
    for (const l of lines) child.stdin.write(l);
    child.stdin.end();
  });
}

/** Asserts a refusal of the documented kind with an English sentence. */
export async function refused(promise, kind, note = "") {
  let error;
  try {
    const value = await promise;
    assert.fail(
      "expected a " +
        kind +
        " refusal" +
        (note ? " (" + note + ")" : "") +
        ", got " +
        JSON.stringify(value).slice(0, 300),
    );
  } catch (e) {
    error = e;
  }
  if (error instanceof assert.AssertionError) throw error;
  assert.equal(error.kind, kind, (note ? note + ": " : "") + error.message);
  assert.match(error.message, /^[A-Z].*[.]$/s, "the refusal is one English sentence");
  return error;
}

/** Resolves to the error of a refused call, or to null when the call succeeded. */
export async function outcome(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
}

// ----------------------------------------------------------------------------------------------
// A project of our own, in a domain that has nothing to do with photos: a lending library that
// merges the catalogue records of two branches. Built edit by edit from the blank template.

export const node = (id, kind, title = id, x = 0, y = 0) => ({
  id,
  title,
  detail: "",
  kind,
  x,
  y,
  folded: false,
});

/**
 * The library layout. `names` renames every ID, so the same structure can be built under other
 * names. Items, cases and records are applied in the order given.
 */
export function libraryPlan(names = {}) {
  const n = (k) => names[k] ?? k;
  const items = [
    ["copy-1", "north", "978-0", "hardcover"],
    ["copy-2", "north", "978-0", "paperback"],
    ["copy-3", "north", "978-1", "hardcover"],
    ["copy-4", "east", "978-1", "paperback"],
    ["copy-5", "east", "978-2", "audiobook"],
    ["copy-6", "east", "978-3", "paperback"],
  ];
  return {
    nodes: [
      node(n("north-branch"), "source", "North branch shelf", 0, 0),
      node(n("east-branch"), "source", "East branch shelf", 0, 240),
      node(n("merge"), "resolver", "Merge catalogue records", 320, 120),
      node(n("catalogue"), "gallery", "Public catalogue", 640, 0),
      node(n("dupes"), "check", "Duplicate titles", 640, 240),
    ],
    edges: [
      { id: n("e-north"), from: n("north-branch"), out: "items", to: n("merge"), inlet: "in0" },
      { id: n("e-east"), from: n("east-branch"), out: "items", to: n("merge"), inlet: "in1" },
      { id: n("e-cat"), from: n("merge"), out: "groups", to: n("catalogue"), inlet: "groups" },
      { id: n("e-dup"), from: n("merge"), out: "issues", to: n("dupes"), inlet: "issues" },
    ],
    items: items.map(([id, branch, isbn, format]) => ({
      id: n(id),
      source: n(branch === "north" ? "north-branch" : "east-branch"),
      bucket: branch,
      key: isbn,
      variant: format,
    })),
    values: [
      [n("north-branch"), "retention", "Keep every copy record.", "decision"],
      [n("catalogue"), "display", "List each title once.", "decision"],
      [n("merge"), "scope", "Never withdraw a copy.", "guard"],
      [n("merge"), "partition", "key", "assumption"],
      [n("merge"), "preview", "paperback", "assumption"],
      [n("east-branch"), "formats", "paperback, audiobook", "assumption"],
    ],
    cases: [
      {
        id: n("case-same-shelf"),
        node: n("merge"),
        title: "Two formats on one shelf",
        inputs: [n("copy-1"), n("copy-2")],
        assertion: "groups",
        field: "",
        expected: "1",
      },
      {
        id: n("case-two-branches"),
        node: n("merge"),
        title: "Same ISBN in two branches",
        inputs: [n("copy-3"), n("copy-4")],
        assertion: "groups",
        field: "",
        expected: "2",
      },
      {
        id: n("case-single"),
        node: n("merge"),
        title: "A single audiobook",
        inputs: [n("copy-5")],
        assertion: "groups",
        field: "",
        expected: "1",
      },
      {
        id: n("case-preview"),
        node: n("merge"),
        title: "Preferred format",
        inputs: [n("copy-1"), n("copy-2")],
        assertion: "preview",
        field: "",
        expected: "$preference",
      },
    ],
    resolver: n("merge"),
  };
}

let counter = 0;
export const fresh = (prefix = "c") => prefix + "-" + ++counter + "-" + randomUUID().slice(0, 8);

/** Applies one edit at the current revision and returns the new state. */
export async function edit(call, state, e, instruction = false) {
  return call("project.edit", {
    project: state.blueprint.id,
    base: state.blueprint.revision,
    change: fresh("edit"),
    edit: e,
    instruction,
  });
}

/** Builds the library on a blank project. Returns the final state and the plan. */
export async function buildLibrary(
  call,
  { names = {}, order = (x) => x, name = "Lending library" } = {},
) {
  const plan = libraryPlan(names);
  let state = await call("project.create", {
    template: "blank",
    name,
    goal: "Merge the catalogues of two branches without losing a copy.",
  });
  for (const n of order(plan.nodes)) state = await edit(call, state, { op: "addNode", node: n });
  for (const e of order(plan.edges)) state = await edit(call, state, { op: "connect", edge: e });
  for (const i of order(plan.items)) state = await edit(call, state, { op: "putItem", item: i });
  for (const [nodeId, field, value, kind] of plan.values)
    state = await edit(call, state, {
      op: "setValue",
      node: nodeId,
      field,
      value,
      kind,
      reason: "Library policy for " + field + ".",
    });
  for (const c of order(plan.cases)) state = await edit(call, state, { op: "putCase", case: c });
  return { state, plan, project: state.blueprint.id, focus: plan.resolver };
}

export const frameLab = (call) =>
  call("project.create", { template: "frame-lab", name: "", goal: "" });

// ----------------------------------------------------------------------------------------------
// Runs.

export async function previews(call, project, focus, proposal, provider = "local") {
  const preview = (role) =>
    call("context.preview", {
      project,
      focus,
      role,
      provider,
      proposal,
      excluded: [],
      budget: BUDGET,
    });
  return {
    implementation: await preview("implementation"),
    regression: await preview("regression"),
  };
}

/** Everything run.start needs for the focused resolver of the project as it is now. */
export async function startParams(call, project, focus) {
  const state = await call("project.open", { project, focus });
  const { proposal } = await call("project.propose", { project, focus });
  const packets = await previews(call, project, focus, proposal);
  return {
    state,
    proposal,
    packets,
    start: {
      project,
      command: fresh("start"),
      base: state.blueprint.revision,
      proposal,
      implementation: local,
      regression: local,
      excluded: [],
      budget: BUDGET,
      expect: {
        implementation: packets.implementation.sha256,
        regression: packets.regression.sha256,
      },
    },
  };
}

export async function until(call, project, run, done, what, tries = 1200) {
  let view;
  for (let i = 0; i < tries; i++) {
    view = await call("run.show", { project, run });
    if (done(view)) return view;
    await delay(25);
  }
  throw new Error("the run did not reach: " + what + " (" + view.run.state + ")");
}
export const busy = (a) => ["queued", "running", "stopping"].includes(a.state);
export const settled = (call, project, run) =>
  until(call, project, run, (v) => !v.run.active && !v.attempts.some(busy), "settled");
export const workersRunning = (call, project, run) =>
  until(
    call,
    project,
    run,
    (v) =>
      v.attempts.filter((a) => a.role !== "verification" && a.state === "running" && a.pid)
        .length === 2,
    "two running workers",
  );

/** All events of a run, checked for gaps and repeats. */
export async function allEvents(call, project, run) {
  const all = await call("run.events", { project, run, after: 0, limit: 1000 });
  assert.equal(all.more, false);
  all.events.forEach((e, i) => assert.equal(e.seq, i + 1, "event numbers have no gap or repeat"));
  assert.equal(all.last, all.events.length, "last is the last seq");
  return all;
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
export async function gone(pids, tries = 400) {
  for (let i = 0; i < tries; i++) {
    if (!pids.some(alive)) return;
    await delay(25);
  }
  throw new Error("a process is still alive: " + pids.filter(alive).join(", "));
}

/**
 * Ways to make the next write of a project fail, for the scripts of F1 and F2. `block(lab,
 * project)` returns the function that undoes it.
 *
 * - A read-only project file blocks the write on Windows only. Linux replaces the file by a
 *   rename, which a read-only file does not stop, so the case is not offered there.
 * - A projects folder that refuses new files blocks it on both: an ACL entry on Windows, a folder
 *   without write permission (mode 0o555) elsewhere. The Linux branch is not run on Windows.
 *   A user that is root ignores the mode, so `skip` says why the case does not run for it.
 */
export const writeBlockers = {
  ...(WINDOWS
    ? {
        "read-only project file": {
          block(lab, project) {
            const file = join(lab.root, "store", "projects", project + ".json");
            chmodSync(file, 0o444);
            return () => chmodSync(file, 0o666);
          },
        },
      }
    : {}),
  "read-only projects folder": {
    skip: !WINDOWS && process.getuid?.() === 0 ? "root ignores folder permissions" : false,
    block(lab) {
      const dir = join(lab.root, "store", "projects");
      if (!WINDOWS) {
        chmodSync(dir, 0o555);
        return () => chmodSync(dir, 0o700);
      }
      const user = userInfo().username;
      execFileSync("icacls", [dir, "/deny", user + ":(WD)"], { stdio: "ignore" });
      return () => execFileSync("icacls", [dir, "/remove:d", user], { stdio: "ignore" });
    },
  },
};

/** Whether these words started a stand-in worker of this repository's binary. */
const isStandIn = ({ command }) => command.includes(binary) && command.includes("stand-in");

/**
 * Ends one host program of this repository at once, as the audit brief asks for workers. Returns
 * whether it was there: the system gives the number of a process that ended to any other program.
 */
export async function killNow(pid) {
  const found = (await running()).find((one) => one.pid === pid && one.command.includes(binary));
  return found !== undefined && end(found.process);
}

/** The folder each of these processes works in, as `lsof` says it: lines `p<ID>` and `n<folder>`. */
function foldersOf(pids) {
  const found = new Map();
  if (pids.length === 0) return found;
  const args = ["-a", "-d", "cwd", "-p", pids.join(","), "-F", "pn"];
  let pid;
  // One that has ended meanwhile makes `lsof` fail, and it still names the others.
  for (const line of (spawnSync("lsof", args, { encoding: "utf8" }).stdout ?? "").split("\n"))
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) found.set(pid, line.slice(1));
  return found;
}

/**
 * The processes of this computer that `filter` finds, a condition of Win32_Process that only Windows
 * needs: elsewhere all of them. `folder` is the one a process works in, which Windows does not say. A
 * Mac says it of the host programs of this repository, the only ones it is asked about: `lsof` reads
 * every process that it is to tell of.
 */
export function processes(filter) {
  if (WINDOWS) {
    const script =
      `Get-CimInstance Win32_Process -Filter "${filter}" | ` +
      'ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.CommandLine)" }';
    return execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
    })
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split("|"))
      .map(([pid, parent, command]) => ({ pid: Number(pid), parent: Number(parent), command }));
  }
  if (MAC) {
    const all = table();
    const hosts = all.filter(({ command }) => command.includes(binary)).map(({ pid }) => pid);
    const folders = foldersOf(hosts);
    return all.map(({ pid, parent, command }) => {
      return { pid, parent, command, folder: folders.get(pid) ?? "" };
    });
  }
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const command = readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0").join(" ");
        // The name of the program stands in brackets and can hold any letter.
        const parent = readFileSync(`/proc/${name}/stat`, "utf8").split(") ").at(-1).split(" ")[1];
        const folder = readlinkSync(`/proc/${name}/cwd`);
        return [{ pid: Number(name), parent: Number(parent), command, folder }];
      } catch {
        return []; // It has ended, or belongs to another user.
      }
    });
}

// ----------------------------------------------------------------------------------------------
// Files.

/** Path and SHA-256 of every file below `dir`, sorted by path. */
export function tree(dir, skip = () => false) {
  const out = {};
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      const rel = relative(dir, full).replaceAll("\\", "/");
      if (skip(rel)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        // The host holds owner.lock with a byte-range lock; a locked file is listed, not read.
        try {
          out[rel] = sha256(readFileSync(full)) + " " + statSync(full).size;
        } catch (error) {
          if (!["EBUSY", "EPERM"].includes(error.code)) throw error;
          out[rel] = "locked";
        }
      }
    }
  };
  walk(dir);
  return out;
}

/** Text forms in which the data folder, the profile folder or the user name could leak. */
export function secretsOf(root) {
  const forms = new Set();
  for (const base of [root, homedir()]) {
    for (const v of [base, base.replaceAll("\\", "/"), base.toLowerCase()]) {
      forms.add(v);
      forms.add(JSON.stringify(v).slice(1, -1));
    }
  }
  const user = userInfo().username;
  for (const sep of ["\\", "/", "\\\\"]) forms.add("Users" + sep + user);
  const keys = [];
  for (const file of [
    join(root, "identity", "peer.key"),
    join(root, "local", "identity", "peer.key"),
  ]) {
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    const priv = bytes.subarray(0, 32);
    keys.push(priv.toString("hex"), priv.toString("base64"), priv.toString("base64url"));
    keys.push(priv.toString("hex").toUpperCase());
  }
  return [...forms, ...keys].filter((s) => s.length >= 8);
}

/** The secrets that occur in `text`. */
export function leaks(text, secrets) {
  return secrets.filter((s) => text.includes(s));
}

/** The processes that the threads of `pid` started, each as "ID name": Linux says it in /proc. */
function childrenOf(pid) {
  if (MAC)
    return table()
      .filter(({ parent }) => parent === pid)
      .map((child) => `${child.pid} ${child.name}`);
  // A thread or a process that has just ended has none of these files.
  const said = (read) => {
    try {
      return read();
    } catch {
      return "";
    }
  };
  const threads = [...said(() => readdirSync(`/proc/${pid}/task`))];
  return threads
    .flatMap((id) =>
      said(() => readFileSync(`/proc/${pid}/task/${id}/children`, "utf8")).split(" "),
    )
    .filter(Boolean)
    .map((id) => `${id} ${said(() => readFileSync(`/proc/${id}/comm`, "utf8")).trim()}`);
}

/**
 * Looks again and again at the processes that `pid` started. `seen` holds each one it found as
 * "ID name", `looks()` says how often it looked. `stop()` or the test's end stops it.
 */
export function watchChildren(t, pid) {
  const seen = [];
  let looks = 0;
  let stop;
  if (WINDOWS) {
    const script =
      `while ($true) { Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ` +
      'ForEach-Object { "$($_.ProcessId) $($_.Name)" }; "tick"; Start-Sleep -Milliseconds 40 }';
    const watcher = spawn("powershell.exe", ["-NoProfile", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    createInterface({ input: watcher.stdout }).on("line", (line) => {
      if (line.trim() === "tick") looks++;
      else if (line.trim()) seen.push(line.trim());
    });
    stop = () => watcher.kill();
  } else {
    // A system that does not say which processes one started would have none to show.
    if (!MAC) readFileSync(`/proc/${pid}/task/${pid}/children`);
    // A look on a Mac is a run of `ps`, which takes longer than the time between two looks on Linux.
    const timer = setInterval(
      () => {
        for (const child of childrenOf(pid)) seen.push(child);
        looks++;
      },
      MAC ? 50 : 5,
    );
    stop = () => clearInterval(timer);
  }
  t.after(stop);
  return { seen, looks: () => looks, stop };
}

/** Stand-in workers of this repository's binary that the host this lab killed last left behind. */
export function standInsOf(lab) {
  // Windows keeps the ID of a parent that has ended. Elsewhere the work folder says whose they are:
  // Linux names it without the links that lead to it.
  const runs = join(realpathSync(lab.root), "runs") + sep;
  const host = lab.server?.process.pid;
  const isTheirs = WINDOWS
    ? ({ parent }) => parent === lab.killed
    : ({ parent, folder }) => parent !== host && folder.startsWith(runs);
  return processes(`ParentProcessId=${lab.killed} AND Name='lemonade-host.exe'`)
    .filter(isStandIn)
    .filter(isTheirs)
    .map(({ pid }) => pid);
}

/**
 * Waits up to `ms` for the stand-ins of the killed host to end, then ends the rest. Returns the IDs
 * that had to be ended.
 */
export async function reapStandIns(lab, ms = 10000) {
  const deadline = Date.now() + ms;
  let left = standInsOf(lab);
  while (left.length && Date.now() < deadline) {
    await delay(250);
    left = left.filter(alive);
  }
  const ended = [];
  for (const pid of left) if (await killNow(pid)) ended.push(pid);
  return ended;
}
