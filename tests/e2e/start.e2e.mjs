// The data folder LEMON uses when LEMON_DATA_DIR is not set: a folder that cannot be made gives the
// same window, the same sentence and the same exit code as one named by LEMON_DATA_DIR, and a
// folder that can be made is made and used as before.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { _electron } from "playwright";
import {
  appEnv,
  connected,
  dispose,
  electronPath,
  findProcesses,
  hostProcesses,
  listAll,
  makeBox,
  repoRoot,
  sandboxUnavailable,
  statusText,
  waitFor,
  within,
} from "./app.mjs";

const off = sandboxUnavailable();
const linux = process.platform === "linux";
const args = [
  ...(off ? ["--no-sandbox"] : []),
  ...(linux ? ["--ozone-platform=x11"] : []),
  repoRoot,
];

const skipWhy = !linux
  ? "the folder of the profile is read from the system on Windows, not from %APPDATA%, so one process cannot be given an unusable one without touching the real profile"
  : process.getuid?.() === 0
    ? "root may write into a folder without write permission"
    : false;

/**
 * The environment of an app that finds its data folder by itself. Every variable that would
 * name it is removed (a null value), then the given ones are set.
 */
function defaultEnv(box, env) {
  const full = appEnv(box, env);
  delete full.LEMON_DATA_DIR;
  for (const [name, value] of Object.entries(env)) if (value === null) delete full[name];
  return full;
}

