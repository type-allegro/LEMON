// N3, event to screen (docs/extension.md sections 5.6 and 25): E1 and E2 of
// extension/test/suite/latency.test.ts in a VS Code window with the release host, and every
// sample the extension logged (LEMON_LATENCY_LOG) under 2000 ms, or under 3500 ms for a file the
// host found after a command. E1: the window open on a running
// synthetic Claude Code session, 50 `lemon-host record` calls 200 ms apart. E2: a driven stand-in
// session writing 50 tool events. Before them ten commands that write a file each, timed by
// vscode-suite.cjs because the extension's log leaves such rows out: a limit without a sample is not
// met, so fewer than ten files found after a command fail N3.
import "./prelude.mjs";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { allEvents, removeTree, scratch, serve } from "../../tests/ext/support/index.mjs";
import { makeWorkspace } from "../../tests/ext/real/workspace.mjs";
import { binary } from "../../tests/host.mjs";
import { standInAgents } from "../../tests/ext/support/standin.mjs";
import { startWindow } from "./kill-vscode.mjs";
import { windowFolders } from "./code.mjs";
import { percentile, summary } from "./env.mjs";

export const N3_TARGET_MS = 2000;
/**
 * The limit of a file found after a command (section 4.8): the host looks for it 1500 ms after the
 * command, by design, and its event carries the command's own time. From then on it has the time of
 * every other event.
 */
export const N3_FOUND_TARGET_MS = 1500 + N3_TARGET_MS;
/** The commands that write a file, and so the samples N3 needs of files found after a command. */
export const N3_FOUND_SAMPLES = 10;

export async function measureLatency({ vscode }) {
  const base = scratch("latency");
  const folders = windowFolders(base, { "lemon.hostPath": binary });
  const workspace = makeWorkspace(join(base, "ws"), {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(base, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  });
  const agents = standInAgents();
  const log = join(base, "latency.jsonl");
  const out = join(base, "latency-tests.json");
  let host;
  try {
    host = await serve(folders.root, undefined, agents.env);
    const ended = await startWindow({
      vscode,
      folders,
      workspace,
      task: "latency",
      env: {
        LEMON_LATENCY_LOG: log,
        LEMON_MEASURE_OUT: out,
        LEMON_MEASURE_FOUND: String(N3_FOUND_SAMPLES),
        LEMON_TEST_ROOT: folders.root,
        LEMON_TEST_WORKSPACE: workspace,
        LEMON_TEST_HOST_BIN: binary,
        LEMON_TEST_STANDIN: agents.dir,
      },
    });
    const tests = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).results : [];
    const samples = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
    // Name what each sampled event was. An edit the host found after a command (`via`) carries
    // the command's own time as its `at`, and the host looks for such files 1.5 s after the
    // command: such samples have a limit of their own, and the window's suite took them.
    const { workspaces } = await host.client.rpc("journal.workspaces");
    const events = new Map();
    for (const w of workspaces ?? []) {
      for (const e of await allEvents(host.client, w.id)) events.set(e.seq, e);
    }
    const found = tests.flatMap((t) => t.samples ?? []);
    const annotated = [...samples, ...found].map((s) => {
      const event = events.get(s.seq);
      return {
        seq: s.seq,
        source: s.source ?? "hook",
        eventAt: s.eventAt,
        renderedAt: s.renderedAt,
        latencyMs: s.latencyMs,
        kind: event?.kind ?? null,
        derivedByCommand: event?.detail?.kind === "edit" && event.detail.via !== undefined,
      };
    });
    const counted = annotated.filter((s) => !s.derivedByCommand);
    const by = (source) => counted.filter((s) => s.source === source);
    const group = (source) => {
      const list = by(source).map((s) => s.latencyMs);
      return { source, count: list.length, stats: summary(list), p95: percentile(list, 95) };
    };
    const e1 = tests.find((t) => t.name.startsWith("E1"));
    const e2 = tests.find((t) => t.name.startsWith("E2"));
    const largest = (list) => list.reduce((m, s) => Math.max(m, s.latencyMs), 0);
    const foundPass =
      annotated.filter((s) => s.derivedByCommand).length >= N3_FOUND_SAMPLES &&
      found.every((s) => s.latencyMs <= N3_FOUND_TARGET_MS);
    return {
      window: ended,
      tests,
      sources: [group("hook"), group("driven")],
      sampleCount: counted.length,
      foundAfterCommand: {
        count: found.length,
        needed: N3_FOUND_SAMPLES,
        limit: N3_FOUND_TARGET_MS,
        unit: "ms",
        value: found.length > 0 ? largest(found) : null,
        pass: foundPass,
      },
      value: largest(counted),
      pass:
        ended.ok &&
        tests.length > 2 &&
        tests.every((t) => t.ok) &&
        e1?.ok === true &&
        e2?.ok === true &&
        by("hook").length >= 50 &&
        by("driven").length >= 50 &&
        counted.every((s) => s.latencyMs <= N3_TARGET_MS) &&
        foundPass,
      samples: annotated,
    };
  } finally {
    await host?.stop().catch(() => undefined);
    removeTree(agents.dir);
    removeTree(base);
  }
}
