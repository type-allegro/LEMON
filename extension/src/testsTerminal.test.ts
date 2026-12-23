// The terminal of the related tests (docs/extension.md sections 4.11 and 12.9): TC10 and TC11.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal, TerminalShellExecution } from "vscode";
import { INTEGRATION_GRACE_MS } from "./terminal";
import { runInTerminal, sentCommand } from "./testsTerminal";

interface FakeTerminal {
  name: string;
  cwd: string | undefined;
  shown: number;
  /** What came in as keys, and what the shell integration was asked to run. */
  typed: string[];
  asked: string[];
  shellIntegration?: { executeCommand(command: string): object };
}

const shell = vi.hoisted(() => ({
  terminals: [] as unknown[],
  heard: {} as Record<string, ((event: unknown) => void)[]>,
}));

vi.mock("vscode", () => {
  const on = (name: string) => (listener: (event: unknown) => void) => {
    (shell.heard[name] ??= []).push(listener);
    return {
      dispose: () => {
        shell.heard[name] = (shell.heard[name] ?? []).filter((l) => l !== listener);
      },
    };
  };
  return {
    window: {
      createTerminal: ({ name, cwd }: { name: string; cwd?: string }) => {
        const terminal: FakeTerminal & { show(): void; sendText(text: string): void } = {
          name,
          cwd,
          shown: 0,
          typed: [],
          asked: [],
          show: () => (terminal.shown += 1),
          sendText: (text) => terminal.typed.push(text),
        };
        shell.terminals.push(terminal);
        return terminal;
      },
      onDidChangeTerminalShellIntegration: on("integration"),
      onDidStartTerminalShellExecution: on("start"),
      onDidEndTerminalShellExecution: on("end"),
      onDidCloseTerminal: on("close"),
    },
  };
});

const fire = (name: string, event: unknown) => {
  for (const listener of [...(shell.heard[name] ?? [])]) listener(event);
};
const terminal = (at: number) => shell.terminals[at] as FakeTerminal;

