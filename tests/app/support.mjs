// Helpers for tests of the app with the real host (docs/desktop.md chapter 20). Synthetic data only;
// no model and no network.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client, serve } from "../host.mjs";
import { binary, cleanup, scratch } from "../ext/support/index.mjs";

export * from "../ext/support/index.mjs";
export { Client };

/** A host on a data folder of its own, with `--window on` as the window starts it. */
export async function appHost(t, { root, env, clean = cleanup(t) } = {}) {
  const folder = root ?? join(clean.dir(scratch("app")), "data");
  const host = clean.host(await serve(folder, undefined, env, ["--window", "on"]));
  return { ...host, root: folder, clean };
}

/**
 * How an agent starts the command `lemonade` of a data folder (section 8.5): on Windows Codex and
 * Cursor do it in PowerShell, Claude Code in Git Bash.
 */
export function lemonadeOf(root, agent) {
  const windows = process.platform === "win32";
  const file = join(root, "bin", windows ? "lemonade.exe" : "lemonade").replaceAll("\\", "/");
  return windows && agent !== "claude-code" ? `& "${file}"` : `"${file}"`;
}

/**
 * What `call.open` takes for a conversation that calls LEMON now, with its file in the data folder:
 * the hook writes that first, and nothing is kept of a conversation without one (section 6.8).
 */
export function calledNow(root, conversation, cwd, more = {}) {
  const agent = more.agent ?? "claude-code";
  const call = {
    v: 1,
    agent,
    conversation,
    cwd,
    transcript: null,
    config: null,
    process: null,
    called: Date.now(),
    times: 1,
    ...more,
  };
  const folder = join(root, "calls", agent);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, `${conversation}.json`), JSON.stringify(call), { mode: 0o600 });
  return call;
}

/**
 * What the host keeps of a call: the row that tells its reader of the transcript. The number of the
 * change stands with it in one transaction, as the host writes them: who saw the number alone would
 * not look for the row again.
 */
export function storeCall(root, { agent, conversation, workspace, cwd, transcript, called }) {
  const db = new DatabaseSync(join(root, "journal.sqlite"), { timeout: 5000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    const next = "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value AS seq";
    const { seq } = db.prepare(next).get();
    db.prepare(
      `INSERT INTO called(agent, conversation, workspace, cwd, transcript, called, times, seq)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(agent, conversation, workspace, cwd, transcript, called, seq);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/**
 * What the window's main process does: it attaches on a connection of its own and beats once per
 * second. `set` beats at once with the change, `hang` stops beating, `close` ends the connection.
 */
export async function attachWindow(t, root, first = {}) {
  const state = { visible: true, focused: false, project: null, ...first };
  const client = new Client(root);
  await client.rpc("app.attach", { pid: process.pid, version: "0.0.0", visible: state.visible });
  const beat = () => client.rpc("app.beat", state);
  await beat();
  const timer = setInterval(() => void beat().catch(() => undefined), 1000);
  const hang = () => clearInterval(timer);
  const close = async () => {
    hang();
    await client.close();
  };
  t.after(close);
  return {
    client,
    hang,
    close,
    set: (change) => (Object.assign(state, change), beat()),
  };
}

/**
 * Runs `lemonade-host hook <agent>` with `payload` on its input, as the agent does. `done` resolves
 * with the exit code, what it printed, that as JSON (null when it printed nothing) and its time. The
 * payload comes when `after` is over: a hook can begin long before the host hears of it.
 */
export function startHook(root, agent, payload, { env, program = binary, after } = {}) {
  const started = performance.now();
  const child = spawn(program, ["hook", agent], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", LEMONADE_ROOT: root, ...env },
  });
  let stdout = "";
  let stderr = "";
  // A letter of several bytes can lie on the border of two pieces.
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8");
  child.stdout.on("data", (data) => (stdout += data));
  child.stderr.on("data", (data) => (stderr += data));
  child.stdin.on("error", () => {});
  const send = () =>
    child.stdin.end(typeof payload === "string" ? payload : JSON.stringify(payload));
  if (after) void after.then(send);
  else send();
  const done = once(child, "close").then(([code, signal]) => ({
    code,
    signal,
    stdout,
    stderr,
    json: stdout.trim() ? JSON.parse(stdout) : null,
    ms: performance.now() - started,
  }));
  return { child, done };
}

export const runHook = (...args) => startHook(...args).done;
