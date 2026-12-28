// A window that ends without its button (docs/desktop.md sections 10.3 and 16.2): its process is
// killed, Windows asks it to close, or the person signs out of Windows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "../host.mjs";
import { end, nameOf } from "../win/processes.mjs";
import {
  act,
  dispose,
  findProcesses,
  hostProcesses,
  launch,
  mainPid,
  makeBox,
  repoRoot,
  tellsWhatRuns,
  waitFor,
  within,
} from "./app.mjs";
import { playHost } from "./played.mjs";

const windows = process.platform === "win32";
const ONLY_WINDOWS = !windows && "it is about the messages Windows sends to a window";
const VERSION = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
const PLACE = { x: 70, y: 40, width: 1000, height: 700 };

const inWindow = (app, body, arg) =>
  app.evaluate(
    ({ BrowserWindow }, [source, value]) =>
      new Function("win", "arg", "return (" + source + ")(win, arg)")(
        BrowserWindow.getAllWindows()[0],
        value,
      ),
    [String(body), arg],
  );
const exits = (app) => new Promise((done) => app.process().once("exit", (code) => done(code)));
/** Resolves once nothing holds the output of the program any more. */
const silent = (app) => new Promise((done) => app.process().once("close", done));

async function done(page, action) {
  const reply = await act(page, action);
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}

/** Moves the window and waits until its place is stored. Resolves that place. */
async function moved(app, box) {
  await inWindow(app, (win, bounds) => win.setBounds(bounds), PLACE);
  const placed = await inWindow(app, (win) => win.getNormalBounds());
  const file = join(box.root, "app", "window.json");
  const stored = () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")).x === placed.x;
  await waitFor(stored, "the place to be stored");
  return placed;
}

const WM_CLOSE = 0x10;
const WM_QUERYENDSESSION = 0x11;
const WM_ENDSESSION = 0x16;
const ENDSESSION_LOGOFF = 0x80000000;

/**
 * Sends messages to a window as Windows does and waits for each answer, 5 s at most: a window that
 * takes longer is what "This app is preventing you from signing out" is about. Resolves
 * `{ answered, result, ms }` of each.
 */
function sends(handle, ...messages) {
  const script = `
Add-Type -Namespace Win -Name Window -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr SendMessageTimeoutW(IntPtr window,
  uint message, IntPtr word, IntPtr more, uint flags, uint wait, out IntPtr result);
'@
foreach ($line in $env:LEMON_MESSAGES.Split(';')) {
  $message, $word, $more = $line.Split(',')
  $result = [IntPtr]::Zero
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $sent = [Win.Window]::SendMessageTimeoutW([IntPtr][long]$env:LEMON_WINDOW, [uint32]$message,
    [IntPtr][long]$word, [IntPtr][long]$more, 0, 5000, [ref]$result)
  "$([long]$sent) $([long]$result) $($watch.ElapsedMilliseconds)"
}`;
  const out = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        LEMON_WINDOW: handle,
        LEMON_MESSAGES: messages.map((message) => message.join()).join(";"),
      },
    },
  );
  return out
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(" ").map(Number))
    .map(([sent, result, ms]) => ({ answered: sent !== 0, result, ms }));
}
const handleOf = (app) =>
  inWindow(app, (win) => win.getNativeWindowHandle().readBigUInt64LE(0).toString());

/** A window on a played host in which two pieces of work run, which hears every question. */
async function working(box) {
  const host = playHost(join(box.dir, "played"), { next: { version: VERSION, running: 2 } });
  const run = await launch(box, { env: { LEMONADE_HOST_BIN: host.program } });
  await run.page.evaluate(() => {
    window.questions = [];
    window.lemonade.on((event) => event.type === "closing" && window.questions.push(event.running));
  });
  return { ...run, host, questions: () => run.page.evaluate(() => window.questions) };
}

