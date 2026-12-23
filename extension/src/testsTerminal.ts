// The terminals named `LEMON tests`, in which LEMON runs related tests (docs/extension.md section
// 12.9). Text that is typed while a shell still starts reaches VS Code's shell integration without
// its beginning, and the recorder stores a command as the integration tells it (section 4.11): the
// result of half a command belongs to no check. So the command itself goes to the integration, once
// the shell has it. The integration can lose the beginning of that one too, when it reads the line
// back from the screen: the recorder takes the command from here (`sentCommand`).
import * as vscode from "vscode";
import { INTEGRATION_GRACE_MS } from "./terminal";

/** One terminal: its commands run one after the other, each after what runs there already. */
class TestsTerminal {
  private readonly waiting: string[] = [];
  /** What runs in the terminal now; the person can have typed it. */
  private running: vscode.TerminalShellExecution | undefined;
  /** The integration did not come in time: the shell has none. */
  private without = false;
  /** The command given to the integration that has not started yet. */
  private sent: string | undefined;
  private readonly commands = new WeakMap<vscode.TerminalShellExecution, string>();

  constructor(
    readonly terminal: vscode.Terminal,
    closed: () => void,
  ) {
    const late = setTimeout(() => {
      this.without = true;
      this.next();
    }, INTEGRATION_GRACE_MS);
    const listeners = [
      vscode.window.onDidChangeTerminalShellIntegration((event) => {
        if (event.terminal === terminal) this.next();
      }),
      vscode.window.onDidStartTerminalShellExecution((event) => {
        if (event.terminal === terminal) this.running = event.execution;
      }),
      vscode.window.onDidEndTerminalShellExecution((event) => {
        // VS Code ends the command before when the next one starts: that end is of no news.
        if (event.terminal !== terminal || event.execution !== this.running) return;
        this.running = undefined;
        this.next();
      }),
      vscode.window.onDidCloseTerminal((other) => {
        if (other !== terminal) return;
        clearTimeout(late);
        for (const listener of listeners) listener.dispose();
        closed();
      }),
    ];
  }

  run(commands: readonly string[]): void {
    this.terminal.show(true);
    this.waiting.push(...commands);
    this.next();
  }

  /**
   * The command of LEMON that `execution` runs, asked as it starts. It is the first to start after
   * the command was given to the integration, and its line is that command or a part of it.
   */
  commandOf(execution: vscode.TerminalShellExecution): string | undefined {
    const { sent } = this;
    const told = execution.commandLine.value.trim();
    // A line that is interrupted at the prompt of PowerShell starts as an empty command.
    if (sent === undefined || told === "") return this.commands.get(execution);
    this.sent = undefined;
    if (!sent.includes(told) && !told.includes(sent)) return undefined;
    this.commands.set(execution, sent);
    return sent;
  }

  private next(): void {
    const { shellIntegration } = this.terminal;
    if (shellIntegration) {
      // `executeCommand` interrupts what runs, and that can be the person's.
      if (this.running || this.waiting.length === 0) return;
      this.sent = this.waiting.shift() ?? "";
      this.running = shellIntegration.executeCommand(this.sent);
    } else if (this.without) {
      for (const command of this.waiting.splice(0)) this.terminal.sendText(command, true);
    }
  }
}

const terminals = new Map<string, TestsTerminal>();

/**
 * The command that LEMON gave `terminal` and that `execution`, which starts now, runs; undefined for
 * one of the person.
 */
export function sentCommand(
  terminal: vscode.Terminal,
  execution: vscode.TerminalShellExecution,
): string | undefined {
  const own = [...terminals.values()].find((each) => each.terminal === terminal);
  return own?.commandOf(execution);
}

/** Runs `commands` in the terminal `name` of the folder `cwd`, and shows it. */
export function runInTerminal(
  name: string,
  cwd: string | undefined,
  commands: readonly string[],
): void {
  const key = cwd ?? "";
  let own = terminals.get(key);
  if (!own) {
    const terminal = vscode.window.createTerminal({ name, ...(cwd ? { cwd } : {}) });
    own = new TestsTerminal(terminal, () => terminals.delete(key));
    terminals.set(key, own);
  }
  own.run(commands);
}
