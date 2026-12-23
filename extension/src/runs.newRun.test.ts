// `lemon.newRun` (docs/extension.md section 14.7): with no argument it opens the New Run form in
// the session window instead of asking in quick picks; given a whole Run, as the tests and other
// callers give it, it creates the Run at once.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "./extension";
import { registerRuns } from "./runs";

const ui = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  executed: [] as unknown[][],
  asked: [] as string[],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const ask = (kind: string) => async () => {
    ui.asked.push(kind);
    return undefined;
  };
  return {
    ...actual,
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return { dispose() {} };
      },
      executeCommand: async (...args: unknown[]) => {
        ui.executed.push(args);
        return undefined;
      },
    },
    window: {
      ...actual.window,
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      showInputBox: ask("input box"),
      showQuickPick: ask("quick pick"),
      showErrorMessage: ask("error"),
      showWarningMessage: ask("warning"),
      showInformationMessage: ask("information"),
    },
    workspace: {
      getConfiguration: () => ({ get: () => undefined }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
  };
});

const calls: [string, Record<string, unknown>][] = [];

function fakeLemon(): Lemon {
  return {
    context: { extensionUri: vscode.Uri.file("/ext") },
    log: { line: () => undefined },
    l10n: { t: (key: string) => key, onDidChange: () => ({ dispose() {} }) },
    service: {
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push([method, params]);
          return { id: "cr-0000000000000001" };
        },
      },
      stateList: () => [],
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
    },
  } as unknown as Lemon;
}

function newRun(): (...args: unknown[]) => unknown {
  ui.handlers.clear();
  registerRuns(fakeLemon());
  const handler = ui.handlers.get("lemon.newRun");
  expect(handler).toBeDefined();
  return handler!;
}

beforeEach(() => {
  ui.executed = [];
  ui.asked = [];
  calls.length = 0;
});

describe("lemon.newRun", () => {
  it("with no argument opens the New Run form in the session window and asks nothing in quick picks", async () => {
    await newRun()();
    expect(ui.executed).toEqual([["lemon.openSessionWindow", { focus: "newRun" }]]);
    expect(ui.asked).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("with an argument that is no Run (a menu's context) opens the form too", async () => {
    await newRun()({ view: "lemon.sessions" });
    expect(ui.executed).toEqual([["lemon.openSessionWindow", { focus: "newRun" }]]);
    expect(calls).toEqual([]);
  });

  it("given a whole Run creates it at once, as the tests and other callers give it", async () => {
    await newRun()({
      workspace: "w1",
      task: "Accept dd.mm.yyyy dates",
      agents: [{ tool: "codex" }, { tool: "claude-code" }],
      verify: "npm test",
    });
    expect(calls).toEqual([
      [
        "coderun.start",
        {
          workspace: "w1",
          task: "Accept dd.mm.yyyy dates",
          agents: [{ tool: "codex" }, { tool: "claude-code" }],
          verify: "npm test",
          command: expect.any(String),
        },
      ],
    ]);
    expect(ui.executed.some(([id]) => id === "lemon.openSessionWindow")).toBe(false);
    expect(ui.asked.filter((kind) => kind === "input box" || kind === "quick pick")).toEqual([]);
  });
});
