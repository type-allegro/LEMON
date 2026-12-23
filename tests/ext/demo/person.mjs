// The person's own VS Code and its profile (demo.mjs --person). Two ways, chosen by what is there:
//
// - It is closed: the demo starts it with the person's user data and extensions on a display of its
//   own, with a DevTools port on 127.0.0.1 as for a temporary one. The windows VS Code will open the
//   next time (storage.json) come back as they were.
// - It is open: VS Code allows one program per user data, so the demo asks the running one for a new
//   window of the profile (`code --profile <name> --new-window <folder>`) and drives only that window.
//   A running VS Code has no DevTools port; Node's own debugging signal (SIGUSR1) opens the inspector
//   of its main process on 127.0.0.1:9229, Electron's `webContents.debugger` gives the same protocol
//   for that one window, frames included, and the inspector is closed at the end. No screen is
//   recorded, so Wayland asks nothing. The window must stay visible: a covered window paints nothing.
//
// Settings of the profile are the demo's while it runs and come back byte for byte.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect as connectTo } from "./cdp.mjs";
import { profileFolder } from "./setup.mjs";
import { sleep, until } from "./vscode.mjs";

const INSPECTOR = 9229;

export const personData = () => ({
  userData: process.env.LEMON_DEMO_USER_DATA ?? join(homedir(), ".config", "Code"),
  extensions: process.env.LEMON_DEMO_EXTENSIONS ?? join(homedir(), ".vscode", "extensions"),
});

/** The main process of the VS Code that has this user data open, or null. */
export function runningVSCode(userData) {
  const lock = join(userData, "code.lock");
  if (!existsSync(lock)) return null;
  const pid = Number(readFileSync(lock, "utf8").trim());
  try {
    process.kill(pid, 0);
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("code") ? pid : null;
  } catch {
    return null;
  }
}

/**
 * The names of the variables a new window of the running VS Code would have beside `env`: it gets the
 * ones it is given on top of the program's own. One that names another folder for the settings of an
 * agent would send Connect and the agents there, past the temporary HOME of the stand-ins and past
 * the backup of a real run.
 */
export function inherited(pid, env) {
  return readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .map((entry) => entry.split("=")[0])
    .filter(
      (name) => /^(CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|LEMON_)/.test(name) && !(name in env),
    );
}

/** Puts the demo's settings in the profile; the function it gives puts the person's back. */
export function lendProfile({ userData, profile, own, open }) {
  const folder = profileFolder(userData, profile);
  if (!folder)
    throw new Error(`VS Code has no profile "${profile}". Make it once: Profiles: New Profile….`);
  // storage.json belongs to a running VS Code: only a closed one gets its windows back from here.
  const files = [
    join(folder, "settings.json"),
    ...(open ? [] : [join(userData, "User", "globalStorage", "storage.json")]),
  ];
  const before = files.map((path) => [path, existsSync(path) ? readFileSync(path) : null]);
  mkdirSync(folder, { recursive: true });
  writeFileSync(files[0], JSON.stringify(own, null, 2));
  return () => {
    for (const [path, bytes] of before)
      if (bytes === null) rmSync(path, { force: true });
      else writeFileSync(path, bytes);
  };
}

