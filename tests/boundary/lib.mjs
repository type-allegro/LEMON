// Helpers of tests/boundary.test.mjs: a sandbox per test, a raw line client of the real binary,
// snapshots of the file tree, the child processes and the listening sockets of a host, and the
// evidence every test adds to, which the leak scan reads at the end.
//
// Every host starts through serve() of tests/host.mjs, which sets LEMON_EXTERNAL_PROVIDERS=off.
// Nothing here sets it to on, and a raw client never starts a host.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { spawn } from "node:child_process";
import { binary, scratch, serve } from "../host.mjs";

export const WINDOWS = process.platform === "win32";
const run = promisify(execFile);

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const validId = (text) => /^[A-Za-z0-9_-]{1,80}$/.test(text);

// ------------------------------------------------------------------ evidence

/** Everything a host said or wrote that a test saw. The last test scans it. */
export const evidence = {
  replies: [], // { label, text }: one raw reply line
  stderr: [], // { label, text }: the standard error of a host process or a command
  files: [], // { label, text }: files under logs/ of a root, taken before it is removed
  commands: [], // { label, text }: the output of a lemonade-host command
  keys: new Map(), // hex of the whole peer.key -> Buffer of its 64 bytes
  places: new Set(), // every root and sandbox of this run
};

export function note(kind, label, text) {
  evidence[kind].push({ label, text: Buffer.isBuffer(text) ? text.toString("latin1") : text });
}

// ------------------------------------------------------------------ sandbox

/**
 * A fresh temporary folder in the user profile with a data folder `root` in it and an empty
 * `work` folder, which is the working directory of the host. Nothing else is in it, so a
 * recursive listing of it is a listing of the root and of its parent.
 */
