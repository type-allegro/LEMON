// N1, hook cost (docs/extension.md section 25): `lemonade-host record` spawned 200 times per
// representative payload, wall time from spawn to exit, p95 under 50 ms.
import "./prelude.mjs";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { hook, makeRepo, record, removeTree } from "../../tests/ext/support/index.mjs";
import { percentile, repo, round, summary } from "./env.mjs";

export const N1_TARGET_MS = 50;
export const N1_RUNS = 200;
/** Runs before the counted ones: the first start of a program reads it from disk. */
const WARMUP = 3;

const FIXTURES = join(repo, "host", "tests", "journal", "fixtures");

/** 4 KiB of command output: lines of a synthetic test run. */
function output4k() {
  const lines = [];
  let n = 0;
  while (lines.join("\n").length < 4096) {
    n += 1;
    lines.push(`ok ${n} - synthetic check ${n} (${(n * 1.37).toFixed(3)}ms)`);
  }
  return lines.join("\n").slice(0, 4096);
}

/** A source file of about 200 KiB. */
function bigSource() {
  const lines = [];
  let size = 0;
  for (let i = 0; size < 200 * 1024; i++) {
    const line = `export function step${i}(value: number): number { return value + ${i}; } // padding`;
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n") + "\n";
}

/**
 * The four payloads of section 25 N1. The Codex and Cursor ones are the committed, sanitized
 * fixtures of host/tests/journal/fixtures with the folders moved into the temporary workspace.
 */
export function payloads(workspace, dir) {
  mkdirSync(join(workspace, "src"), { recursive: true });
  const big = join(workspace, "src", "big.ts");
  writeFileSync(big, bigSource());

  const rollout = join(dir, "codex-rollout.jsonl");
  copyFileSync(join(FIXTURES, "codex-0.177.4-transcript.jsonl"), rollout);
  const codex = {
    ...JSON.parse(
      readFileSync(join(FIXTURES, "codex-0.177.4-posttooluse.jsonl"), "utf8").split("\n")[0],
    ),
    cwd: workspace,
    transcript_path: rollout,
  };

  const cursorTranscript = join(dir, "cursor-transcript.jsonl");
  copyFileSync(join(FIXTURES, "cursor-agent-2026.12.15-transcript.jsonl"), cursorTranscript);
  const cursor = {
    conversation_id: "0a0141a1-ced8-40a6-a747-7af3496a3bac",
    generation_id: "0a0141a1-ced8-40a6-a747-7af3496a3bac",
    model: "composer-2.5",
    tool_name: "Shell",
    tool_input: { command: "npm test", cwd: "", timeout: 30000 },
    tool_use_id: "03350884-cdaf-4f3f-9625-dd8669da8458",
    cwd: "",
    session_id: "0a0141a1-ced8-40a6-a747-7af3496a3bac",
    hook_event_name: "preToolUse",
    cursor_version: "2026.12.15-99da7c2",
    workspace_roots: [workspace],
    user_email: "person@example.invalid",
    transcript_path: cursorTranscript,
  };

  return [
    {
      id: "claude-code-posttooluse-bash-4k",
      name: "Claude Code PostToolUse of Bash with 4 KiB of output",
      source: "claude-code",
      phase: "post",
      payload: hook("measure-n1-claude", "PostToolUse", workspace, {
        tool_name: "Bash",
        tool_input: { command: "npm test" },
        tool_response: { stdout: output4k(), stderr: "", interrupted: false },
        duration_ms: 2100,
      }),
    },
    {
      id: "claude-code-pretooluse-edit-200k",
      name: "Claude Code PreToolUse of Edit with a 200 KiB file",
      source: "claude-code",
      phase: "pre",
      payload: hook("measure-n1-claude", "PreToolUse", workspace, {
        tool_name: "Edit",
        tool_input: { file_path: big, old_string: "step1(", new_string: "stepOne(" },
      }),
    },
    {
      id: "codex-posttooluse-bash-transcript",
      name: "Codex PostToolUse of Bash with the transcript lookup",
      source: "codex",
      phase: "post",
      payload: codex,
    },
    {
      id: "cursor-pretooluse",
      name: "Cursor preToolUse",
      source: "cursor",
      phase: "pre",
      payload: cursor,
    },
  ];
}

/** Spawns `record` for every payload; resolves with the section 25 N1 result. */
export async function measureHooks({ runs = N1_RUNS } = {}) {
  const { dir, repo: workspace } = makeRepo();
  const root = join(dir, "root");
  mkdirSync(join(root, "spool"), { recursive: true, mode: 0o700 });
  try {
    const list = payloads(workspace, dir);
    const results = [];
    for (const spec of list) {
      const body = JSON.stringify(spec.payload);
      for (let i = 0; i < WARMUP; i++) {
        const warm = await record(root, spec.payload, { phase: spec.phase, source: spec.source });
        if (warm.code !== 0) throw new Error(`${spec.id}: record exited ${warm.code}`);
      }
      const samples = [];
      for (let i = 0; i < runs; i++) {
        const run = await record(root, spec.payload, { phase: spec.phase, source: spec.source });
        if (run.code !== 0) throw new Error(`${spec.id}: record exited ${run.code} at run ${i}`);
        samples.push(round(run.ms));
      }
      const stats = summary(samples);
      results.push({
        id: spec.id,
        name: spec.name,
        source: spec.source,
        phase: spec.phase,
        payloadBytes: Buffer.byteLength(body),
        warmupRuns: WARMUP,
        runs,
        p95Ms: percentile(samples, 95),
        stats,
        pass: percentile(samples, 95) < N1_TARGET_MS,
        samplesMs: samples,
      });
    }
    // Every run must have left its spool file: a record that did nothing would be fast.
    const spooled = readdirSync(join(root, "spool")).filter((f) => f.endsWith(".json")).length;
    const expected = list.length * (runs + WARMUP);
    if (spooled !== expected) {
      throw new Error(`The runs left ${spooled} spool files; ${expected} were expected`);
    }
    // The PreToolUse of Edit must have captured the file it names (section 4.1, Files).
    const largest = Math.max(
      ...readdirSync(join(root, "spool")).map((f) => statSync(join(root, "spool", f)).size),
    );
    if (largest < 200 * 1024) {
      throw new Error(`No spool file holds the 200 KiB file (the largest is ${largest} bytes)`);
    }
    return {
      payloads: results,
      value: Math.max(...results.map((r) => r.p95Ms)),
      pass: results.every((r) => r.pass),
      spoolFiles: spooled,
    };
  } finally {
    removeTree(dir);
  }
}
