// N5, no event lost when VS Code is killed (docs/extension.md section 25): the process tree of a VS
// Code window is ended with SIGKILL (taskkill /T /F on Windows) while 100 saves and 100 hook events
// are being recorded. After the window starts again the journal must hold all 100 hook events and
// every save whose `journal.record` call had returned before the kill.
//
//   node scripts/measure-ext/kill-vscode.mjs [--json <file>] [--build]
//
// The window runs extension/out (built by `npx tsc -p extension/tsconfig.build.json`, which --build
// does first) with the host program LEMON_TEST_HOST_BIN, else LEMON_TEST_HOST, else the release host.
//
// Evidence. Every run keeps, for each of the 100 hook events, the links it passed (the harness
// sent it; `record` started, read its input, wrote the temporary file, renamed it or gave up and
// why; the host saw the file and stored it; the journal row), with the listing of the spool folder
// and the host's log at the end: `events.json`, `summary.txt`, `trace.jsonl`, `spool.txt`,
// `host.log` and `harness.json`. They go to the folder LEMON_N5_EVIDENCE names; without it to
// `.lemon-dev/n5/<time>-<process>` of this repository, which a run that passes removes again. The
// files are written as the run goes, so a run that fails, or is stopped, leaves them behind.
//
// Reproducing a lost hook event. `record` once lost the event whose caller handed it a whole document
// and did not close its stdin within the 2 s that `record` has. This harness was such a caller by
// chance: the kill listed the machine's processes with synchronous children, which held its event
// loop, and so the stdin of a hook event in flight, for seconds. The kill no longer holds it
// (./processes.mjs), so LEMON_N5_HOOK_IN_FLIGHT=1 makes the case on purpose: the hook event at which
// the window is killed has its document written and its stdin held open until the kill has ended,
// and for HOOK_HELD_MS at least. `killedWhile.hookEventHeld` names it, and `killedWhile
// .hookEventInFlight` says of any run whether a hook event was in flight when the kill started.
import "./prelude.mjs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import { runTests } from "@vscode/test-electron";
import {
  allEvents,
  hook,
  removeTree,
  scratch,
  serve,
  waitFor,
} from "../../tests/ext/support/index.mjs";
import { makeWorkspace } from "../../tests/ext/real/workspace.mjs";
import { binary } from "../../tests/host.mjs";
import {
  cleanElectronEnvironment,
  ensureDisplay,
  findVSCode,
  windowArgs,
  windowFolders,
} from "./code.mjs";
import { repo, sleep } from "./env.mjs";
import { hookEvidence, jsonLines, listTree, sentence } from "./hook-evidence.mjs";
import { killWindow, windowTops } from "./processes.mjs";

export const SAVES = 100;
export const HOOK_EVENTS = 100;
/**
 * The window is killed once this many saves have been started and this many hook events recorded,
 * and at least ACKED of the saves have been acknowledged: both streams are then half way through.
 */
const KILL_AFTER = 50;
const ACKED = 5;
/** One hook event keeps its stdin open during the kill (see "Reproducing a lost hook event"). */
const HOOK_IN_FLIGHT = process.env.LEMON_N5_HOOK_IN_FLIGHT === "1";
/** How long that is at least: longer than the 2 s after which `record` ends. */
const HOOK_HELD_MS = 2500;
/** Pause between two hook events. */
const HOOK_GAP_MS = 10;

const suitePath = join(repo, "extension", "out", "test", "suite");
const testsPath = join(repo, "scripts", "measure-ext", "vscode-suite.cjs");

export function buildExtension() {
  const tsc = join(repo, "node_modules", "typescript", "bin", "tsc");
  const built = spawnSync(
    process.execPath,
    [tsc, "-p", join(repo, "extension", "tsconfig.build.json")],
    {
      cwd: repo,
      stdio: "inherit",
    },
  );
  if (built.status !== 0) throw new Error("The extension did not compile.");
}

