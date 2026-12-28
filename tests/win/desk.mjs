// A host, hooks, an agent and a window of Windows, each a process of its own that can be ended by its
// ID, started as the app and the agents start them.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sent } from "../app/stand-in-host.mjs";
import { end, isRunning, nameOf, ready } from "./processes.mjs";
import {
  Client,
  atEnd,
  binary,
  calledNow,
  cleanup,
  environment,
  scratch,
  startHook,
  startHostAlone,
  waitFor,
} from "./support.mjs";

const WINDOW = fileURLToPath(new URL("window.mjs", import.meta.url));

/** Ends one process at once, as the task manager does: one that the test knows to run. */
export async function kill(process) {
  assert.ok(await end(process), `process ${process}`);
}

export function runs(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** A child of this test, and nothing of it is left at the end. */
export function own(t, args, options) {
  const child = spawn(process.execPath, args, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
  atEnd(t, () => child.kill());
  return child;
}

/**
 * A host and a window on it, each a process of its own. `install` puts the program into the data
 * folder first and answers where it is.
 */
export async function desk(t, { install = () => binary } = {}) {
  await ready();
  const clean = cleanup(t);
  const base = clean.dir(scratch("killed 죽은"));
  const at = { base, root: join(base, "data"), cwd: join(base, "work") };
  for (const folder of [at.root, at.cwd]) mkdirSync(folder);
  at.program = await install(at);
  at.start = async () => {
    at.host = await startHostAlone(at.root, { program: at.program });
    // By its name: the test can have ended it, and another program has its number then.
    const host = await nameOf(at.host);
    atEnd(t, async () => {
      await end(host);
      await waitFor(async () => !(await isRunning(host)), { label: "the end of the host" });
    });
  };
  at.open = async () => {
    at.window = own(t, [WINDOW, at.root], { env: environment(at.root) });
    await once(at.window.stdout, "data");
    at.client = new Client(at.root);
    const { client } = at;
    atEnd(t, () => client.close());
  };
  /** The cards with an answer to give: one that ended stays readable for 4 s. */
  at.cards = async () =>
    (await at.client.rpc("app.state")).requests.filter(({ can }) => can.length > 0);
  at.ended = async (conversation) =>
    (await at.client.rpc("app.state")).calls.find(({ id }) => id.endsWith(conversation))?.ended;
  at.payload = (conversation) =>
    sent("claude-code", "PermissionRequest", { session_id: conversation, cwd: at.cwd });
  /** A conversation that called, and a hook of it that waits for the window. */
  at.asks = async (conversation, more) => {
    const call = calledNow(at.root, conversation, at.cwd, more);
    await at.client.rpc("call.open", { call });
    const hook = startHook(at.root, "claude-code", at.payload(conversation), {
      program: at.program,
    });
    const card = async () => (await at.cards()).some(({ call }) => call?.endsWith(conversation));
    const ended = hook.done.then(({ code, stderr }) => assert.fail(`it ended: ${code} ${stderr}`));
    await Promise.race([waitFor(card, { label: "the card" }), ended]);
    ended.catch(() => {});
    return hook;
  };
  await at.start();
  await at.open();
  return at;
}
