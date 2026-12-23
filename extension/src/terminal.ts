// Terminal commands of the person (docs/extension.md section 4.11), recorded through VS Code's
// shell integration API (`onDidStartTerminalShellExecution` and `onDidEndTerminalShellExecution`).
//
// Core tracking (`TerminalRecorder` and `ShellIntegrationTracker`) is pure and testable without a
// running VS Code window. `registerTerminal` wires it to VS Code and the LEMON host.
import * as vscode from "vscode";
import type { Lemon } from "./extension";
import type { Localizer } from "./format";
import { type Platform, relativeInside, topOf } from "./paths";
import type { TerminalRecord, TerminalStart } from "./shared/journal";
import { sentCommand } from "./testsTerminal";

/** Maximum number of trailing output characters kept for a terminal command (section 4.11). */
export const MAX_OUTPUT_CHARS = 4000;
/** VS Code setting linked from the status bar tooltip when shell integration is absent. */
export const SHELL_INTEGRATION_SETTING = "terminal.integrated.shellIntegration.enabled";
/** How long to wait for shell integration to activate on a new terminal before showing the tooltip. */
export const INTEGRATION_GRACE_MS = 3000;
/** Maximum wait after execution end for `execution.read()` to finish yielding trailing chunks. */
export const READ_SETTLE_MS = 250;

export type ConfidenceLevel = TerminalRecord["confidence"];

/** Maps VS Code's `TerminalShellExecutionCommandLineConfidence` (Low=0, Medium=1, High=2) to wire form. */
export function confidenceOf(raw: number | ConfidenceLevel | undefined): ConfidenceLevel {
  if (raw === 0 || raw === "low") return "low";
  if (raw === 1 || raw === "medium") return "medium";
  if (raw === 2 || raw === "high") return "high";
  return "low";
}

/** True when VS Code reported low confidence for the command line (section 4.11). */
export function isUncertain(confidence: ConfidenceLevel): boolean {
  return confidence === "low";
}

/** Localized suffix shown in the UI when a terminal command has `detail.uncertain: true`. */
export function terminalUncertainLabel(l10n: Pick<Localizer, "t">): string {
  return l10n.t("terminal.uncertain");
}

/** The most specific workspace folder containing `cwd`, or null when `cwd` is outside all folders. */
export function containingFolder(
  cwd: string | undefined,
  folders: readonly string[],
  platform: Platform = process.platform,
): string | null {
  if (!cwd) return null;
  let best: string | null = null;
  for (const folder of folders) {
    const rel = relativeInside(folder, cwd, platform);
    if (rel !== null && (best === null || folder.length > best.length)) {
      best = folder;
    }
  }
  return best;
}

export interface UriLike {
  readonly scheme: string;
  readonly fsPath: string;
}

export interface ExecutionCommandLine {
  readonly value: string;
  readonly confidence: number | ConfidenceLevel;
}

export interface ExecutionLike {
  readonly commandLine: ExecutionCommandLine;
  readonly cwd: UriLike | undefined;
  read(): AsyncIterable<string>;
}

export interface ShellIntegrationLike {
  readonly cwd?: UriLike | undefined;
}

export interface TerminalLike {
  readonly name: string;
  readonly shellIntegration?: ShellIntegrationLike | undefined;
  /** `shell` is the shell VS Code detected (`pwsh`, `zsh`), absent from an older VS Code. */
  readonly state?: object | undefined;
  /** `shellPath` of a terminal whose creator chose its shell. */
  readonly creationOptions?: object | undefined;
}

/** What VS Code names as the shell while such a program runs in it: the shell under it stays. */
const INTERPRETERS = new Set(["python", "node", "julia"]);

