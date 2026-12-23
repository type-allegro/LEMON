// The VS Code suite of no event lost when VS Code is killed (docs/extension.md section 25: N5).
// A suite of its own (tests/ext/vscode.mjs, "kill"): its harness is a process of its own with its
// own host, windows and folders, and shares nothing with the tests of the real suite.
//
// Three parts share this file:
//  - the test below starts scripts/measure-ext/kill-vscode.mjs, which starts a second VS Code on its
//    own folders, SIGKILLs that window's process tree while 100 saves and 100 hook events are being
//    recorded, starts the window again and compares the journal with what was acknowledged;
//  - killWorker() is what the second window runs before it is killed: 100 saves, each acknowledged
//    in a file when the extension's journal.record call for it has returned;
//  - killVerify() is what the restarted window runs: it reads the journal through the extension.
// scripts/measure-ext/vscode-suite.cjs starts the last two (LEMON_MEASURE_TASK).
import { spawn } from "node:child_process";
import * as assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import type { JournalEvent } from "../../src/shared/journal";
import { lemonApi, waitFor } from "./window.test";

export const suite = "kill";

export const SAVES = 100;
export const HOOK_EVENTS = 100;

/** The folder the harness and the window share (LEMON_KILL_DIR). */
function shared(): string {
  const dir = process.env.LEMON_KILL_DIR;
  assert.ok(dir, "LEMON_KILL_DIR names the folder the harness and the window share");
  return dir;
}

/** How many hook events the harness has sent: it appends a line to hooks.jsonl for each. */
function hooksSent(dir: string): number {
  const file = join(dir, "hooks.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
}

const saveName = (i: number) => `src/kill/save-${String(i).padStart(3, "0")}.ts`;

/**
 * 100 saves of 100 files through VS Code. Each save is acknowledged in `acks.jsonl` once the
 * extension's `journal.record` call for it has returned with the event stored, and announced in
 * `attempts.jsonl` just before it is made. `ready.json` tells the harness to start its hook events.
 */
export async function killWorker(): Promise<void> {
  const dir = shared();
  const lemon = await lemonApi();
  const state = await waitFor(
    "the host connection and the workspace",
    () =>
      lemon.service.status === "connected"
        ? lemon.service.stateList().find((s) => s.id)
        : undefined,
    30_000,
  );
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "a workspace folder is open");
  const service = lemon.service as { record: (params: never) => Promise<number> };
  const original = service.record.bind(lemon.service);
  service.record = async (params: never) => {
    const stored = await original(params);
    const sent = params as { source?: string; payload?: { path?: string } };
    // appendFileSync reaches the operating system before it returns: a SIGKILL cannot take it back.
    appendFileSync(
      join(dir, "acks.jsonl"),
      JSON.stringify({
        source: sent.source ?? null,
        path: sent.payload?.path ?? null,
        stored,
        at: Date.now(),
      }) + "\n",
    );
    return stored;
  };
  writeFileSync(join(dir, "ready.json"), JSON.stringify({ workspace: state.id, at: Date.now() }));
  for (let i = 0; i < SAVES; i++) {
    // Save i starts once hook event i - 1 is sent, as hook event i waits for save i: the two
    // streams keep pace, so both are half way when the harness kills the window. (A hook event is
    // a process start, which on Windows takes longer than a save.)
    await waitFor(
      `hook event ${i - 1} sent`,
      () => (hooksSent(dir) >= i ? true : undefined),
      60_000,
    );
    const rel = saveName(i);
    const uri = vscode.Uri.joinPath(folder.uri, rel);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(`export const save${i} = 0;\n`));
    const doc = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, new vscode.Position(1, 0), `export const edited${i} = ${i};\n`);
    assert.ok(await vscode.workspace.applyEdit(edit), `the edit of ${rel} applies`);
    appendFileSync(
      join(dir, "attempts.jsonl"),
      JSON.stringify({ path: rel, at: Date.now() }) + "\n",
    );
    assert.ok(await doc.save(), `${rel} saves`);
    await delay(20);
  }
  writeFileSync(join(dir, "saves-done.json"), JSON.stringify({ at: Date.now() }));
  // Wait to be killed. A window nobody kills ends the run, and the harness reports that.
  await delay(120_000);
}