export function sandbox(t, label = "boundary") {
  const dir = realpathSync.native(scratch(label));
  const box = { dir, root: join(dir, "root"), work: join(dir, "work"), stops: [] };
  mkdirSync(box.work);
  evidence.places.add(dir);
  t.after(async () => {
    // The hosts and clients of the test end first: the host holds `work` as its directory.
    for (const stop of box.stops.reverse()) await stop();
    harvest(box.root, label);
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  return box;
}

/** Keeps what the leak scan needs from a root before the root is removed. */
export function harvest(root, label) {
  const key = join(root, "identity", "peer.key");
  if (existsSync(key)) {
    const bytes = readFileSync(key);
    evidence.keys.set(bytes.toString("hex"), bytes);
  }
  const logs = join(root, "logs");
  if (existsSync(logs)) {
    for (const name of readdirSync(logs, { recursive: true })) {
      const path = join(logs, name);
      if (lstatSync(path).isFile()) note("files", `${label}: logs/${name}`, readFileSync(path));
    }
  }
}

// ------------------------------------------------------------------ the host

/** A real `lemonade-host serve` on the sandbox root, with its working directory in `work`. */
export async function startHost(box, env) {
  const here = process.cwd();
  let pending;
  process.chdir(box.work);
  try {
    // serve() starts the host synchronously, so the host inherits this directory.
    pending = serve(box.root, undefined, env);
  } finally {
    process.chdir(here);
  }
  const server = await pending;
  const host = {
    box,
    server,
    pid: server.process.pid,
    hello: server.hello,
    raw: new Raw(box.root),
    async stop() {
      host.raw.close();
      if (host.stopped) return;
      host.stopped = true;
      await server.stop();
      if (server.process.diagnostics) note("stderr", "host", server.process.diagnostics);
    },
    async kill() {
      host.raw.close();
      host.stopped = true;
      const gone = new Promise((done) => server.process.once("exit", done));
      server.process.kill("SIGKILL");
      await gone;
      await server.client.close();
    },
  };
  server.process.stderr.on("data", (data) => note("stderr", "host", String(data)));
  host.call = (...args) => host.raw.call(...args);
  return host;
}

/** A host that stops with the test. */
export async function hostFor(t, box, env) {
  const host = await startHost(box, env);
  box.stops.push(() => host.stop());
  return host;
}

// ------------------------------------------------------------------ a raw client

let counter = 0;
export const freshId = (prefix = "b") => `${prefix}-${process.pid}-${++counter}`;

/**
 * `lemonade-host client` on the root: one request line in, one reply line out, in order. It never
 * parses what it sends, so a test can send any bytes. Every reply is kept as evidence.
 */
export class Raw {
  constructor(root, link) {
    this.root = root;
    /** Strings the client sent on purpose. They are cut out of the evidence of a reply. */
    this.echo = [];
    this.buffer = Buffer.alloc(0);
    this.lines = [];
    this.waiting = [];
    this.child = spawn(binary, ["client", "--root", root, ...(link ? ["--link", link] : [])], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
    });
    this.diagnostics = "";
    this.child.stdin.on("error", () => {});
    this.child.stderr.on("data", (data) => {
      this.diagnostics += data;
      note("stderr", "client", String(data));
    });
    this.child.stdout.on("data", (data) => {
      this.buffer = Buffer.concat([this.buffer, data]);
      for (;;) {
        const end = this.buffer.indexOf(0x0a);
        if (end < 0) break;
        this.lines.push(this.buffer.subarray(0, end));
        this.buffer = this.buffer.subarray(end + 1);
      }
      this.flush();
    });
    this.exit = new Promise((done) => this.child.once("close", (code) => done(code)));
    this.exit.then(() => {
      this.closed = true;
      this.flush();
    });
  }

  flush() {
    while (this.waiting.length && this.lines.length) {
      const next = this.waiting.shift();
      clearTimeout(next.timer);
      next.resolve(this.lines.shift());
    }
    if (this.closed) {
      for (const next of this.waiting.splice(0)) {
        clearTimeout(next.timer);
        next.resolve(null);
      }
    }
  }

  /** The next reply line, or null when the client has ended. */
  next(ms = 60000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No reply line in time")), ms);
      this.waiting.push({ resolve, timer });
      this.flush();
    });
  }

  /** Writes bytes as they are and one line feed after them. */
  send(bytes) {
    this.child.stdin.write(Buffer.concat([Buffer.from(bytes), Buffer.from("\n")]));
  }

  /** One request line, one reply line. */
  async line(bytes, label = "raw") {
    this.send(bytes);
    const reply = await this.next();
    if (reply) note("replies", label, strip(Buffer.from(reply).toString("utf8"), this.echo));
    return reply;
  }

  /** A request with the envelope of protocol 1. The reply is parsed. */
  async call(method, params = {}, options = {}) {
    const id = "id" in options ? options.id : freshId("r");
    const envelope = {
      jsonrpc: "2.0",
      id,
      protocol: "protocol" in options ? options.protocol : 1,
      method,
      params,
    };
    if (options.omit) for (const key of options.omit) delete envelope[key];
    const reply = await this.line(JSON.stringify(envelope), method);
    if (reply === null) throw new Error("The client ended: " + this.diagnostics.trim());
    return answer(reply);
  }

  /** The result of a call that must succeed. */
  async ok(method, params = {}) {
    const got = await this.call(method, params);
    if (got.error) throw new Error(`${method}: ${got.error.data?.kind}: ${got.error.message}`);
    return got.result;
  }

  close() {
    if (this.closed) return;
    this.child.stdin.end();
    setTimeout(() => this.child.kill(), 1500).unref();
  }
}

/** The parts of a reply line. */
export function answer(reply) {
  const text = Buffer.from(reply).toString("utf8");
  const body = JSON.parse(text);
  return {
    text,
    body,
    id: body.id,
    result: body.result,
    error: body.error,
    kind: body.error?.data?.kind,
    message: body.error?.message,
  };
}

// ------------------------------------------------------------------ file trees

/** Every path under a folder, as a map from relative path to its type and size. */
export function tree(dir) {
  const found = new Map();
  const walk = (folder) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      let info;
      try {
        info = lstatSync(path);
      } catch {
        continue;
      }
      const name = relative(dir, path).split(sep).join("/");
      found.set(name, { type: entry.isDirectory() ? "dir" : "file", size: info.size });
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return found;
}

/** The files SQLite makes next to the ledger. They belong to the store and change by themselves. */
const STORE_OWN = /^store\/ledger\.sqlite3-(wal|shm|journal)$/;

/** Paths that were added or removed between two trees. A change of size is not a new path. */
export function paths(before, after, ignore = STORE_OWN) {
  const added = [...after.keys()].filter((name) => !before.has(name) && !ignore.test(name));
  const removed = [...before.keys()].filter((name) => !after.has(name) && !ignore.test(name));
  return { added, removed };
}

export function hashes(dir) {
  const result = new Map();
  for (const [name, info] of tree(dir)) {
    if (info.type === "file" && /^store\/projects\//.test(name)) {
      result.set(name, sha256(readFileSync(join(dir, name))));
    }
  }
  return result;
}