/** The base name of a program without `.exe`, in lower case, for paths of every platform. */
const programName = (path: string) =>
  path
    .replace(/^.*[\\/]/, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();

/**
 * The shell of a terminal: what VS Code detected, else the program its creator chose, else its
 * name, which VS Code takes from the shell; undefined while a program in the shell hides it.
 */
export function shellOf(terminal: TerminalLike): string | undefined {
  const { shell: detected } = (terminal.state ?? {}) as { shell?: unknown };
  if (typeof detected === "string" && detected !== "")
    return INTERPRETERS.has(detected) ? undefined : programName(detected);
  const { shellPath } = (terminal.creationOptions ?? {}) as { shellPath?: unknown };
  return programName(typeof shellPath === "string" && shellPath ? shellPath : terminal.name);
}

/** PowerShell on Windows, Linux and macOS: `pwsh`, and `powershell` of Windows. */
export function isPowerShell(shell: string | undefined): boolean {
  return shell === "pwsh" || shell === "powershell";
}

/**
 * How a command ended, as its record says it. VS Code's integration of PowerShell sends whether
 * the command succeeded (`$?`) in place of its code, so its 1 stands for every code but 0
 * (`exit 3` too): such a command failed, with no code to tell.
 */
export function endOf(
  exitCode: number | undefined,
  shell: string | undefined,
): Pick<TerminalRecord, "exitCode" | "failed"> {
  if (exitCode === 1 && isPowerShell(shell)) return { exitCode: null, failed: true };
  return { exitCode: exitCode ?? null };
}

export interface StartEventLike {
  readonly terminal: TerminalLike;
  readonly shellIntegration?: ShellIntegrationLike | undefined;
  readonly execution: ExecutionLike;
}

export interface EndEventLike {
  readonly terminal: TerminalLike;
  readonly shellIntegration?: ShellIntegrationLike | undefined;
  readonly execution: ExecutionLike;
  readonly exitCode: number | undefined;
}

export interface TerminalRecordRequest {
  source: "terminal";
  payload: TerminalRecord;
}

export interface TerminalRecorderOptions {
  folders: () => readonly string[];
  /** Tells that a command started, before the record of its end. */
  start?: (payload: TerminalStart) => Promise<void>;
  record: (params: TerminalRecordRequest) => Promise<number>;
  /** The command of LEMON that an execution runs, asked as it starts; undefined for the person's. */
  sent?: (terminal: TerminalLike, execution: ExecutionLike) => string | undefined;
  recording?: () => boolean;
  now?: () => number;
  platform?: Platform;
  readSettleMs?: number;
  log?: (line: string) => void;
}

interface ActiveExecution {
  startedAt: number;
  sent: string | undefined;
  command: string;
  confidence: ConfidenceLevel;
  cwd: string | undefined;
  output: () => string;
  reading: Promise<void>;
  shell: string | undefined;
  terminal: string;
}

function filePathOf(uri: UriLike | undefined): string | undefined {
  return uri && uri.scheme === "file" && uri.fsPath ? uri.fsPath : undefined;
}

/** Pure recorder for shell integration start/end events (TC1–TC3). */
export class TerminalRecorder {
  private readonly active = new Map<ExecutionLike, ActiveExecution>();
  private readonly shells = new WeakMap<TerminalLike, string>();
  private readonly recording: () => boolean;
  private readonly now: () => number;
  private readonly platform: Platform;
  private readonly readSettleMs: number;
  private readonly log: (line: string) => void;

  constructor(private readonly options: TerminalRecorderOptions) {
    this.recording = options.recording ?? (() => true);
    this.now = options.now ?? Date.now;
    this.platform = options.platform ?? process.platform;
    this.readSettleMs = options.readSettleMs ?? READ_SETTLE_MS;
    this.log = options.log ?? (() => undefined);
  }

  /** Called on `vscode.window.onDidStartTerminalShellExecution`. */
  onStart(event: StartEventLike): void {
    const startedAt = this.now();
    const sent = this.options.sent?.(event.terminal, event.execution);
    const command = sent ?? event.execution.commandLine.value;
    const terminal = event.terminal.name;
    const confidence = confidenceOf(sent ? "high" : event.execution.commandLine.confidence);
    const cwd = filePathOf(
      event.execution.cwd ?? event.shellIntegration?.cwd ?? event.terminal.shellIntegration?.cwd,
    );
    let tail = "";
    const reading = (async () => {
      try {
        for await (const chunk of event.execution.read()) {
          if (!chunk) continue;
          tail =
            tail.length + chunk.length > MAX_OUTPUT_CHARS
              ? (tail + chunk).slice(-MAX_OUTPUT_CHARS)
              : tail + chunk;
        }
      } catch {
        // The execution stream closed or errored; keep the tail collected so far.
      }
    })();
    this.active.set(event.execution, {
      startedAt,
      sent,
      command,
      confidence,
      cwd,
      output: () => tail,
      reading,
      shell: this.shellOf(event.terminal),
      terminal,
    });
    const root = containingFolder(cwd, this.options.folders(), this.platform);
    if (!root || !cwd || !command.trim() || !this.recording()) return;
    void this.options.start?.({ root, cwd, command, startedAt, terminal });
  }

  /** The shell of the terminal now; the last one known while a program in the shell hides it. */
  private shellOf(terminal: TerminalLike): string | undefined {
    const shell = shellOf(terminal) ?? this.shells.get(terminal);
    if (shell !== undefined) this.shells.set(terminal, shell);
    return shell;
  }

  /** Called on `vscode.window.onDidEndTerminalShellExecution`. Returns the recorded payload or null. */
  async onEnd(event: EndEventLike): Promise<TerminalRecord | null> {
    const endedAt = this.now();
    const started = this.active.get(event.execution);
    if (started) this.active.delete(event.execution);
    if (started) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        started.reading,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.readSettleMs);
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!this.recording()) return null;

    const told = event.execution.commandLine;
    const rawCommand = started?.sent ?? (told.value || started?.command || "");
    if (!rawCommand.trim()) return null;
    const confidence = confidenceOf(
      started?.sent ? "high" : (told.confidence ?? started?.confidence),
    );
    const cwd =
      filePathOf(
        event.execution.cwd ?? event.shellIntegration?.cwd ?? event.terminal.shellIntegration?.cwd,
      ) ?? started?.cwd;
    const root = containingFolder(cwd, this.options.folders(), this.platform);
    if (!root || !cwd) return null;

    const payload: TerminalRecord = {
      root,
      cwd,
      command: rawCommand,
      confidence,
      ...endOf(event.exitCode, started?.shell ?? this.shellOf(event.terminal)),
      startedAt: started ? started.startedAt : endedAt,
      endedAt,
      output: started ? started.output() : "",
      // A terminal without a name of its own is called after the program that runs in it: the name
      // it had at the start is the one its start was told with.
      terminal: started ? started.terminal : event.terminal.name,
    };
    try {
      await this.options.record({ source: "terminal", payload });
    } catch (error) {
      this.log(
        `Could not record terminal command: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return payload;
  }

  dispose(): void {
    this.active.clear();
  }
}

export interface IntegrationTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const defaultTimer: IntegrationTimer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Tracks terminals that have no VS Code shell integration so the status bar tooltip line is shown
 * once per terminal (section 4.11).
 */
export class ShellIntegrationTracker<T extends object = TerminalLike> {
  private readonly warned = new WeakSet<T>();
  private readonly pending = new Map<T, unknown>();
  private readonly unintegrated = new Set<T>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly graceMs: number = INTEGRATION_GRACE_MS,
    private readonly timer: IntegrationTimer = defaultTimer,
  ) {}

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private fire(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Whether at least one open terminal lacks shell integration. */
  get active(): boolean {
    return this.unintegrated.size > 0;
  }

  /** Whether this terminal has already triggered its once-per-terminal warning. */
  hasWarned(terminal: T): boolean {
    return this.warned.has(terminal);
  }

  onOpen(terminal: T, hasIntegration: boolean): void {
    if (hasIntegration || this.warned.has(terminal) || this.pending.has(terminal)) return;
    const handle = this.timer.set(() => {
      this.pending.delete(terminal);
      if (this.warned.has(terminal)) return;
      this.warned.add(terminal);
      this.unintegrated.add(terminal);
      this.fire();
    }, this.graceMs);
    this.pending.set(terminal, handle);
  }

  onIntegration(terminal: T): void {
    const handle = this.pending.get(terminal);
    if (handle !== undefined) {
      this.timer.clear(handle);
      this.pending.delete(terminal);
    }
    if (this.unintegrated.delete(terminal)) this.fire();
  }

  onClose(terminal: T): void {
    const handle = this.pending.get(terminal);
    if (handle !== undefined) {
      this.timer.clear(handle);
      this.pending.delete(terminal);
    }
    if (this.unintegrated.delete(terminal)) this.fire();
  }

  dispose(): void {
    for (const handle of this.pending.values()) this.timer.clear(handle);
    this.pending.clear();
    this.unintegrated.clear();
    this.listeners.clear();
  }
}

/** Markdown tooltip line with a link to `terminal.integrated.shellIntegration.enabled` (section 4.11). */
export function integrationTooltipMarkdown(l10n: Pick<Localizer, "t">): string {
  const args = encodeURIComponent(JSON.stringify(SHELL_INTEGRATION_SETTING));
  return `${l10n.t("terminal.noIntegration.tooltip")}\n\n[${SHELL_INTEGRATION_SETTING}](command:workbench.action.openSettings?${args})`;
}

let activeTracker: ShellIntegrationTracker<vscode.Terminal> | null = null;

/** Tooltip markdown when an open terminal has no shell integration, else null (for statusbar integration). */
export function terminalIntegrationNotice(l10n: Pick<Localizer, "t">): string | null {
  return activeTracker?.active ? integrationTooltipMarkdown(l10n) : null;
}

/** Fires when the shell integration notice becomes active or clears. */
export function onDidChangeTerminalIntegration(listener: () => void): { dispose(): void } {
  return activeTracker ? activeTracker.onDidChange(listener) : { dispose: () => undefined };
}

export function registerTerminal(lemon: Lemon): vscode.Disposable[] {
  // The checkout of each folder that is open now, so that a command of the person at its top or in a
  // folder beside the opened one is recorded too (section 12.5), and the folder itself, which a
  // window opened through a link spells another way than the checkout.
  const folders = (): readonly string[] =>
    lemon.service.stateList().flatMap((state) => [topOf(state), state.folder.path]);

  // Both take their place among the saves and commits, and the record waits like them while no host
  // answers (section 4.3).
  const recorder = new TerminalRecorder({
    folders,
    start: (payload) => lemon.service.recordStart(payload),
    record: (params) => lemon.service.record(params),
    // The events of VS Code hold its own terminals and executions.
    sent: (terminal, execution) =>
      sentCommand(terminal as vscode.Terminal, execution as vscode.TerminalShellExecution),
    recording: () => lemon.service.recording,
    log: lemon.log.line,
  });

  const tracker = new ShellIntegrationTracker<vscode.Terminal>();
  activeTracker = tracker;

  const statusItem = vscode.window.createStatusBarItem(
    "lemon.terminalIntegration",
    vscode.StatusBarAlignment.Left,
    90,
  );
  const renderStatusItem = () => {
    statusItem.name = lemon.l10n.t("terminal.noIntegration.name");
    statusItem.text = `$(terminal) ${lemon.l10n.t("terminal.noIntegration.label")}`;
    statusItem.command = {
      command: "workbench.action.openSettings",
      title: lemon.l10n.t("terminal.noIntegration.openSetting"),
      arguments: [SHELL_INTEGRATION_SETTING],
    };
    const tooltip = new vscode.MarkdownString(integrationTooltipMarkdown(lemon.l10n));
    tooltip.isTrusted = true;
    statusItem.tooltip = tooltip;
    if (tracker.active) statusItem.show();
    else statusItem.hide();
  };
  renderStatusItem();

  for (const terminal of vscode.window.terminals) {
    tracker.onOpen(terminal, terminal.shellIntegration !== undefined);
  }

  const trackerSub = tracker.onDidChange(renderStatusItem);
  const langSub = lemon.l10n.onDidChange(renderStatusItem);

  const disposables: vscode.Disposable[] = [
    statusItem,
    new vscode.Disposable(() => {
      trackerSub.dispose();
      langSub.dispose();
      recorder.dispose();
      tracker.dispose();
      if (activeTracker === tracker) activeTracker = null;
    }),
    vscode.window.onDidOpenTerminal((terminal) => {
      tracker.onOpen(terminal, terminal.shellIntegration !== undefined);
    }),
    vscode.window.onDidCloseTerminal((terminal) => {
      tracker.onClose(terminal);
    }),
  ];

  if (typeof vscode.window.onDidChangeTerminalShellIntegration === "function") {
    disposables.push(
      vscode.window.onDidChangeTerminalShellIntegration((event) => {
        tracker.onIntegration(event.terminal);
      }),
    );
  }
  if (typeof vscode.window.onDidStartTerminalShellExecution === "function") {
    disposables.push(
      vscode.window.onDidStartTerminalShellExecution((event) => {
        tracker.onIntegration(event.terminal);
        recorder.onStart(event);
      }),
    );
  }
  if (typeof vscode.window.onDidEndTerminalShellExecution === "function") {
    disposables.push(
      vscode.window.onDidEndTerminalShellExecution((event) => {
        void recorder.onEnd(event);
      }),
    );
  }

  return disposables;
}
