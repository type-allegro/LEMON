// N6, no event lost when the host is killed (docs/extension.md section 25): SIGKILL of
// `lemonade-host serve` while 500 spool files are pending and a stand-in driven session writes its
// transcript. After the restart the journal holds the 500 hook events once each, and the transcript
// lines written while the host was down are read from the stored offset.
//
// Two ways to catch the host with 500 files pending:
//   frozen  (Linux, macOS) the host is stopped with SIGSTOP, the files are put into the spool folder,
//           the host is killed: exactly 500 files are pending at the kill.
//   midway  the files are put into the spool folder of a running host, which is killed as soon as it
//           has deleted its first file: the kill falls into the ingest of the 500 files.
// Windows has no SIGSTOP; there the 500 files are renamed into the spool folder in one burst and the
// host is killed at once, and the number pending at the kill is part of the result.
import "./prelude.mjs";
import { once } from "node:events";
import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  cleanup,
  hook,
  makeRepo,
  record,
  removeTree,
  scratch,
  serve,
  waitFor,
} from "../../tests/ext/support/index.mjs";
import { standInAgents } from "../../tests/ext/support/standin.mjs";
import { end, processes } from "../../tests/win/processes.mjs";

export const SPOOL_FILES = 500;

const MARK = "kill-spool-";

function lineOf(agent, repo, i) {
  return (
    JSON.stringify({
      type: "assistant",
      sessionId: agent,
      uuid: `u-${i}`,
      timestamp: new Date().toISOString(),
      cwd: repo,
      message: {
        id: `msg_kill_${i}`,
        model: "claude-haiku-5-5",
        role: "assistant",
        content: [{ type: "text", text: `Narration number ${i}` }],
        usage: {
          input_tokens: 3,
          output_tokens: 5,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 100,
        },
      },
    }) + "\n"
  );
}

const spoolJson = (root) =>
  readdirSync(join(root, "spool")).filter((name) => name.endsWith(".json"));

