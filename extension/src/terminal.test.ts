// Terminal commands of the person (docs/extension.md sections 4.11 and 4.15: TC1–TC3, TC8, TC11).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/** The shell integration events of VS Code, for `registerTerminal`. */
const shell = vi.hoisted(() => ({
  start: (_event: unknown): void => undefined,
  end: (_event: unknown): void => undefined,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = () => ({ dispose() {} });
  return {
    ...actual,
    window: {
      ...actual.window,
      terminals: [],
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      onDidOpenTerminal: none,
      onDidCloseTerminal: none,
      onDidStartTerminalShellExecution: (listener: typeof shell.start) => {
        shell.start = listener;
        return none();
      },
      onDidEndTerminalShellExecution: (listener: typeof shell.end) => {
        shell.end = listener;
        return none();
      },
    },
    workspace: { workspaceFolders: [{ uri: actual.Uri.file("/repo/app") }] },
  };
});

import type { Lemon } from "./extension";
import type { Localizer } from "./format";
import type { OpenedFolder } from "./paths";
import type { TerminalStart } from "./shared/journal";
import { type Language, translate, translateCoded } from "./shared/l10n";
import {
  MAX_OUTPUT_CHARS,
  SHELL_INTEGRATION_SETTING,
  ShellIntegrationTracker,
  TerminalRecorder,
  type EndEventLike,
  type ExecutionLike,
  type IntegrationTimer,
  type StartEventLike,
  type TerminalLike,
  type TerminalRecordRequest,
  containingFolder,
  integrationTooltipMarkdown,
  isUncertain,
  registerTerminal,
  terminalUncertainLabel,
} from "./terminal";

const read = (language: Language) =>
  JSON.parse(
    readFileSync(
      join(process.cwd(), "extension", "l10n", "src", `terminal.${language}.json`),
      "utf8",
    ),
  ) as Record<string, string>;

const localizer = (language: Language): Localizer => {
  const messages = read(language);
  return {
    t: (key, args) => translate(messages, read("en"), key, args, language),
    coded: (coded) => translateCoded(messages, coded, language),
  };
};

const EN = localizer("en");
const KO = localizer("ko");

const fileUri = (fsPath: string) => ({ scheme: "file", fsPath });

function fakeExecution(options: {
  command: string;
  confidence: number;
  cwd?: { scheme: string; fsPath: string } | undefined;
  chunks?: string[];
}): ExecutionLike {
  const chunks = options.chunks ?? [];
  return {
    commandLine: { value: options.command, confidence: options.confidence },
    cwd: options.cwd,
    async *read() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

describe("terminal commands (TC1–TC3)", () => {
  // TC1: a fake shell execution start and end with exit 1 -> one journal.record with source
  // terminal, the output tail and the times.
  it("TC1: records a shell execution with source terminal, output tail, exit code and times", async () => {
    let clock = 1_700_000_000_000;
    const sent: TerminalRecordRequest[] = [];
    const recorder = new TerminalRecorder({
      folders: () => ["/repo"],
      platform: "linux",
      now: () => clock,
      record: async (req) => {
        sent.push(req);
        return 1;
      },
    });

    const terminal = { name: "bash" };
    const execution = fakeExecution({
      command: "npm test",
      confidence: 2, // High
      cwd: fileUri("/repo/packages/app"),
      chunks: ["x".repeat(3500), "y".repeat(1000), "FAIL 1\n"],
    });
    const start: StartEventLike = { terminal, execution };
    recorder.onStart(start);

    clock += 1450;
    const end: EndEventLike = { terminal, execution, exitCode: 1 };
    const recorded = await recorder.onEnd(end);

    expect(sent).toHaveLength(1);
    const req = sent[0];
    expect(req?.source).toBe("terminal");
    expect(req?.payload).toEqual(recorded);
    expect(req?.payload.root).toBe("/repo");
    expect(req?.payload.cwd).toBe("/repo/packages/app");
    expect(req?.payload.command).toBe("npm test");
    expect(req?.payload.confidence).toBe("high");
    expect(isUncertain(req?.payload.confidence ?? "high")).toBe(false);
    expect(req?.payload.exitCode).toBe(1);
    expect(req?.payload.startedAt).toBe(1_700_000_000_000);
    expect(req?.payload.endedAt).toBe(1_700_000_001_450);
    expect(req?.payload.terminal).toBe("bash");
    expect(req?.payload.output.length).toBe(MAX_OUTPUT_CHARS);
    expect(req?.payload.output.endsWith("FAIL 1\n")).toBe(true);
  });

  // S14: VS Code's integration of PowerShell sends 0 or 1 (`$?`), whatever the command's code was.
  describe("the end of a command in PowerShell (S14)", () => {
    /** The record of one command that VS Code reports with `exitCode`, in `terminal`. */
    async function recorded(terminal: TerminalLike, exitCode: number | undefined) {
      const recorder = new TerminalRecorder({
        folders: () => ["/repo"],
        platform: "linux",
        record: async () => 1,
      });
      const execution = fakeExecution({
        command: "cmd /c exit 3",
        confidence: 2,
        cwd: fileUri("/repo"),
      });
      recorder.onStart({ terminal, execution });
      return recorder.onEnd({ terminal, execution, exitCode });
    }

    it("is failed without a code, on every platform and however the shell is known", async () => {
      for (const terminal of [
        { name: "build", state: { shell: "pwsh" } },
        { name: "build", state: { shell: "powershell" } },
        { name: "build", creationOptions: { shellPath: "/opt/microsoft/powershell/7/pwsh" } },
        {
          name: "build",
          creationOptions: {
            shellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
          },
        },
        { name: "pwsh" },
        { name: "powershell", creationOptions: {} },
      ] satisfies TerminalLike[]) {
        const record = await recorded(terminal, 1);
        expect(record, JSON.stringify(terminal)).toMatchObject({ exitCode: null, failed: true });
      }
    });

    it("keeps the code where it is the real one", async () => {
      const pwsh = { name: "pwsh", state: { shell: "pwsh" } };
      const bash = { name: "bash", state: { shell: "bash" } };
      for (const [terminal, code] of [
        [pwsh, 0],
        // Not a value of `$?`: an integration that does send codes.
        [pwsh, 3],
        [bash, 1],
        [bash, 3],
        [{ name: "zsh" }, 1],
        // The shell VS Code detected says more than the terminal's name.
        [{ name: "pwsh", state: { shell: "bash" } }, 1],
        [{ name: "pwsh", creationOptions: { shellPath: "/usr/bin/zsh" } }, 1],
      ] as const) {
        const record = await recorded(terminal, code);
        expect(record?.exitCode, JSON.stringify([terminal, code])).toBe(code);
        expect(record).not.toHaveProperty("failed");
      }
      // Without a code VS Code says nothing of how it ended, in any shell.
      const record = await recorded(pwsh, undefined);
      expect(record?.exitCode).toBeNull();
      expect(record).not.toHaveProperty("failed");
    });

    it("knows the shell while VS Code names the program that runs in it", async () => {
      const recorder = new TerminalRecorder({
        folders: () => ["/repo"],
        platform: "linux",
        record: async () => 1,
      });
      const terminal = { name: "build", state: { shell: "pwsh" } };
      const run = async () => {
        const execution = fakeExecution({
          command: "node check.js",
          confidence: 2,
          cwd: fileUri("/repo"),
        });
        recorder.onStart({ terminal, execution });
        terminal.state.shell = "node";
        return recorder.onEnd({ terminal, execution, exitCode: 1 });
      };
      expect(await run()).toMatchObject({ exitCode: null, failed: true });
      // VS Code can still say `node` when the next command starts.
      expect(await run()).toMatchObject({ exitCode: null, failed: true });
    });
  });

  // TC8: the start is told when it comes, with what its end names it by.
  it("TC8: tells the start of a command, and its end with the same terminal and time", async () => {
    let clock = 1_700_000_000_000;
    let recording = true;
    const told: unknown[] = [];
    const recorder = new TerminalRecorder({
      folders: () => ["/repo"],
      platform: "linux",
      now: () => clock,
      recording: () => recording,
      start: async (payload) => void told.push(payload),
      record: async ({ payload }) => told.push(payload),
    });
    // Without a name of its own a terminal is called after the program that runs in it.
    const terminal = { name: "bash" };
    const run = (command: string, cwd = "/repo/app") => {
      const execution = fakeExecution({ command, confidence: 2, cwd: fileUri(cwd) });
      recorder.onStart({ terminal, execution });
      return () => recorder.onEnd({ terminal, execution, exitCode: 0 });
    };
    const end = run("npm run dev");
    const started = {
      root: "/repo",
      cwd: "/repo/app",
      command: "npm run dev",
      startedAt: 1_700_000_000_000,
      terminal: "bash",
    };
    expect(told).toEqual([started]);
    clock += 60_000;
    terminal.name = "node";
    await end();
    expect(told).toHaveLength(2);
    expect(told[1]).toMatchObject({ ...started, endedAt: clock });

    // Nothing of a command outside the folders, of one without words, or while recording is paused.
    told.length = 0;
    run("npm test", "/elsewhere");
    run("  ");
    recording = false;
    run("npm test");
    expect(told).toEqual([]);
  });

  // TC11: the integration told a part of the command LEMON gave it.
  it("TC11: tells the command LEMON sent, at its start and at its end", async () => {
    const starts: TerminalStart[] = [];
    const ends: TerminalRecordRequest[] = [];
    const asked: ExecutionLike[] = [];
    const recorder = new TerminalRecorder({
      folders: () => ["/repo"],
      platform: "linux",
      start: async (payload) => void starts.push(payload),
      record: async (request) => ends.push(request),
      sent: (terminal, execution) => {
        asked.push(execution);
        return terminal.name === "LEMON tests" ? "npm test -- a.test.js" : undefined;
      },
    });
    const run = async (name: string) => {
      const command = " -- a.test.js";
      const execution = fakeExecution({ command, confidence: 1, cwd: fileUri("/repo") });
      recorder.onStart({ terminal: { name }, execution });
      await recorder.onEnd({ terminal: { name }, execution, exitCode: 0 });
    };
    await run("LEMON tests");
    await run("zsh");
    const whole = { command: "npm test -- a.test.js", terminal: "LEMON tests" };
    const part = { command: " -- a.test.js", terminal: "zsh" };
    expect(starts).toMatchObject([whole, part]);
    expect(ends.map((end) => end.payload)).toMatchObject([
      { ...whole, confidence: "high" },
      { ...part, confidence: "medium" },
    ]);
    // Once for each, as it starts: at its end another command can wait already.
    expect(asked).toHaveLength(2);
  });

  // TC2: cwd outside every folder -> nothing recorded.
  it("TC2: records nothing when cwd is outside every workspace folder", async () => {
    const sent: TerminalRecordRequest[] = [];
    const recorder = new TerminalRecorder({
      folders: () => ["/repo", "/other/work"],
      platform: "linux",
      now: () => 5000,
      record: async (req) => {
        sent.push(req);
        return 1;
      },
    });

    const terminal = { name: "zsh" };
    for (const cwd of [
      fileUri("/tmp/elsewhere"),
      fileUri("/repo2/sub"),
      { scheme: "ssh-remote", fsPath: "/repo" },
      undefined,
    ]) {
      const execution = fakeExecution({
        command: "ls -la",
        confidence: 2,
        cwd,
      });
      recorder.onStart({ terminal, execution });
      const result = await recorder.onEnd({ terminal, execution, exitCode: 0 });
      expect(result).toBeNull();
    }
    expect(sent).toHaveLength(0);
  });

  // TC3: confidence Low -> uncertain true.
  it("TC3: marks Low confidence commands as uncertain", async () => {
    const sent: TerminalRecordRequest[] = [];
    const recorder = new TerminalRecorder({
      folders: () => ["C:\\work\\repo"],
      platform: "win32",
      now: () => 9000,
      record: async (req) => {
        sent.push(req);
        return 1;
      },
    });

    const terminal = { name: "pwsh" };
    const execution = fakeExecution({
      command: "echo hi",
      confidence: 0, // TerminalShellExecutionCommandLineConfidence.Low
      cwd: fileUri("C:\\work\\repo\\src"),
      chunks: ["hi\r\n"],
    });
    recorder.onStart({ terminal, execution });
    const recorded = await recorder.onEnd({ terminal, execution, exitCode: 0 });

    expect(sent).toHaveLength(1);
    expect(recorded?.confidence).toBe("low");
    expect(isUncertain(recorded?.confidence ?? "high")).toBe(true);
    expect(terminalUncertainLabel(EN)).toBe("(command text uncertain)");
    expect(terminalUncertainLabel(KO)).toBe("(명령 텍스트 불확실)");
  });

  it("picks the most specific workspace folder and skips recording when paused", async () => {
    expect(containingFolder("/a/b/c", ["/a", "/a/b"], "linux")).toBe("/a/b");
    expect(containingFolder("C:\\Repo\\Sub", ["c:\\repo"], "win32")).toBe("c:\\repo");

    const sent: TerminalRecordRequest[] = [];
    const recorder = new TerminalRecorder({
      folders: () => ["/repo"],
      platform: "linux",
      recording: () => false,
      record: async (req) => {
        sent.push(req);
        return 1;
      },
    });
    const terminal = { name: "bash" };
    const execution = fakeExecution({
      command: "npm test",
      confidence: 2,
      cwd: fileUri("/repo"),
    });
    recorder.onStart({ terminal, execution });
    expect(await recorder.onEnd({ terminal, execution, exitCode: 0 })).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("shows the no-integration tooltip once per terminal and speaks English and Korean", () => {
    let nextId = 1;
    const timers = new Map<number, () => void>();
    const fakeTimer: IntegrationTimer = {
      set: (fn) => {
        const id = nextId++;
        timers.set(id, fn);
        return id;
      },
      clear: (handle) => {
        timers.delete(handle as number);
      },
    };
    const tracker = new ShellIntegrationTracker<{ name: string }>(3000, fakeTimer);
    let changes = 0;
    tracker.onDidChange(() => (changes += 1));

    const t1 = { name: "cmd" };
    const t2 = { name: "bash" };
    tracker.onOpen(t1, false);
    tracker.onOpen(t2, true);
    expect(tracker.active).toBe(false);
    expect(timers.size).toBe(1);

    // Grace period elapses for t1 without shell integration -> notice activates once.
    const fire1 = [...timers.values()][0];
    timers.clear();
    fire1?.();
    expect(tracker.active).toBe(true);
    expect(tracker.hasWarned(t1)).toBe(true);
    expect(changes).toBe(1);

    // Calling onOpen again for t1 never schedules a second warning.
    tracker.onOpen(t1, false);
    expect(timers.size).toBe(0);

    // Shell integration activating later clears the notice.
    tracker.onIntegration(t1);
    expect(tracker.active).toBe(false);
    expect(changes).toBe(2);

    // Closing an unintegrated terminal also clears the notice.
    const t3 = { name: "sh" };
    tracker.onOpen(t3, false);
    const fire3 = [...timers.values()][0];
    timers.clear();
    fire3?.();
    expect(tracker.active).toBe(true);
    tracker.onClose(t3);
    expect(tracker.active).toBe(false);

    // Tooltip contains the exact English line and setting link, and natural Korean.
    const enTip = integrationTooltipMarkdown(EN);
    expect(enTip).toContain(
      "LEMON records terminal commands only where VS Code shell integration is on.",
    );
    expect(enTip).toContain(SHELL_INTEGRATION_SETTING);
    expect(enTip).toContain("command:workbench.action.openSettings?");

    const koTip = integrationTooltipMarkdown(KO);
    expect(koTip).toContain("LEMON은 VS Code 셸 통합이 켜져 있는 터미널의 명령만 기록합니다.");
    expect(koTip).toContain(SHELL_INTEGRATION_SETTING);
  });
});

describe("a window on a folder inside a checkout (section 12.5)", () => {
  /** What reaches the host for a command run in `cwd`, in a window with these folders. */
  function open(states: OpenedFolder[]) {
    const calls: Record<string, unknown>[] = [];
    const starts: TerminalStart[] = [];
    const lemon = {
      l10n: { ...EN, onDidChange: () => ({ dispose() {} }) },
      log: { line() {} },
      service: {
        recording: true,
        stateList: () => states,
        // The start of a command and its end go through the service, in their order.
        recordStart: async (payload: TerminalStart) => void starts.push(payload),
        record: async (params: { payload: Record<string, unknown> }) => {
          calls.push(params.payload);
          return 1;
        },
      },
    } as unknown as Lemon;
    const registered = registerTerminal(lemon);
    return {
      async run(cwd: string, command = "npm test") {
        const execution = fakeExecution({ command, confidence: 2, cwd: fileUri(cwd) });
        const terminal = { name: "bash" };
        shell.start({ terminal, execution });
        shell.end({ terminal, execution, exitCode: 0 });
        // The recorder has nothing but promises between the end of a command and the call.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const ran = calls.splice(0).map(({ root, cwd }) => [root, cwd]);
        expect(starts.splice(0).map(({ root, cwd }) => [root, cwd])).toEqual(ran);
        return ran;
      },
      dispose: () => registered.forEach((item) => item.dispose()),
    };
  }
  const app: OpenedFolder = {
    folder: { path: "/repo/app" },
    checkout: { top: "/repo", tree: "", inside: "app" },
  };

  it.skipIf(process.platform === "win32")(
    "records a command run at the top of the checkout or in a folder beside the opened one",
    async () => {
      const window = open([app]);
      expect(await window.run("/repo")).toEqual([["/repo", "/repo"]]);
      expect(await window.run("/repo/lib")).toEqual([["/repo", "/repo/lib"]]);
      // In the opened folder as before, and nothing outside the checkout.
      expect(await window.run("/repo/app/src")).toEqual([["/repo/app", "/repo/app/src"]]);
      expect(await window.run("/repo-two")).toEqual([]);
      window.dispose();
    },
  );

  it.skipIf(process.platform === "win32")(
    "takes the folders of the moment: one opened later counts, one closed does not",
    async () => {
      const states = [app];
      const window = open(states);
      expect(await window.run("/other/lib")).toEqual([]);
      states.push({
        folder: { path: "/other/pkg" },
        checkout: { top: "/other", tree: "", inside: "pkg" },
      });
      expect(await window.run("/other/lib")).toEqual([["/other", "/other/lib"]]);
      states.shift();
      expect(await window.run("/repo/app")).toEqual([]);
      window.dispose();
    },
  );

  it.skipIf(process.platform === "win32")(
    "records in a folder opened through a link, whose checkout is spelled another way",
    async () => {
      const window = open([
        {
          folder: { path: "/links/app" },
          checkout: { top: "/real/repo", tree: "", inside: "app" },
        },
      ]);
      expect(await window.run("/links/app/src")).toEqual([["/links/app", "/links/app/src"]]);
      expect(await window.run("/real/repo/lib")).toEqual([["/real/repo", "/real/repo/lib"]]);
      window.dispose();
    },
  );
});