/** VS Code's integration comes into the terminal; each command it is asked for is an execution. */
function integrate(of: FakeTerminal): object[] {
  const executions: object[] = [];
  of.shellIntegration = {
    executeCommand: (command) => {
      of.asked.push(command);
      const execution = { command };
      executions.push(execution);
      return execution;
    },
  };
  fire("integration", { terminal: of });
  return executions;
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  for (const open of shell.terminals.splice(0)) fire("close", open);
  // A closed terminal leaves nothing behind.
  expect(Object.values(shell.heard).flat()).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe("the terminal of the related tests (TC10)", () => {
  it("gives a command to the shell integration once the shell has it, and types nothing", () => {
    runInTerminal("LEMON tests", "/shop", ["npm test -- test/a.test.js"]);
    expect(terminal(0)).toMatchObject({ name: "LEMON tests", cwd: "/shop", shown: 1 });
    vi.advanceTimersByTime(INTEGRATION_GRACE_MS - 1);
    expect(terminal(0).asked).toEqual([]);
    integrate(terminal(0));
    vi.advanceTimersByTime(INTEGRATION_GRACE_MS);
    expect(terminal(0).asked).toEqual(["npm test -- test/a.test.js"]);
    expect(terminal(0).typed).toEqual([]);
  });

  it("runs the next command after the end of the one before", () => {
    runInTerminal("LEMON tests", "/shop", ["npm test -- a", "python -m pytest b"]);
    const executions = integrate(terminal(0));
    // VS Code tells the start with the execution it was asked for.
    fire("start", { terminal: terminal(0), execution: executions[0] });
    runInTerminal("LEMON tests", "/shop", ["go test ./c"]);
    expect(terminal(0).asked).toEqual(["npm test -- a"]);
    fire("end", { terminal: terminal(0), execution: executions[0], exitCode: 1 });
    expect(terminal(0).asked).toEqual(["npm test -- a", "python -m pytest b"]);
    fire("end", { terminal: terminal(0), execution: executions[1], exitCode: 0 });
    expect(terminal(0).asked).toEqual(["npm test -- a", "python -m pytest b", "go test ./c"]);
    expect(shell.terminals).toHaveLength(1);
  });

  it("goes on when VS Code tells the command as an execution of its own", () => {
    runInTerminal("LEMON tests", "/shop", ["npm test -- a", "npm test -- b"]);
    integrate(terminal(0));
    const told = { command: "npm test -- a" };
    fire("start", { terminal: terminal(0), execution: told });
    fire("end", { terminal: terminal(0), execution: told, exitCode: 0 });
    expect(terminal(0).asked).toEqual(["npm test -- a", "npm test -- b"]);
  });

  it("does not interrupt what the person runs there", () => {
    runInTerminal("LEMON tests", "/shop", ["npm test -- a"]);
    const [first] = integrate(terminal(0));
    fire("end", { terminal: terminal(0), execution: first, exitCode: 0 });
    const server = { command: "npm run dev" };
    fire("start", { terminal: terminal(0), execution: server });
    runInTerminal("LEMON tests", "/shop", ["npm test -- b"]);
    // What ends in another terminal says nothing of this one.
    fire("end", { terminal: { name: "zsh" }, execution: server, exitCode: 0 });
    expect(terminal(0).asked).toEqual(["npm test -- a"]);
    fire("end", { terminal: terminal(0), execution: server, exitCode: 130 });
    expect(terminal(0).asked).toEqual(["npm test -- a", "npm test -- b"]);
  });

  it("types the commands into a shell without the integration", () => {
    runInTerminal("LEMON tests", "/shop", ["npm test -- a", "npm test -- b"]);
    vi.advanceTimersByTime(INTEGRATION_GRACE_MS);
    expect(terminal(0).typed).toEqual(["npm test -- a", "npm test -- b"]);
    // It does not wait for the shell again.
    runInTerminal("LEMON tests", "/shop", ["npm test -- c"]);
    expect(terminal(0).typed).toEqual(["npm test -- a", "npm test -- b", "npm test -- c"]);
  });

  it("has a terminal for each folder, and a new one after the person closed it", () => {
    runInTerminal("LEMON tests", "/shop", ["npm test"]);
    runInTerminal("LEMON tests", "/api", ["go test ./..."]);
    expect(shell.terminals.map((t) => (t as FakeTerminal).cwd)).toEqual(["/shop", "/api"]);
    fire("close", terminal(0));
    runInTerminal("LEMON tests", "/shop", ["npm test"]);
    expect(shell.terminals).toHaveLength(3);
    // The commands that waited in the closed one are gone with it.
    integrate(terminal(2));
    expect(terminal(2).asked).toEqual(["npm test"]);
  });
});

describe("the command that an execution there runs (TC11)", () => {
  const asked = "npm test -- test/a.test.js";
  const told = (value: string) => ({ commandLine: { value } }) as TerminalShellExecution;
  const sent = (execution: TerminalShellExecution, at = 0) =>
    sentCommand(shell.terminals[at] as Terminal, execution);

  it("is the one LEMON gave the integration, though that one tells a part of it", () => {
    runInTerminal("LEMON tests", "/shop", [asked, "npm test -- b"]);
    integrate(terminal(0));
    const lost = told(" -- test/a.test.js");
    // Who records it can hear of the start before this terminal does, and ask again.
    expect(sent(lost)).toBe(asked);
    fire("start", { terminal: terminal(0), execution: lost });
    expect(sent(lost)).toBe(asked);
    fire("end", { terminal: terminal(0), execution: lost, exitCode: 0 });
    expect(terminal(0).asked).toEqual([asked, "npm test -- b"]);
    expect(sent(told("shop $ npm test -- b"))).toBe("npm test -- b");
  });

  it("is told by the integration for what the person runs there", () => {
    runInTerminal("LEMON tests", "/shop", [asked]);
    expect(sent(told(asked))).toBeUndefined();
    const [first] = integrate(terminal(0));
    // PowerShell starts an empty command for the `Ctrl+C` before it.
    expect(sent(told(""))).toBeUndefined();
    expect(sent(told(asked))).toBe(asked);
    expect(sent(told("npm test"))).toBeUndefined();
    fire("end", { terminal: terminal(0), execution: first, exitCode: 0 });
    // Only the first that starts is LEMON's.
    runInTerminal("LEMON tests", "/shop", [asked]);
    expect(sent(told("git status"))).toBeUndefined();
    expect(sent(told("npm test"))).toBeUndefined();
    // A terminal of the person.
    shell.terminals.push({ name: "zsh" });
    expect(sent(told(asked), 1)).toBeUndefined();
  });
});