test("a killed window leaves its host, and the next one shows the same", async () => {
  const box = makeBox({ dataName: "데이터 a" });
  try {
    const first = await launch(box);
    const main = await nameOf(mainPid(first.app));
    const cwd = join(realpathSync(box.dir), "project 가");
    mkdirSync(cwd);
    const client = new Client(box.root);
    const { project } = await client.rpc("app.open", { root: cwd, change: "open-1" });
    await client.close();
    await done(first.page, { do: "settings", change: { project, mode: "pro" } });
    const placed = await moved(first.app, box);
    const hosts = () => hostProcesses(box, "serve").map(({ pid }) => pid);
    const before = hosts();
    assert.equal(before.length, 1);

    const [gone, quiet] = [exits(first.app), silent(first.app)];
    assert.ok(await end(main), "as the task manager does it");
    await within(gone, 10_000, "the program to end");
    // Whoever started LEMON from a script waits for the end of its output, not for the host.
    await within(quiet, 3_000, "the end of the output");
    assert.deepEqual(hosts(), before, "the host waits for the next window");

    const second = await launch(box);
    assert.deepEqual(hosts(), before);
    const settings = await done(second.page, { do: "settings", change: {} });
    assert.deepEqual([settings.project, settings.mode], [project, "pro"]);
    assert.deepEqual(await inWindow(second.app, (win) => win.getNormalBounds()), placed);
    await second.close();
    // Nothing of the killed one stays either: no helper process of it, and no host.
    await waitFor(() => findProcesses(box.dir).length === 0, "every process to end", 20_000);
  } finally {
    await dispose(box);
  }
});

test(
  "Windows asks a window to close, which asks the person as its button does",
  {
    skip: ONLY_WINDOWS,
  },
  async () => {
    const box = makeBox();
    try {
      const { app, host, questions } = await working(box);
      const gone = exits(app);
      const handle = await handleOf(app);
      // A page that is gone or hangs does not answer.
      const asked = () => within(questions(), 2_000, "the page").catch((error) => error.message);
      assert.ok(sends(handle, [WM_CLOSE, 0, 0])[0].answered);
      await waitFor(async () => (await questions()).length === 1, "the question");
      assert.deepEqual(await questions(), [2]);
      await delay(2_500);
      assert.equal(app.process().exitCode, null, "the person reads");
      const [again] = sends(handle, [WM_CLOSE, 0, 0]);
      const code = await within(gone, 10_000, "the program to end").catch(async (error) => {
        console.error("e2e: the second message to close:", again, "questions:", await asked());
        await tellsWhatRuns(box, app.process());
        throw error;
      });
      assert.equal(code, 0);
      assert.equal(host.read().running, 2, "the work goes on");
    } finally {
      await dispose(box);
    }
  },
);

test(
  "signing out of Windows is not held up by work that runs, and loses nothing",
  {
    skip: ONLY_WINDOWS,
  },
  async () => {
    const box = makeBox();
    try {
      const { app, page, host, questions } = await working(box);
      await done(page, { do: "settings", change: { mode: "pro" } });
      const placed = await moved(app, box);
      const main = await nameOf(mainPid(app));
      const gone = exits(app);
      const handle = await handleOf(app);
      const [asked] = sends(handle, [WM_QUERYENDSESSION, 0, ENDSESSION_LOGOFF]);
      assert.ok(asked.answered && asked.ms < 2_000, `${asked.ms} ms`);
      assert.equal(asked.result, 1, "the window agrees");
      // Longer than the count of what runs takes, after which its button would ask.
      await delay(1_500);
      assert.deepEqual(await within(questions(), 5_000, "the page"), []);
      const [ended] = sends(handle, [WM_ENDSESSION, 1, ENDSESSION_LOGOFF]);
      assert.ok(ended.ms < 2_000, `${ended.ms} ms`);
      // Windows ends every process of the person right after that, the hosts too.
      await end(main);
      await within(gone, 10_000, "the program to end");
      host.write(null);

      const next = await launch(box, { env: { LEMONADE_HOST_BIN: host.program } });
      assert.equal((await done(next.page, { do: "settings", change: {} })).mode, "pro");
      assert.deepEqual(await inWindow(next.app, (win) => win.getNormalBounds()), placed);
    } finally {
      await dispose(box);
    }
  },
);
