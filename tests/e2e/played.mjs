// A host that is played by a script, for what the real one cannot be told to be: another version or
// contract number, requests, plans, and a number of work that runs. The window starts it and speaks
// with it as with the real one. Its state is a file that the test writes.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Puts `from` in the place of `to`. Windows does not while another process reads `to`, which the
 * played host does all the time, so it is tried again for 2 s.
 */
function replace(from, to) {
  for (const end = Date.now() + 2_000; ;) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (process.platform !== "win32" || Date.now() > end) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

const SCRIPT = String.raw`
const { readFileSync, renameSync, statSync, writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { spawn } = require("node:child_process");
const read = () => JSON.parse(readFileSync(FILE, "utf8"));
${replace}
const write = (value, file = FILE) => {
  writeFileSync(file + process.pid, JSON.stringify(value));
  replace(file + process.pid, file);
};
const change = (parts) => write({ ...read(), seq: read().seq + 1, ...parts });
/** What the real one says of the file it was started from (docs/desktop.md section 3.3). */
const ownBuild = () => {
  const { size, mtimeMs } = statSync(process.platform === "win32" ? process.execPath : __filename);
  return size + " " + Math.round(mtimeMs);
};

const answers = {
  hello: ({ version, app, started, build }) => ({ protocol: 1, version, app, started, build }),
  "app.attach": ({ version, app }) => ({ version, app }),
  "app.beat": (_state, params) => (write(params, FILE + ".beat"), {}),
  "app.state": ({ seq, projects, calls, requests, running, plans }, { project }) => ({
    seq,
    projects,
    calls,
    requests,
    running,
    ...(project ? { plan: plans?.[project] ?? null } : {}),
  }),
  "app.stop": ({ running, keeps }) => {
    if (keeps) throw new Error("It could not be stopped.");
    change({ running: 0 });
    return { stopped: running };
  },
  shutdown: ({ stays, asked = 0 }) => {
    if (stays) change({ asked: asked + 1, mute: stays === "mute" });
    else write(null);
    return {};
  },
};

if (process.argv[2] === "start") {
  // How a host is started on Windows: "serve" runs on without this process.
  const serve = ["serve", ...process.argv.slice(3)];
  const options = { detached: true, stdio: "ignore", windowsHide: true };
  const child = spawn(process.execPath, serve, options);
  child.unref();
  process.stdout.write(child.pid + "\n");
} else if (process.argv[2] === "serve") {
  if (read()) process.exit(1);
  write({ build: ownBuild(), ...NEXT });
  setInterval(() => read() ?? process.exit(0), 50);
} else {
  if (!read()) process.exit(5);
  const say = (reply) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...reply }) + "\n");
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (!read()) process.exit(1);
    if (read().mute) return;
    if (method === "journal.wait") {
      const end = Date.now() + params.timeoutMs;
      const look = () => {
        const state = read();
        if (!state) process.exit(1);
        if (state.seq <= params.after && Date.now() < end) return setTimeout(look, 20);
        say({ id, result: { seq: state.seq, changed: state.seq > params.after ? ["*"] : [] } });
      };
      return look();
    }
    try {
      if (!answers[method]) throw new Error("This host does not support " + method + ".");
      say({ id, result: answers[method](read(), params) });
    } catch (error) {
      say({ id, error: { code: -32000, message: error.message, data: { kind: "unsupported" } } });
    }
  });
}
`;

/** Windows runs no script as a program: Node puts a copy of itself with the script into one. */
export function build(program, script) {
  const [main, config] = [`${program}.cjs`, `${program}.json`];
  writeFileSync(main, script);
  const sea = { main, output: program, disableExperimentalSEAWarning: true };
  writeFileSync(config, JSON.stringify(sea));
  execFileSync(process.execPath, ["--build-sea", config], { windowsHide: true, stdio: "pipe" });
}

/** What a started one is, when the test says nothing else. */
const HOST = { version: "0.0.0", app: 1, started: 1, seq: 1, running: 0 };

/**
 * Puts the program into `folder`. `now` is the host that runs, null for none, and `next` the one
 * that a start makes. `set` changes the state as an event in the host does.
 */
export function playHost(folder, { now = null, next = {} } = {}) {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "state.json");
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const write = (value) => {
    writeFileSync(file + ".test", JSON.stringify(value));
    replace(file + ".test", file);
  };
  write(now && { ...HOST, ...now });
  const windows = process.platform === "win32";
  const program = join(folder, windows ? "lemonade-host.exe" : "lemonade-host");
  const constants = `const FILE = ${JSON.stringify(file)};\nconst NEXT = ${JSON.stringify({ ...HOST, ...next })};`;
  if (windows) build(program, constants + SCRIPT);
  else writeFileSync(program, `#!${process.execPath}\n${constants}${SCRIPT}`);
  chmodSync(program, 0o755);
  return {
    program,
    read,
    write: (value) => write(value && { ...HOST, ...value }),
    set: (parts) => write({ ...read(), seq: read().seq + 1, ...parts }),
    /** The last beat of the window's lease. */
    beat: () =>
      existsSync(file + ".beat") ? JSON.parse(readFileSync(file + ".beat", "utf8")) : null,
  };
}