// ------------------------------------------------------------------ processes and sockets

async function powershell(script) {
  const { stdout } = await run(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60000 },
  );
  return stdout;
}

/** Every process of the machine: pid -> { ppid, name }. */
export async function processes() {
  const map = new Map();
  if (WINDOWS) {
    const out = await powershell(
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.Name }",
    );
    for (const line of out.split(/\r?\n/)) {
      const match = /^(\d+) (\d+) (.*)$/.exec(line.trim());
      if (match) map.set(Number(match[1]), { ppid: Number(match[2]), name: match[3] });
    }
  } else {
    const { stdout } = await run("ps", ["-eo", "pid=,ppid=,comm="]);
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (match) map.set(Number(match[1]), { ppid: Number(match[2]), name: match[3] });
    }
  }
  return map;
}

/** The descendants of a process by parent process ID, as "pid name" lines, sorted. */
export async function children(pid) {
  const all = await processes();
  const found = [];
  const queue = [pid];
  while (queue.length) {
    const parent = queue.pop();
    for (const [id, info] of all) {
      if (info.ppid === parent && id !== parent) {
        found.push(`${id} ${info.name}`);
        queue.push(id);
      }
    }
  }
  return found.sort();
}

/** The sockets a process listens on, as sorted lines. */
export async function listeners(pid) {
  if (WINDOWS) {
    const { stdout } = await run("netstat.exe", ["-ano"], { windowsHide: true });
    const found = [];
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts[0] === "TCP" && parts[3] === "LISTENING" && Number(parts[4]) === pid) {
        found.push(`tcp ${parts[1]}`);
      } else if (parts[0] === "UDP" && parts.length === 4 && Number(parts[3]) === pid) {
        found.push(`udp ${parts[1]}`);
      }
    }
    return found.sort();
  }
  if (process.platform === "darwin") return listenersOfMac(pid);
  const inodes = new Set();
  for (const fd of readdirSync(`/proc/${pid}/fd`)) {
    try {
      const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
      const match = /^socket:\[(\d+)\]$/.exec(target);
      if (match) inodes.add(match[1]);
    } catch {
      // The descriptor closed.
    }
  }
  const found = [];
  for (const table of ["tcp", "tcp6", "udp", "udp6"]) {
    const lines = readFileSync(`/proc/net/${table}`, "utf8").split("\n").slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 10 || !inodes.has(cols[9])) continue;
      if (table.startsWith("tcp") && cols[3] !== "0A") continue;
      found.push(`${table} ${cols[1]}`);
    }
  }
  // The private Unix socket of the host exists from its start, so only a change counts.
  for (const line of readFileSync("/proc/net/unix", "utf8").split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 7 && inodes.has(cols[6]) && (parseInt(cols[3], 16) & 0x10000) !== 0) {
      found.push(`unix ${cols[7] ?? ""}`);
    }
  }
  return found.sort();
}

/**
 * The same on a Mac, which has no /proc. `lsof` names the sockets of a process: for each one a line
 * with `f`, then its protocol (P), its name (n) and the state of TCP (TST). It ends with 1 when the
 * process has none of the kind that was asked for.
 */
async function listenersOfMac(pid) {
  const sockets = async (kind, letters) => {
    const args = ["-nP", "-a", "-p", String(pid), kind, "-F", letters];
    const { stdout } = await run("lsof", args).catch((failed) => failed);
    const files = (stdout ?? "").split(/^f/m).slice(1);
    return files.map((file) => file.split("\n"));
  };
  const found = new Set();
  for (const lines of await sockets("-i", "fPnT")) {
    const said = (letter) => lines.find((line) => line.startsWith(letter))?.slice(1);
    const protocol = said("P")?.toLowerCase();
    if (protocol === "udp" || lines.includes("TST=LISTEN")) found.add(`${protocol} ${said("n")}`);
  }
  // A connection that was accepted has the name of the socket that listens: each name counts once.
  for (const lines of await sockets("-U", "fn")) {
    const name = lines.find((line) => line.startsWith("n"))?.slice(1);
    if (name && !name.startsWith("->")) found.add(`unix ${name}`);
  }
  return [...found].sort();
}