/** Starts a VS Code window; resolves with its exit status, never rejects. */
export function startWindow({ vscode, folders, workspace, task, env }) {
  if (process.platform === "linux") delete process.env.WAYLAND_DISPLAY;
  cleanElectronEnvironment();
  // VS Code is chatty: show the lines of the suite, keep the rest.
  let pending = "";
  const capture = new Writable({
    write(chunk, _encoding, done) {
      pending += chunk.toString("utf8");
      const rows = pending.split("\n");
      pending = rows.pop() ?? "";
      for (const row of rows) if (/^\s{2,}(ok|FAIL)\b/.test(row)) console.log(row);
      done();
    },
  });
  return runTests({
    stdout: capture,
    stderr: capture,
    vscodeExecutablePath: vscode,
    extensionDevelopmentPath: join(repo, "extension"),
    extensionTestsPath: testsPath,
    launchArgs: [workspace, ...windowArgs(folders), "--disable-extensions"],
    extensionTestsEnv: {
      LEMON_EXTERNAL_PROVIDERS: "off",
      LEMON_MEASURE_TASK: task,
      LEMON_MEASURE_SUITE: suitePath,
      ...env,
    },
  }).then(
    () => ({ ok: true }),
    (error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
  );
}

const lines = (file) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

/**
 * Runs `lemon-host record` with `payload` on stdin the way a Claude Code hook does, as `record` of
 * tests/ext/support does, and also notes when each thing happened: the row is appended to `log`
 * before this returns. `flight.now` is true from the moment the payload is handed to the pipe
 * until `record` has ended. With `hold`, stdin is closed only once that promise is settled.
 */
async function sendHook(root, payload, { log, traceFile, about, flight, hold = null }) {
  const row = { ...about, spawnedAt: Date.now() };
  const child = spawn(
    binary,
    ["record", "--root", root, "--source", "claude-code", "--phase", "post"],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", LEMON_SPOOL_TRACE: traceFile },
    },
  );
  row.pid = child.pid ?? null;
  child.stdout.resume();
  child.stdin.on("error", (error) => (row.stdinError = error.code ?? String(error)));
  // "finish": the payload is written and this end of the pipe is closed, so record reads its end.
  child.stdin.on("finish", () => (row.stdinFinishedAt = Date.now()));
  const closed = once(child, "close");
  child.stdin.write(JSON.stringify(payload));
  flight.now = true;
  if (hold) {
    flight.held = about.hook;
    await hold;
  }
  child.stdin.end();
  row.stdinEndCalledAt = Date.now();
  const [code] = await closed;
  flight.now = false;
  row.exitedAt = Date.now();
  row.exit = code;
  appendFileSync(log, JSON.stringify(row) + "\n");
  return row;
}

/**
 * Notes every span of more than 250 ms in which this process's event loop did not run (a
 * synchronous child, as the process listing of the kill, holds it). `stop()` returns the spans.
 */
function watchEventLoop() {
  const gaps = [];
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (now - last > 250) gaps.push({ from: last, to: now });
    last = now;
  }, 20);
  timer.unref();
  return {
    gaps,
    stop() {
      clearInterval(timer);
      return gaps;
    },
  };
}