/** What runs inside VS Code's main process: one window's DevTools, reached through its debugger. */
function mainSide(words) {
  const key = "__lemonDemo";
  const electron = process
    .getBuiltinModule("node:module")
    .createRequire(process.resourcesPath + "/app/package.json")("electron");
  if (globalThis[key]) return globalThis[key].id;
  const all = electron.BrowserWindow.getAllWindows();
  const window = all.find((w) => words.every((word) => w.getTitle().includes(word)));
  if (!window) return null;
  const plain = (button) => button.replace(/[_&]/g, "");
  const { debugger: devtools } = window.webContents;
  const targets = new Map();
  devtools.attach("1.3");
  devtools.on("message", (_event, method, params) => {
    if (method === "Target.attachedToTarget")
      targets.set(params.sessionId, { ...params.targetInfo, sessionId: params.sessionId });
    if (method === "Target.targetInfoChanged")
      for (const target of targets.values())
        if (target.targetId === params.targetInfo.targetId)
          Object.assign(target, params.targetInfo);
    if (method === "Target.detachedFromTarget") targets.delete(params.sessionId);
  });
  // A question of the desktop to this window waits for the driver, which answers it by its button;
  // the questions of every other window go on as they are.
  const { dialog } = electron;
  const ask = dialog.showMessageBox;
  const questions = [];
  dialog.showMessageBox = (...args) =>
    args[0] === window
      ? new Promise((resolve) => questions.push({ ...args[1], resolve }))
      : ask.apply(dialog, args);
  let heard = Date.now();
  const state = {
    id: window.id,
    answer(label) {
      const found = questions.findIndex((q) => q.buttons.some((b) => plain(b).includes(label)));
      if (found < 0) return null;
      const [{ message, buttons, resolve }] = questions.splice(found, 1);
      resolve({
        response: buttons.findIndex((b) => plain(b).includes(label)),
        checkboxChecked: false,
      });
      return message;
    },
    /** As large as the screen lets it be; without a window manager, of a size of its own. */
    grow() {
      window.maximize();
      setTimeout(() => {
        const [width] = window.getContentSize();
        if (width < 1600) window.setBounds({ x: 0, y: 0, width: 1920, height: 1200 });
      }, 700);
    },
    ready: devtools.sendCommand("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    }),
    send(method, params, session) {
      heard = Date.now();
      return devtools.sendCommand(method, params, session || undefined);
    },
    targets: () => [...targets.values()],
    end() {
      clearInterval(watch);
      setTimeout(() => process.getBuiltinModule("node:inspector").close(), 200);
      try {
        devtools.detach();
      } catch {
        // The window has closed.
      }
      dialog.showMessageBox = ask;
      delete globalThis[key];
    },
    close: () => window.close(),
  };
  // A driver that was killed says nothing more: its window and the inspector close all the same.
  const watch = setInterval(() => {
    if (Date.now() - heard < 120_000) return;
    window.close();
    state.end();
  }, 5000);
  globalThis[key] = state;
  return state.id;
}

/** The interface of cdp.mjs's Client over the debugger of one window. */
class WindowClient {
  constructor(inspector) {
    this.inspector = inspector;
    this.page = "";
  }

  /** Evaluates in VS Code's main process; the value comes back as JSON. */
  main(expression, ms) {
    return this.inspector.evaluate(undefined, expression, ms);
  }

  send(method, params = {}, sessionId = "", ms = 30_000) {
    const call = [method, params, sessionId].map((x) => JSON.stringify(x)).join(", ");
    return this.main(`globalThis.__lemonDemo.send(${call})`, ms);
  }

  /** Makes the window itself large: a page laid out larger than its window loses clicks. */
  grow() {
    return this.main("globalThis.__lemonDemo.grow()");
  }

  /** The window itself first, then the frames of its webviews. */
  async targets() {
    const frames = await this.main("globalThis.__lemonDemo.targets()");
    return [{ type: "page", targetId: "window", url: "workbench.html" }, ...frames];
  }

  /** A webview's frame is attached already; the window needs no session. */
  async attach(targetId) {
    if (targetId === "window") return "";
    const found = (await this.targets()).find((t) => t.targetId === targetId);
    if (!found) throw new Error("The webview has closed.");
    return found.sessionId;
  }

  async evaluate(sessionId, expression, ms = 30_000) {
    const out = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
      ms,
    );
    if (out.exceptionDetails)
      throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value;
  }

  close() {
    this.inspector.close();
  }
}

/** Opens a window of the running VS Code for the demo's folder; gives its client and how to end. */
export async function openWindow({ cli, pid, userData, extensions, profile, folder, env }) {
  const taken = await fetch(`http://127.0.0.1:${INSPECTOR}/json/version`).then(
    () => true,
    () => false,
  );
  if (taken) throw new Error(`Another program debugs on port ${INSPECTOR}: end it first.`);
  const at = ["--user-data-dir", userData, "--extensions-dir", extensions, "--profile", profile];
  // This second start only hands the folder to the running program, but Chromium wants a display for it
  // all the same: the driver's own, whatever the person's session is.
  const opening = ["--new-window", "--disable-workspace-trust", "--ozone-platform=x11", folder];
  const run = spawnSync(cli, [...at, ...opening], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (run.status !== 0) throw new Error(`code --new-window failed: ${run.stderr}`);
  process.kill(pid, "SIGUSR1");
  const inspector = await until("the inspector of VS Code", () =>
    connectTo(INSPECTOR).catch(() => null),
  );
  const client = new WindowClient(inspector);
  const title = JSON.stringify([folder.split("/").at(-1), profile]);
  try {
    await until("the new window", () => client.main(`(${mainSide})(${title})`));
    await client.main("globalThis.__lemonDemo.ready.then(() => true)");
  } catch (error) {
    await client.main('process.getBuiltinModule("node:inspector").close()').catch(() => undefined);
    throw error;
  }
  await sleep(500);
  return {
    client,
    /** Answers a question of the desktop to this window: true when there was one with that button. */
    native: async (label) =>
      (await client.main(`globalThis.__lemonDemo.answer(${JSON.stringify(label)})`)) !== null,
    /** Closes the demo's window alone, lets go of it, and closes the inspector. */
    async end() {
      await client.main("globalThis.__lemonDemo.close()").catch(() => undefined);
      await sleep(1500);
      await client.main("globalThis.__lemonDemo?.end()").catch(() => undefined);
      client.close();
    },
  };
}
