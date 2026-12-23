// Runs (docs/extension.md section 14.7): the contributed commands, the validation of the run
// messages of the webviews, the Run tab's timeline, and the one approve command of a Run.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CodeRunEvent } from "./shared/coderun";
import {
  MAX_RUN_AGENTS,
  RUN_COMMANDS,
  approveKey,
  approveParams,
  keptApproval,
  parseRunMessage,
  runOf,
  timelineOf,
} from "./runs";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

/** A workspace state that keeps what it is given. */
function memento() {
  const values = new Map<string, unknown>();
  return {
    values,
    keys: () => [...values.keys()],
    get<T>(key: string, fallback?: T): T | undefined {
      return (values.has(key) ? values.get(key) : fallback) as T | undefined;
    },
    async update(key: string, value: unknown) {
      values.set(key, value);
    },
  };
}

describe("runs", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of RUN_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[가-힣]/);
    }
    expect(manifest.activationEvents).toContain("onWebviewPanel:lemon.run");
    expect(manifest.contributes.configuration.properties["lemon.run.verifyCommand"].type).toBe(
      "string",
    );
  });

  it("accepts a New Run of 1 to 6 agents and drops a malformed one", () => {
    const run = {
      type: "newRun",
      host: "local",
      workspace: "ws-1",
      task: "Fix the dates",
      agents: [{ tool: "claude-code" }, { tool: "codex", model: "synthetic", extra: " " }],
      verify: " npm test ",
    };
    expect(parseRunMessage(run)).toEqual({
      ...run,
      // A blank extra instruction is left out.
      agents: [{ tool: "claude-code" }, { tool: "codex", model: "synthetic" }],
      verify: "npm test",
    });
    const tooMany = Array.from({ length: MAX_RUN_AGENTS + 1 }, () => ({ tool: "codex" }));
    expect(parseRunMessage({ ...run, agents: tooMany })).toBeNull();
    expect(parseRunMessage({ ...run, agents: [] })).toBeNull();
    expect(parseRunMessage({ ...run, agents: [{ tool: "cursor" }] })).toBeNull();
    expect(parseRunMessage({ ...run, task: " " })).toBeNull();
    expect(parseRunMessage({ ...run, host: 7 })).toBeNull();
  });

  it("checks each Run action's agent, tool and text", () => {
    const base = { type: "runAction", host: "local", run: "cr-1" };
    expect(parseRunMessage({ ...base, action: "pause" })).toEqual({ ...base, action: "pause" });
    expect(parseRunMessage({ ...base, action: "retry", agent: "b" })).toEqual({
      ...base,
      action: "retry",
      agent: "b",
    });
    expect(parseRunMessage({ ...base, action: "retry" })).toBeNull();
    expect(parseRunMessage({ ...base, action: "retry", agent: "../a" })).toBeNull();
    expect(parseRunMessage({ ...base, action: "assign", agent: "a" })).toBeNull();
    expect(parseRunMessage({ ...base, action: "assign", agent: "a", tool: "codex" })).toEqual({
      ...base,
      action: "assign",
      agent: "a",
      tool: "codex",
    });
    expect(parseRunMessage({ ...base, action: "setVerify" })).toBeNull();
    expect(parseRunMessage({ ...base, action: "setVerify", verify: "" })).toEqual({
      ...base,
      action: "setVerify",
      verify: "",
    });
    expect(parseRunMessage({ ...base, action: "reject", reason: "x".repeat(501) })).toBeNull();
    expect(parseRunMessage({ ...base, action: "delete" })).toBeNull();
  });

  it("checks conflict choices, previews and approvals", () => {
    const resolve = { type: "runResolve", host: "local", run: "cr-1", path: "src/a.ts" };
    expect(parseRunMessage({ ...resolve, choice: { agent: "a" } })).toEqual({
      ...resolve,
      choice: { agent: "a" },
    });
    expect(parseRunMessage({ ...resolve, choice: "editor" })).toEqual({
      ...resolve,
      choice: "editor",
    });
    // `agent-merge` needs the agent that merges.
    expect(parseRunMessage({ ...resolve, choice: "agent-merge" })).toBeNull();
    expect(parseRunMessage({ ...resolve, choice: "agent-merge", agent: "b" })).toEqual({
      ...resolve,
      choice: "agent-merge",
      agent: "b",
    });
    expect(parseRunMessage({ ...resolve, choice: "theirs" })).toBeNull();

    const preview = { type: "runPreview", host: "local", run: "cr-1" };
    expect(parseRunMessage(preview)).toEqual(preview);
    expect(parseRunMessage({ ...preview, files: ["a.ts"] })).toEqual({
      ...preview,
      files: ["a.ts"],
    });
    expect(parseRunMessage({ ...preview, files: [] })).toBeNull();
    expect(parseRunMessage({ ...preview, files: [""] })).toBeNull();
    expect(
      parseRunMessage({ type: "runApprove", host: "local", run: "cr-1", digest: "d1" }),
    ).toEqual({ type: "runApprove", host: "local", run: "cr-1", digest: "d1" });
    expect(parseRunMessage({ type: "runApprove", host: "local", run: "cr-1" })).toBeNull();
  });

  it("builds the timeline from each event's sentence and an approval's recheck", () => {
    const said = (code: string, text: string) => ({ code, args: {}, text });
    const events: CodeRunEvent[] = [
      { seq: 1, at: 10, kind: "run.created", body: {} },
      {
        seq: 2,
        at: 20,
        kind: "merge.recorded",
        body: { text: said("run.event.merged", "Merged.") },
      },
      {
        seq: 3,
        at: 30,
        kind: "run.approving",
        body: {
          text: said("run.event.approved", "Approved by you."),
          recheck: said("run.event.recheckSame", "Recheck: main is still at 9c41e2a."),
        },
      },
      { seq: 4, at: 40, kind: "run.state", body: { text: "not a sentence" } },
    ];
    expect(timelineOf(events)).toEqual([
      { at: 20, text: said("run.event.merged", "Merged.") },
      { at: 30, text: said("run.event.approved", "Approved by you.") },
      { at: 30, text: said("run.event.recheckSame", "Recheck: main is still at 9c41e2a.") },
    ]);
  });

  it("finds the Run of a command argument", () => {
    expect(runOf("cr-1")).toEqual({ run: "cr-1" });
    expect(runOf({ run: "cr-2", host: "desktop" })).toEqual({ run: "cr-2", host: "desktop" });
    expect(runOf({ session: { id: 4, run: "cr-3" } })).toEqual({ run: "cr-3" });
    expect(runOf({ session: { id: 4, run: null } })).toBeNull();
    expect(runOf(undefined)).toBeNull();
  });

  it("keeps one approve command per Run and resends its params once the Run is approved", async () => {
    const state = memento();
    const first = await keptApproval(state as never, "cr-1");
    expect(first.command).toMatch(/^ext-/);
    // A reload reads the same command.
    expect(await keptApproval(state as never, "cr-1")).toEqual(first);
    expect(state.keys()).toEqual([approveKey("cr-1")]);
    // Another Run has its own.
    expect((await keptApproval(state as never, "cr-2")).command).not.toBe(first.command);

    // Before the approval: this press's digest and files.
    const press = approveParams(first, false, { digest: "d1", files: ["a.ts"] });
    expect(press).toEqual({ command: first.command, digest: "d1", files: ["a.ts"] });
    await state.update(approveKey("cr-1"), press);
    // After it: the params that applied the Run, whatever this press says.
    const kept = await keptApproval(state as never, "cr-1");
    expect(approveParams(kept, true, { digest: "other" })).toEqual(press);
    // A press that failed before it applied may send new params under the same command.
    expect(approveParams(kept, false, { digest: "d2" })).toEqual({
      command: first.command,
      digest: "d2",
    });
  });
});