/** Collects the children of a process until stop() is called. */
export function watchChildren(pid) {
  const seen = new Set();
  let running = true;
  const loop = (async () => {
    while (running) {
      for (const line of await children(pid)) seen.add(line);
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      return [...seen].sort();
    },
  };
}

// ------------------------------------------------------------------ the leak scan

/** The forms in which a text can hold a path: raw, JSON-unescaped (twice, for JSON in JSON), with slashes. */
function variants(text) {
  const forms = [text];
  let plain = text;
  for (let i = 0; i < 3; i++) {
    plain = plain.replaceAll("\\\\", "\\");
    forms.push(plain);
  }
  forms.push(...forms.map((form) => form.replaceAll("\\", "/")));
  return WINDOWS ? forms.map((form) => form.toLowerCase()) : forms;
}

/** A text without the strings that the client itself sent and the host gave back, in JSON forms. */
export function strip(text, sent) {
  let out = text;
  for (const value of sent) {
    if (value.length < 4) continue;
    const once = JSON.stringify(value).slice(1, -1);
    const twice = JSON.stringify(once).slice(1, -1);
    for (const form of new Set([twice, once, value])) out = out.replaceAll(form, "");
  }
  return out;
}

function pathNeedles(path) {
  const forms = new Set([path, path.replaceAll("\\", "/")]);
  return [...forms].map((form) => (WINDOWS ? form.toLowerCase() : form));
}

/** What no output may hold: the places of this run, the home folder, the user name, the key. */
export function secrets() {
  const names = new Set([userInfo().username]);
  const home = homedir();
  const paths = [home, ...evidence.places];
  const name = home.split(/[\\/]/).filter(Boolean).at(-1);
  if (name) names.add(name);
  return { names: [...names], paths };
}

/** The encodings of a key that a log or a reply could hold. */
export function keyForms(bytes) {
  const forms = new Set();
  for (const part of [bytes, bytes.subarray(0, 32)]) {
    forms.add(part.toString("hex"));
    forms.add(part.toString("hex").toUpperCase());
    forms.add(part.toString("base64"));
    forms.add(part.toString("base64").replace(/=+$/, ""));
    forms.add(part.toString("base64url"));
  }
  return [...forms];
}

const COMMON_NAMES = new Set([
  "user",
  "users",
  "admin",
  "administrator",
  "guest",
  "owner",
  "root",
  "test",
  "default",
  "public",
]);

/** Why a text leaks, or an empty list. `extra` adds paths that must not appear. */
export function leaks(text, extra = []) {
  const found = [];
  const { names, paths: places } = secrets();
  const haystacks = variants(text);
  for (const place of [...places, ...extra]) {
    for (const needle of pathNeedles(place)) {
      if (needle && haystacks.some((hay) => hay.includes(needle))) {
        found.push("the path " + (place === homedir() ? "of the home folder" : "of a data folder"));
        break;
      }
    }
  }
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[]\]/g, "\$&");
    const flags = WINDOWS ? "i" : "";
    // Next to a path separator, a drive, an at sign or a tilde the name is a path or an address.
    const inPath = new RegExp(
      `[\\/@~:]${escaped}(?![A-Za-z0-9_-])|(?<![A-Za-z0-9_-])${escaped}[\\/@]`,
      flags,
    );
    // A name that is also an ordinary word ("user") is a leak only in such a place, because the
    // product's own sentences and the samples use the word. A rarer name is a leak as a word.
    const ordinary = name.length < 5 || COMMON_NAMES.has(name.toLowerCase());
    const word = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, flags);
    if (inPath.test(text) || (!ordinary && word.test(text))) found.push("the user name");
  }
  for (const bytes of evidence.keys.values()) {
    for (const form of keyForms(bytes)) {
      if (text.includes(form)) found.push("the private key");
    }
  }
  return [...new Set(found)];
}

/** A message that holds any path at all, even one the client sent. */
export function pathLike(text) {
  return (
    /[A-Za-z]:[\\/]/.test(text) ||
    /\\\\/.test(text) ||
    /(^|[\s"'`(])\/(etc|home|tmp|Users|var|usr|root|mnt)\b/.test(text) ||
    /\.\.[\\/]/.test(text)
  );
}

/** Runs `lemonade-host` with arguments to the end. The output is evidence. A host never starts this way. */
export function command(args, label) {
  const result = spawnSync(binary, args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  if (result.error) throw result.error;
  note("commands", label, result.stdout + "\n" + result.stderr);
  return { status: result.status, out: result.stdout, err: result.stderr };
}

export { binary, execFileSync };