/** What the journal holds, read through the restarted window's own connection. */
export async function killVerify(): Promise<void> {
  const dir = shared();
  const lemon = await lemonApi();
  const state = await waitFor(
    "the host connection and the workspace",
    () =>
      lemon.service.status === "connected"
        ? lemon.service.stateList().find((s) => s.id)
        : undefined,
    30_000,
  );
  const journal = lemon.service.journal;
  assert.ok(journal, "the journal is connected");
  const events: JournalEvent[] = [];
  let after = 0;
  for (;;) {
    const page = await journal.call("journal.since", {
      workspace: state.id ?? "",
      after,
      limit: 1000,
    });
    events.push(...page.events);
    if (page.events.length === 0 || page.last === after) break;
    after = page.last;
  }
  // The watch loop resumes from the stored position and paints what it missed.
  await delay(1500);
  const slim = events.map((e) => ({
    seq: e.seq,
    kind: e.kind,
    actor: e.actor,
    files: e.files,
    command: e.detail.kind === "command" ? e.detail.command : null,
    path: e.detail.kind === "edit" ? e.detail.path : null,
  }));
  writeFileSync(
    join(dir, "verify.json"),
    JSON.stringify({ events: slim, windowEvents: state.events.length, windowAfter: state.after }),
  );
}

interface Outcome {
  pass: boolean;
  saves: { acknowledged: number; lost: number; duplicated: number };
  /** `lostEvents`: one sentence per lost hook event, naming the last link it reached. */
  hookEvents: { expected: number; lost: number; duplicated: number; lostEvents?: string[] };
  killedWhile: Record<string, unknown>;
  /** The folder with what became of each hook event (scripts/measure-ext/kill-vscode.mjs). */
  evidence?: string | null;
}

export const tests: [string, () => Promise<void>][] = [
  [
    "N5 kills VS Code during 100 saves and 100 hook events and loses none",
    async () => {
      const host = process.env.LEMON_TEST_HOST_BIN;
      assert.ok(host, "LEMON_TEST_HOST_BIN names the host program");
      const script = resolve(
        __dirname,
        "..",
        "..",
        "..",
        "..",
        "scripts",
        "measure-ext",
        "kill-vscode.mjs",
      );
      // Next to the journal root, in the folder the suite made for itself.
      const out = resolve(process.env.LEMON_TEST_ROOT ?? process.cwd(), "..", "kill-result");
      mkdirSync(out, { recursive: true });
      const result = join(out, "n5.json");
      const lines: string[] = [];
      const code = await new Promise<number | null>((done, fail) => {
        const child = spawn(process.env.LEMON_TEST_NODE ?? "node", [script, "--json", result], {
          // The second window is this window's program, on its own folders.
          env: {
            ...process.env,
            LEMON_TEST_HOST_BIN: host,
            LEMON_VSCODE: process.execPath,
            LEMON_EXTERNAL_PROVIDERS: "off",
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          fail(new Error(`The kill check took more than 150 s. ${lines.slice(-20).join("\n")}`));
        }, 150_000);
        const keep = (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean));
        child.stdout.on("data", keep);
        child.stderr.on("data", keep);
        child.once("error", fail);
        child.once("close", (status) => {
          clearTimeout(timer);
          done(status);
        });
      });
      assert.ok(
        existsSync(result),
        `the kill check wrote no result (exit ${code}): ${lines.slice(-30).join("\n")}`,
      );
      const outcome = JSON.parse(readFileSync(result, "utf8")) as Outcome;
      console.log(`       ${JSON.stringify(outcome.killedWhile)}`);
      // A failing run says where each lost hook event stopped and where the whole trace is kept.
      const lost = [
        ...(outcome.hookEvents.lostEvents ?? []).map((line) => `lost: ${line}`),
        ...(outcome.evidence ? [`evidence: ${outcome.evidence}`] : []),
      ];
      for (const line of lost) console.log(`       ${line}`);
      assert.equal(code, 0, [...lost, ...lines.slice(-30)].join("\n"));
      assert.equal(outcome.hookEvents.lost, 0, ["no hook event is lost", ...lost].join("\n"));
      assert.equal(outcome.hookEvents.duplicated, 0, "no hook event is recorded twice");
      assert.equal(outcome.saves.lost, 0, "no acknowledged save is lost");
      assert.ok(outcome.saves.acknowledged > 0, "some saves were acknowledged before the kill");
      assert.ok(outcome.pass);
    },
  ],
];
