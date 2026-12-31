// The process of an agent in a play (play.mjs): its hooks, its MCP server and its commands are its
// children, as they are in a real terminal, so LEMON knows it by its process and it can be killed. It
// thinks nothing: the play tells it by messages what to do.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { LIVES_ON } from "./system.mjs";

const [binary, root, client] = process.argv.slice(2);
/** The programs that run now, by the name the play gave them. */
const running = new Map();

/** The line that tells of a change of Codex, with the times at which its file was written here. */
function stamped(text, began) {
  const line = JSON.parse(text);
  Object.assign(line.payload, { started_at_ms: began, completed_at_ms: Date.now() });
  line.timestamp = new Date().toISOString();
  return JSON.stringify(line) + "\n";
}

/** Whether a program was not there, or could not be started: the agent goes on without it. */
const isMissing = ({ code }) => ["ENOENT", "EACCES", "EBUSY", "EPERM", "UNKNOWN"].includes(code);

/** Runs a program to its end, and says how long that took. */
async function runs({ name, program = binary, args, input = "", cwd, env }) {
  const began = performance.now();
  let child;
  try {
    child = spawn(program, args, {
      cwd,
      ...LIVES_ON,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LEMONADE_ROOT: root, ...env },
    });
  } catch (error) {
    // Node tells some of the reasons at once and others with an event.
    if (isMissing(error)) return { missing: error.code };
    throw error;
  }
  running.set(name, child);
  let out = "";
  let err = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8");
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (err += data));
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  return new Promise((resolve, reject) => {
    child.once("error", (error) => {
      running.delete(name);
      if (isMissing(error)) resolve({ missing: error.code });
      else reject(error);
    });
    child.once("close", (code, signal) => {
      if (running.get(name) === child) running.delete(name);
      const ms = Math.round(performance.now() - began);
      resolve({ code, signal, out: out.trim(), err: err.trim(), ms });
    });
  });
}

let server = null;
/** The MCP server, a new one when the last one is gone: a client starts it with the next call. */
async function tools(cwd) {
  if (server) return server;
  const child = spawn(binary, ["mcp", "--root", root], {
    cwd,
    ...LIVES_ON,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map();
  let last = 0;
  const own = {
    child,
    request: (method, params) =>
      new Promise((resolve, reject) => {
        const id = (last += 1);
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      }),
  };
  child.stdin.on("error", () => {});
  child.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    const { id, result } = JSON.parse(line);
    pending.get(id)?.resolve(result);
    pending.delete(id);
  });
  child.once("close", () => {
    if (server === own) server = null;
    for (const { reject } of pending.values()) reject(new Error("The MCP server is gone"));
  });
  server = own;
  await own.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: client, version: "1.0.0" },
  });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return own;
}

const hands = {
  runs,
  /** Calls a tool of LEMON. `gone` when the server ended before it answered. */
  async tool({ name, input, meta, cwd }) {
    try {
      const { request } = await tools(cwd);
      const result = await request("tools/call", { name, arguments: input, _meta: meta });
      return { text: result.content[0].text, error: result.isError === true };
    } catch {
      return { gone: true };
    }
  },
  /**
   * Writes `text` to the end of a transcript in pieces, which end anywhere. `at` is the length the
   * file has without it: who writes it once more after a kill writes only what is missing. `first`
   * is a file that the agent writes itself before its one line of it, which gets the times of that.
   */
  async writes({ path, text, at, cuts, first }) {
    mkdirSync(dirname(path), { recursive: true });
    const began = Date.now();
    if (first) hands.saves(first);
    const bytes = Buffer.from(first ? stamped(text, began) : text);
    let from = (existsSync(path) ? statSync(path).size : 0) - at;
    for (const cut of [...cuts, bytes.length]) {
      if (cut <= from) continue;
      appendFileSync(path, bytes.subarray(from, cut));
      from = cut;
      if (from < bytes.length) await delay(2);
    }
  },
  /** Writes a file of the project, as an agent does with its own hands. */
  saves({ path, text }) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  },
  /**
   * Kills the next program with this name (`mcp` for the server) `after` ms of its work, or of the work
   * it does now. Answers whether one was killed: it can have ended, or none came within a second.
   */
  async kills({ name, after }) {
    const of = () => (name === "mcp" ? server?.child : running.get(name));
    for (const until = Date.now() + 1000; !of() && Date.now() < until;) await delay(1);
    const child = of();
    await delay(after);
    return child !== undefined && child === of() && child.kill("SIGKILL");
  },
  /** The process of a program that runs, also after the agent is gone. */
  pid: ({ name }) => running.get(name)?.pid ?? null,
  /** The agent ends as a person ends it: its server goes with its input. */
  async ends() {
    server?.child.stdin.end();
    while (server) await delay(5);
  },
};

process.on("message", async ({ id, what, args }) => {
  try {
    process.send({ id, value: await hands[what](args ?? {}) });
  } catch (error) {
    process.send({ id, error: String(error?.stack ?? error) });
  }
});
process.once("disconnect", () => process.exit(0));