/** Start the app with a data folder of its own choice and wait for it to end. */
async function startAndRead(box, env, until) {
  const child = spawn(electronPath, args, {
    cwd: repoRoot,
    env: defaultEnv(box, env),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  child.stdout.on("data", (chunk) => (said += chunk));
  const exited = new Promise((done) =>
    child.once("exit", (code, signal) => done({ code, signal })),
  );
  try {
    await waitFor(() => until(said), "the output of the app", 20000);
    return { said, child };
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

/** Launch with Playwright and an environment as defaultEnv makes it. */
async function launchDefault(box, env, ready) {
  const app = await _electron.launch({
    executablePath: electronPath,
    args,
    cwd: repoRoot,
    chromiumSandbox: !off,
    timeout: 30000,
    artifactsDir: box.artifacts,
    env: defaultEnv(box, env),
  });
  const child = app.process();
  box.apps.set(app, child);
  child.once("exit", () => box.apps.delete(app));
  const page = await app.firstWindow({ timeout: 30000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.detach();
  if (ready) await connected(page);
  return { app, child, page };
}

const sentence = "The data folder cannot be created or written";

const cases = [
  {
    name: "XDG_CONFIG_HOME is a folder without write permission",
    env: (locked) => ({ XDG_CONFIG_HOME: locked }),
    folder: (locked) => join(locked, "LEMON"),
    home: false,
  },
  {
    name: "XDG_CONFIG_HOME is not set and HOME is a folder without write permission",
    env: (locked) => ({ XDG_CONFIG_HOME: null, HOME: locked }),
    folder: (locked) => join(locked, ".config", "LEMON"),
    home: true,
  },
];

for (const one of cases) {
  test(
    "a default data folder that cannot be made ends with one message, the same sentence on stderr and a non-zero exit: " +
      one.name,
    { skip: skipWhy },
    async () => {
      const box = makeBox();
      const locked = join(box.dir, "locked");
      try {
        mkdirSync(locked);
        chmodSync(locked, 0o500);
        const folder = one.folder(locked);
        const env = one.env(locked);
        const wanted = `${sentence}: ${folder} (EACCES).`;

        // The first start reads stderr.
        const first = await startAndRead(box, env, (text) => text.includes(sentence));
        const lines = first.said.split(/\r?\n/).filter((l) => l.includes(sentence));
        assert.deepEqual(lines, [wanted], "the sentence once, naming the folder LEMON would use");
        assert.ok(!/\n\s+at /.test(first.said), "no stack trace on stderr: " + first.said);
        assert.ok(
          !/EACCES: permission denied|Error:|Failed to get|Uncaught|threw an error/.test(
            first.said,
          ),
          "no uncaught error: " + first.said,
        );
        await waitFor(
          () => findProcesses(box.dir).length === 0,
          "the processes of the first start to end",
          20000,
        );

        // The second start shows the window, which is closed as a person does.
        const run = await launchDefault(box, env, false);
        const ended = new Promise((done) =>
          run.child.once("exit", (code, signal) => done({ code, signal })),
        );
        await waitFor(
          async () => (await run.page.locator("body").innerText()).includes("could not start"),
          "the message",
          15000,
        );
        const text = await run.page.locator("body").innerText();
        assert.match(text, /LEMON could not start/);
        assert.ok(text.includes(wanted), text);
        assert.equal(await run.page.evaluate(() => typeof window.lemon), "undefined");
        assert.deepEqual(
          findProcesses("serve --root", box.dir).map((p) => p.line),
          [],
          "no host was started",
        );
        assert.deepEqual(listAll(locked), [], "nothing was made beside or inside the folder");
        await run.app.evaluate(({ BrowserWindow }) => {
          for (const w of BrowserWindow.getAllWindows()) w.close();
        });
        const end = await within(ended, 20000, "the app to end after the message was closed");
        assert.equal(end.code, 1, "the exit code: " + JSON.stringify(end));
        await waitFor(
          () => findProcesses(box.dir).length === 0,
          "the processes of the second start to end",
          20000,
        );

        // Nothing was made: not the folder, no lock, nothing in the folder that was not writable.
        assert.ok(!existsSync(folder), "the data folder was not made");
        assert.deepEqual(listAll(locked), [], "nothing beside or inside the locked folder");
        assert.equal(statSync(locked).mode & 0o777, 0o500, "the folder is as it was");
        // The profile of the box got no configuration folder either (the cache folder of fontconfig
        // and the like is not LEMON's).
        assert.ok(!existsSync(join(box.home, ".config")), "no configuration folder in the profile");
        assert.ok(!existsSync(join(box.home, ".local")), "no data folder in the profile");
        assert.deepEqual(
          listAll(box.tmp).filter((p) => /lemon|singleton|lock/i.test(p)),
          [],
          "no lock in the temporary folder",
        );
      } finally {
        try {
          chmodSync(locked, 0o700);
        } catch {
          // Not made in this run.
        }
        await dispose(box);
      }
    },
  );
}

test(
  "a default data folder that can be made is made in a fresh home and the app connects",
  { skip: skipWhy },
  async () => {
    const box = makeBox();
    try {
      // No variable names the folder: it is ~/.config/LEMON of a home that has no .config yet.
      const folder = join(box.home, ".config", "LEMON");
      assert.ok(!existsSync(join(box.home, ".config")));
      const run = await launchDefault(box, { XDG_CONFIG_HOME: null }, true);
      assert.match(await statusText(run.page), /Connected/);
      assert.ok(statSync(folder).isDirectory(), "the default data folder was made");
      assert.equal(statSync(folder).mode & 0o777, 0o700);
      assert.equal(
        statSync(join(folder, "host")).mode & 0o777,
        0o700,
        "the host folder is private",
      );
      const root = join(folder, "host");
      const hosts = findProcesses("serve --root " + root);
      assert.equal(hosts.length, 1, "the host works in the default folder");
      assert.equal(hostProcesses({ host: root }, "serve", "").length, 1);
      assert.ok(existsSync(join(root, "host.sock")), "the host listens in the default folder");
      await run.page.evaluate(() => window.lemon.windowAction("close"));
      await within(new Promise((done) => run.child.once("exit", done)), 20000, "the app to end");
      await waitFor(
        () => findProcesses(box.dir).length === 0,
        "the processes of the app to end",
        20000,
      );
      assert.ok(existsSync(join(folder, "window.json")), "the window size is kept in the folder");
    } finally {
      await dispose(box);
    }
  },
);