/** Where this run's evidence goes, and whether a run that passes keeps it. */
function evidenceFolder() {
  const named = process.env.LEMON_N5_EVIDENCE;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  const dir = named ? resolve(named) : join(repo, ".lemon-dev", "n5", `${stamp}-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  return { dir, keep: Boolean(named) };
}

const tally = (seen, expected) => {
  let lost = 0;
  let duplicated = 0;
  for (const key of expected) {
    const n = seen.get(key) ?? 0;
    if (n === 0) lost += 1;
    if (n > 1) duplicated += n - 1;
  }
  return { lost, duplicated };
};

/** One kill. Resolves with the counts; `pass` is true when nothing acknowledged was lost. */
export async function killVscode({ vscode = findVSCode() } = {}) {
  if (!vscode) throw new Error("VS Code is not installed here (set LEMON_VSCODE).");
  const base = scratch("kill-vscode");
  const share = join(base, "share");
  mkdirSync(share, { recursive: true });
  const folders = windowFolders(base, { "lemon.hostPath": binary });
  const workspace = makeWorkspace(join(base, "ws"), {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(base, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  });
  const needle = folders.userData;
  const evidence = evidenceFolder();
  const traceFile = join(evidence.dir, "trace.jsonl");
  const hookLog = join(evidence.dir, "harness-hooks.jsonl");
  const loop = watchEventLoop();
  const notes = { startedAt: Date.now(), host: binary, root: folders.root };
  let hostLog = "";
  let host;
  let journalEvents = null;
  let passed = false;
  try {
    host = await serve(folders.root, undefined, { LEMON_SPOOL_TRACE: traceFile });
    host.process.stderr.on("data", (data) => (hostLog += data));
    const env = {
      LEMON_KILL_DIR: share,
      LEMON_TEST_ROOT: folders.root,
      LEMON_TEST_WORKSPACE: workspace,
    };
    const workerEnd = startWindow({ vscode, folders, workspace, task: "kill-worker", env });
    let ended = null;
    void workerEnd.then((r) => (ended = r));
    const ready = await waitFor(
      () => (existsSync(join(share, "ready.json")) ? true : ended ? ended : false),
      {
        timeout: 60_000,
        label: "the window to be ready",
      },
    );
    if (ready !== true)
      throw new Error(`The window ended before it was ready: ${JSON.stringify(ready)}`);

    // The window's processes, found before both streams start: at the kill nothing is left to do
    // but the kill, so it falls between the saves and hook events under way at that moment.
    const tops = await windowTops(needle);
    if (tops.length === 0) throw new Error("The window's processes were not found.");

    // 100 hook events from outside the window (agents do not live in VS Code).
    let sent = 0;
    let windowAlive = true;
    const flight = { now: false, held: null };
    let killOver;
    const killEnded = new Promise((done) => (killOver = done));
    const hooks = (async () => {
      for (let i = 0; i < HOOK_EVENTS; i++) {
        // Hook event i is recorded when the window has started save i: the two run side by side.
        await waitFor(() => !windowAlive || lines(join(share, "attempts.jsonl")).length >= i, {
          timeout: 60_000,
          interval: 2,
          label: `save ${i} to start`,
        });
        const run = await sendHook(
          folders.root,
          hook("kill-vscode-session", "PostToolUse", workspace, {
            tool_name: "Bash",
            tool_input: { command: `printf kill-hook-${i}` },
            tool_response: { stdout: `kill-hook-${i}`, interrupted: false },
            duration_ms: 1,
          }),
          {
            log: hookLog,
            traceFile,
            flight,
            about: { hook: i, command: `printf kill-hook-${i}` },
            hold:
              HOOK_IN_FLIGHT && i === KILL_AFTER
                ? Promise.all([killEnded, sleep(HOOK_HELD_MS)])
                : null,
          },
        );
        if (run.exit !== 0) throw new Error(`record exited ${run.exit}`);
        sent += 1;
        appendFileSync(
          join(share, "hooks.jsonl"),
          JSON.stringify({ hook: i, at: Date.now() }) + "\n",
        );
        await sleep(HOOK_GAP_MS);
      }
    })();

    // A failure of the hook loop is raised where it is awaited below.
    hooks.catch(() => undefined);
    await waitFor(
      () =>
        lines(join(share, "acks.jsonl")).filter((a) => a.stored > 0).length >= ACKED &&
        lines(join(share, "attempts.jsonl")).length >= KILL_AFTER &&
        sent >= KILL_AFTER &&
        (!HOOK_IN_FLIGHT || flight.held !== null),
      { timeout: 60_000, interval: 2, label: `${KILL_AFTER} saves and hook events under way` },
    );
    // A window that ended by itself has given its process IDs back: they are not killed.
    if (ended) throw new Error(`The window ended before the kill: ${JSON.stringify(ended)}`);
    const killedWhile = {
      savesAcknowledged: lines(join(share, "acks.jsonl")).filter((a) => a.stored > 0).length,
      savesAttempted: lines(join(share, "attempts.jsonl")).length,
      hookEventsSent: sent,
      // A `record` was running that had been handed its document.
      hookEventInFlight: flight.now,
      ...(HOOK_IN_FLIGHT ? { hookEventHeld: flight.held } : {}),
      signal: process.platform === "win32" ? "taskkill /T /F" : "SIGKILL",
    };
    windowAlive = false;
    notes.killStartedAt = Date.now();
    const killed = await killWindow(needle, tops).finally(killOver);
    notes.killEndedAt = Date.now();
    Object.assign(killedWhile, { processTreeKilled: killed });
    notes.killedWhile = killedWhile;
    if (killed.left > 0)
      throw new Error(`${killed.left} processes of the window are still running`);
    await hooks;
    const acked = lines(join(share, "acks.jsonl")).filter(
      (a) => a.stored > 0 && a.source === "vscode",
    );
    const attempted = lines(join(share, "attempts.jsonl")).map((a) => a.path);
    Object.assign(killedWhile, {
      savesAcknowledgedAtEnd: acked.length,
      savesAttemptedAtEnd: attempted.length,
      hookEventsSentAtEnd: sent,
    });

    // The window starts again; the host kept running.
    const { client } = host;
    // Empty of everything the host still ingests: the published files, and a file its `record`
    // left under its temporary name, which the host takes over a few seconds later (section 4.1).
    const spool = join(folders.root, "spool");
    const unpublished = () =>
      existsSync(spool) && readdirSync(spool).some((name) => name.endsWith(".json.tmp"));
    await waitFor(
      async () => (await client.rpc("journal.status")).spoolPending === 0 && !unpublished(),
      { timeout: 60_000, label: "the spool to be empty" },
    );
    const second = await startWindow({
      vscode,
      folders,
      workspace,
      task: "kill-verify",
      env,
    });
    if (!second.ok) throw new Error(`The restarted window failed: ${second.error}`);
    const seen = JSON.parse(readFileSync(join(share, "verify.json"), "utf8"));
    // The journal read by the host directly agrees with what the window saw.
    const ws = (await client.rpc("journal.workspaces")).workspaces?.[0] ?? null;
    const events = seen.events;
    journalEvents = events.map((e) => ({ seq: e.seq, command: e.command }));
    if (process.env.LEMON_MEASURE_DEBUG)
      writeFileSync(process.env.LEMON_MEASURE_DEBUG, JSON.stringify(events));

    const countOf = (pick) => {
      const map = new Map();
      for (const e of events) {
        const key = pick(e);
        if (key !== null) map.set(key, (map.get(key) ?? 0) + 1);
      }
      return map;
    };
    const hookEvents = countOf((e) =>
      e.command && String(e.command).startsWith("printf kill-hook-") ? e.command : null,
    );
    // A saved file is in the journal when an edit event names it (the host may also record the
    // file again as the result of a command that ran at the same time: that is not a second save).
    const saveEvents = countOf((e) =>
      e.kind === "edit"
        ? ((e.files ?? []).find((f) => /^src\/kill\/save-\d+\.ts$/.test(f)) ?? null)
        : null,
    );
    if (killedWhile.hookEventsSent >= HOOK_EVENTS || killedWhile.savesAttempted >= SAVES) {
      throw new Error(`The window was killed too late: ${JSON.stringify(killedWhile)}`);
    }
    const hookTally = tally(
      hookEvents,
      Array.from({ length: HOOK_EVENTS }, (_, i) => `printf kill-hook-${i}`),
    );
    const savesAcked = [...new Set(acked.map((a) => a.path))];
    const saveTally = tally(saveEvents, savesAcked);
    const unacknowledgedKept = [...saveEvents.keys()].filter((p) => !savesAcked.includes(p)).length;
    const result = {
      signal: killedWhile.signal,
      killedWhile,
      saves: {
        planned: SAVES,
        acknowledged: savesAcked.length,
        lost: saveTally.lost,
        keptWithoutAcknowledgement: unacknowledgedKept,
      },
      hookEvents: { expected: HOOK_EVENTS, ...hookTally },
      restartedWindow: { eventsRead: events.length, eventsPainted: seen.windowEvents },
      workspace: ws?.id ?? null,
    };
    result.pass =
      result.hookEvents.lost === 0 &&
      result.hookEvents.duplicated === 0 &&
      result.saves.lost === 0 &&
      result.saves.acknowledged >= ACKED &&
      killedWhile.hookEventsSent < HOOK_EVENTS &&
      killedWhile.savesAttempted < SAVES;
    passed = result.pass;
    notes.result = result;
    // What became of each hook event, for the reader of a failed run (it decides nothing).
    const rows = await writeEvidence();
    result.hookEvents.lostEvents = rows.filter((r) => r.lost).map(sentence);
    result.evidence = passed && !evidence.keep ? null : evidence.dir;
    return result;
  } catch (error) {
    notes.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    await writeEvidence().catch(() => undefined);
    throw error;
  } finally {
    await killWindow(needle).catch(() => undefined);
    await host?.stop().catch(() => undefined);
    // The end of the run: what is left in the spool, and everything the host said.
    try {
      writeFileSync(
        join(evidence.dir, "spool.txt"),
        listTree(join(folders.root, "spool")).join("\n") + "\n",
      );
      const link = join(folders.root, "logs", "link.log");
      writeFileSync(
        join(evidence.dir, "host.log"),
        `== stderr of lemon-host serve (exit ${host?.process.exitCode ?? "unknown"})\n${hostLog}\n` +
          `== logs/link.log\n${existsSync(link) ? readFileSync(link, "utf8") : "(none)"}\n`,
      );
    } catch {}
    if (passed && !evidence.keep) rmSync(evidence.dir, { recursive: true, force: true });
    else console.log(`N5 evidence: ${evidence.dir}`);
    removeTree(base);
  }

  /** The milliseconds of the kill in which this process's event loop did not run. */
  function heldDuringKill() {
    const from = notes.killStartedAt ?? Infinity;
    const to = notes.killEndedAt ?? -Infinity;
    return loop.gaps.reduce(
      (n, g) => n + Math.max(0, Math.min(g.to, to) - Math.max(g.from, from)),
      0,
    );
  }

  /** Writes `events.json`, `summary.txt` and `harness.json`; resolves with the rows. */
  async function writeEvidence() {
    loop.stop();
    if (!journalEvents && host) {
      // The run ended before the restarted window read the journal: ask the host itself.
      try {
        const ws = (await host.client.rpc("journal.workspaces")).workspaces?.[0];
        journalEvents = ws
          ? (await allEvents(host.client, ws.id)).map((e) => ({
              seq: e.seq,
              command: e.detail?.kind === "command" ? e.detail.command : null,
            }))
          : [];
      } catch {}
    }
    const rows = hookEvidence({
      hooks: jsonLines(hookLog),
      trace: jsonLines(traceFile),
      events: journalEvents ?? [],
      gaps: loop.gaps,
    });
    const lost = rows.filter((r) => r.lost);
    writeFileSync(join(evidence.dir, "events.json"), JSON.stringify(rows, null, 2));
    writeFileSync(
      join(evidence.dir, "harness.json"),
      JSON.stringify({ ...notes, eventLoopBlocked: loop.gaps, endedAt: Date.now() }, null, 2),
    );
    writeFileSync(
      join(evidence.dir, "summary.txt"),
      [
        `N5 kill run, ${new Date(notes.startedAt).toISOString()}: ${passed ? "passed" : "did not pass"}`,
        `hook events sent ${rows.length}, in the journal ${rows.length - lost.length}, lost ${lost.length}` +
          (journalEvents ? "" : " (the journal could not be read)"),
        `the kill took from ${notes.killStartedAt ?? "?"} to ${notes.killEndedAt ?? "?"}` +
          ` (${notes.killStartedAt && notes.killEndedAt ? notes.killEndedAt - notes.killStartedAt : "?"} ms;` +
          ` the window's processes were ended after ${notes.killedWhile?.processTreeKilled?.killedMs ?? "?"} ms)` +
          ` and held this process for ${heldDuringKill()} ms`,
        ...(notes.error ? [`error: ${notes.error}`] : []),
        "",
        ...(lost.length > 0 ? ["Lost:", ...lost.map(sentence), ""] : []),
        "Every hook event:",
        ...rows.map((r) => `hook ${r.hook}: ${r.last}`),
        "",
      ].join("\n"),
    );
    for (const row of lost) console.log(`N5 lost ${sentence(row)}`);
    return rows;
  }
}

if (
  import.meta.url === new URL(process.argv[1], "file://").href ||
  process.argv[1]?.endsWith("kill-vscode.mjs")
) {
  ensureDisplay();
  const json = process.argv.includes("--json")
    ? process.argv[process.argv.indexOf("--json") + 1]
    : null;
  if (process.argv.includes("--build")) buildExtension();
  try {
    const result = await killVscode();
    if (json) writeFileSync(json, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.pass ? 0 : 1);
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  }
}