/** The stored read position of the transcript, from the journal file (null without node:sqlite). */
async function storedOffset(root, path) {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true });
    try {
      const row = db.prepare("SELECT offset, lines FROM transcripts WHERE path = ?").get(path);
      return row ? { offset: Number(row.offset), lines: Number(row.lines) } : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Puts `count` hook records into `<root>/spool` through a staging folder, with the real `record`. */
async function stageSpool(dir, root, repo, count) {
  const staging = join(dir, "staging");
  mkdirSync(join(staging, "spool"), { recursive: true, mode: 0o700 });
  const queue = Array.from({ length: count }, (_, i) => i);
  async function worker() {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      const run = await record(
        staging,
        hook("kill-spool-session", "PostToolUse", repo, {
          tool_name: "Bash",
          tool_input: { command: `printf ${MARK}${i}` },
          tool_response: { stdout: `${MARK}${i}`, interrupted: false },
          duration_ms: 1,
        }),
      );
      if (run.code !== 0) throw new Error(`record exited ${run.code}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  const names = readdirSync(join(staging, "spool")).filter((n) => n.endsWith(".json"));
  if (names.length !== count) throw new Error(`${names.length} staged files, not ${count}`);
  return () => {
    mkdirSync(join(root, "spool"), { recursive: true, mode: 0o700 });
    for (const name of names) {
      renameSync(join(staging, "spool", name), join(root, "spool", name));
    }
  };
}

/** Ends the stand-in agents that a host left. Their log has the numbers alone, so the words count too. */
async function endAgents(agents) {
  const pids = agents.agentPids();
  for (const { process, pid, command } of await processes())
    if (pids.includes(pid) && command.includes("stand-in-agent")) await end(process);
  return pids;
}

/**
 * Runs one kill. `mode` is "frozen" or "midway" (see the top of this file). Resolves with the
 * counts; `lost` and `duplicated` of hook events and of transcript lines must be 0.
 */
export async function killHost(t, options = {}) {
  const own = t ? cleanup(t) : standaloneCleanup();
  const state = { frozen: null, agents: null };
  try {
    return await killHostIn(own, state, options);
  } finally {
    // A stopped host answers no shutdown: end it first, then what it started.
    state.frozen?.kill("SIGKILL");
    if (state.agents) await endAgents(state.agents);
    await own.finish?.();
  }
}

async function killHostIn(own, state, { mode = "frozen", spoolFiles = SPOOL_FILES } = {}) {
  if (mode === "frozen" && process.platform === "win32") mode = "burst";
  const agents = standInAgents();
  state.agents = agents;
  own.dir(agents.dir);
  agents.scenario("claude", [
    { expect: "user" },
    { result: "ok" },
    { sleep: 300_000 },
    { expect: "user" },
  ]);
  const { dir, repo } = makeRepo();
  own.dir(dir);
  const root = own.dir(scratch("kill-host-root"));
  let host = own.host(await serve(root, undefined, agents.env));
  const { client } = host;
  const workspace = await client.rpc("journal.open", { root: repo });

  // A stand-in driven Claude Code session; its transcript is the file its real counterpart writes.
  const started = await client.rpc("session.start", {
    workspace: workspace.id,
    tool: "claude-code",
    mode: "direct",
    prompt: "Write the transcript",
    change: "kill-host-start",
  });
  const shown = (
    await waitFor(
      async () => {
        const s = await client.rpc("session.show", { session: started.session });
        return s.session.agentSession && s.session.process?.state === "idle" ? s : null;
      },
      { label: "the driven session to be idle" },
    )
  ).session;
  const agent = shown.agentSession;
  const slug = shown.process.cwd.replace(/[^A-Za-z0-9]/g, "-");
  const projects = join(process.env.CLAUDE_CONFIG_DIR, "projects", slug);
  mkdirSync(projects, { recursive: true });
  const transcript = join(projects, `${agent}.jsonl`);
  let written = 0;
  const writeLines = (n) => {
    for (let i = 0; i < n; i++)
      appendFileSync(transcript, lineOf(agent, shown.process.cwd, written++));
  };
  const read = async (client_, lines) =>
    waitFor(
      async () => {
        const status = await client_.rpc("transcript.status");
        return status.transcripts.find(
          (x) => x.lines >= lines && x.path.endsWith(`${agent}.jsonl`),
        );
      },
      { timeout: 30_000, label: `${lines} transcript lines read` },
    );

  const before = 20;
  writeLines(before);
  await read(client, before);
  const stored = await storedOffset(root, transcript);
  const bytesBefore = statSync(transcript).size;

  // The records to be pending: made by the real `record` into a staging folder.
  const putInSpool = await stageSpool(dir, root, repo, spoolFiles);

  const hostPid = host.process.pid;
  let frozen = false;
  if (mode === "frozen") {
    frozen = host.process.kill("SIGSTOP");
    state.frozen = host.process;
  }
  putInSpool();
  // While the host is stopped (or about to be killed) the agent keeps writing.
  const during = 30;
  writeLines(during);
  if (mode === "midway") {
    const end = Date.now() + 20_000;
    while (spoolJson(root).length >= spoolFiles && Date.now() < end) {
      await new Promise((done) => setImmediate(done));
    }
  }
  const exited = once(host.process, "exit");
  host.process.kill("SIGKILL");
  await exited;
  const pendingAtKill = spoolJson(root).length;
  // A stand-in agent started by that host is still waiting in its scenario: end it.
  const standIns = await endAgents(agents);

  const down = 40;
  writeLines(down);
  const totalLines = written;
  const fileBytes = statSync(transcript).size;

  const restartStarted = performance.now();
  host = own.host(await serve(root, undefined, agents.env));
  const again = host.client;
  await waitFor(async () => (await again.rpc("journal.status")).spoolPending === 0, {
    timeout: 60_000,
    label: "the spool to be empty",
  });
  const spoolMs = performance.now() - restartStarted;
  await read(again, totalLines);
  const restartMs = performance.now() - restartStarted;
  const after = await storedOffset(root, transcript);
  const status = await again.rpc("journal.status");

  // Read every event once and count.
  const events = [];
  for (let afterSeq = 0; ;) {
    const page = await again.rpc("journal.since", {
      workspace: workspace.id,
      after: afterSeq,
      limit: 1000,
    });
    events.push(...page.events);
    if (page.events.length === 0 || page.last === afterSeq) break;
    afterSeq = page.last;
  }
  const countOf = (pick) => {
    const seen = new Map();
    for (const event of events) {
      const key = pick(event);
      if (key !== null) seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    return seen;
  };
  const hooks = countOf((e) =>
    e.detail?.kind === "command" && String(e.detail.command).startsWith(`printf ${MARK}`)
      ? String(e.detail.command)
      : null,
  );
  const lines = countOf((e) =>
    e.kind === "message" && String(e.detail?.text ?? "").startsWith("Narration number ")
      ? String(e.detail.text)
      : null,
  );
  const tally = (seen, expected) => {
    let lost = 0;
    let duplicated = 0;
    for (const key of expected) {
      const n = seen.get(key) ?? 0;
      if (n === 0) lost += 1;
      if (n > 1) duplicated += n - 1;
    }
    return { lost, duplicated, found: [...seen.values()].reduce((a, b) => a + b, 0) };
  };
  const hookTally = tally(
    hooks,
    Array.from({ length: spoolFiles }, (_, i) => `printf ${MARK}${i}`),
  );
  const lineTally = tally(
    lines,
    Array.from({ length: totalLines }, (_, i) => `Narration number ${i}`),
  );
  const result = {
    mode,
    frozen,
    killedPid: hostPid,
    signal: process.platform === "win32" ? "TerminateProcess" : "SIGKILL",
    spoolFilesWritten: spoolFiles,
    pendingAtKill,
    spoolBad: status.spoolBad,
    standInSessionPids: standIns,
    hookEvents: { expected: spoolFiles, ...hookTally },
    transcript: {
      linesBeforeKill: before,
      linesWrittenWhileHostStopped: during,
      linesWrittenWhileHostDown: down,
      linesExpected: totalLines,
      bytesBeforeKill: bytesBefore,
      storedOffsetBeforeKill: stored?.offset ?? null,
      storedOffsetAfterRestart: after?.offset ?? null,
      fileBytes,
      storedLinesAfterRestart: after?.lines ?? null,
      ...lineTally,
    },
    spoolEmptyAfterMs: Math.round(spoolMs),
    restartToAllReadMs: Math.round(restartMs),
  };
  // Where the host had stopped reading is the byte after the 20th line; the restart read on from there.
  result.transcript.readFromStoredOffset =
    (stored === null || stored.offset === bytesBefore) &&
    (after === null || after.offset === fileBytes);
  result.pass =
    result.hookEvents.lost === 0 &&
    result.hookEvents.duplicated === 0 &&
    result.transcript.lost === 0 &&
    result.transcript.duplicated === 0 &&
    result.transcript.readFromStoredOffset &&
    result.spoolBad === 0 &&
    (mode === "midway" ? pendingAtKill > 0 && pendingAtKill < spoolFiles : pendingAtKill > 0) &&
    (mode !== "frozen" || pendingAtKill === spoolFiles);
  return result;
}

/** The cleanup of a caller without node:test: the same object, finished by the caller. */
function standaloneCleanup() {
  const hosts = [];
  const dirs = [];
  return {
    host: (h) => (hosts.push(h), h),
    dir: (d) => (dirs.push(d), d),
    async finish() {
      for (const h of hosts.reverse()) await h.stop().catch(() => undefined);
      for (const d of dirs) removeTree(d);
    },
  };
}
