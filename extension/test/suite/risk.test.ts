// The VS Code suite of risk signals (docs/extension.md section 16.4: check K9). Runs in the
// real-host suite against the debug `lemon-host`. The stand-in session is a synthetic Claude Code
// session fed through `lemon-host record` exactly as its hooks would: it writes a file outside the
// repository and runs `curl`. The status item and the notifications are those of the extension
// host; the chips and the RISK region are the webview's, which the unit tests of
// `extension/webview/risk` draw (the session window mounts them).
import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { activeRisk, foundOf } from "../../src/risk";
import { activeStatusBar } from "../../src/statusbar";

export const suite = "real";

type Test = [string, () => Promise<void>];

const root = process.env.LEMON_TEST_ROOT ?? "";
const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";

const SESSION = "risk-e2e-session-0001";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(100);
  }
}

async function api(): Promise<LemonApi> {
  const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(ext, "the extension is installed in development mode");
  return ext.isActive ? ext.exports : await ext.activate();
}

/** `lemon-host record` with a Claude Code hook payload on stdin. */
function record(name: string, extra: Record<string, unknown> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      hostBinary,
      ["record", "--root", root, "--source", "claude-code", "--phase", "post"],
      {
        stdio: ["pipe", "ignore", "pipe"],
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
      },
    );
    let error = "";
    child.stderr.on("data", (d: Buffer) => (error += d.toString()));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`exit ${code}: ${error}`)),
    );
    child.stdin.on("error", () => undefined);
    child.stdin.end(
      JSON.stringify({ session_id: SESSION, hook_event_name: name, cwd: workspace, ...extra }),
    );
  });
}

interface Shown {
  message: string;
  detail: string | undefined;
  items: string[];
}

/** Records the warning notifications LEMON raises; the person answers none. */
function captureNotifications(): { shown: Shown[]; restore: () => void } {
  const shown: Shown[] = [];
  const win = vscode.window as unknown as Record<string, unknown>;
  const original = win.showWarningMessage;
  win.showWarningMessage = (message: string, ...rest: unknown[]) => {
    const options =
      typeof rest[0] === "object" && rest[0] !== null ? (rest.shift() as { detail?: string }) : {};
    shown.push({ message, detail: options.detail, items: rest as string[] });
    return Promise.resolve(undefined);
  };
  return {
    shown,
    restore: () => {
      win.showWarningMessage = original;
    },
  };
}

/** The signals of risk events that are in the state of the folder, by kind. */
function signalsOf(state: { events: readonly unknown[] }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const event of state.events) {
    const found = foundOf(event);
    if (!found) continue;
    const list = out.get(found.signal.kind) ?? [];
    list.push(found.signal.id);
    out.set(found.signal.kind, list);
  }
  return out;
}

export const tests: Test[] = [
  [
    "K9: a stand-in session writes outside the repository and runs curl; the host raises both signals, the status item names both kinds (Risk: outside the repo, network), each signal is announced once and a second curl is counted, not announced",
    async () => {
      const lemon = await api();
      const state = await until("the workspace to open in the journal", () =>
        lemon.service.stateList().find((s) => s.workspace),
      );
      const risk = activeRisk();
      assert.ok(risk, "the risk module of this window");
      const item = activeStatusBar()!.item("risk");
      const outside = realpathSync(mkdtempSync(join(tmpdir(), "lemon-risk-outside-")));
      const { shown, restore } = captureNotifications();
      try {
        await record("SessionStart", { source: "startup" });
        await record("UserPromptSubmit", { prompt: "Tidy the project" });
        // The write outside first, so the newest signal, the one whose icon the item shows, is the network one.
        await record("PostToolUse", {
          tool_name: "Write",
          tool_input: { file_path: join(outside, "notes.txt"), content: "synthetic\n" },
          tool_response: { success: true },
        });
        await sleep(1100);
        await record("PostToolUse", {
          tool_name: "Bash",
          tool_input: { command: "curl -s https://example.invalid/data.json" },
          tool_response: { stdout: "", stderr: "", interrupted: false },
        });

        // Both signals are risk events of the session, delivered like any event.
        await until("a risk event of each kind", () => {
          const kinds = signalsOf(state);
          return kinds.has("network") && kinds.has("outside-write") ? true : undefined;
        });
        // Every kind among the open signals, in the order of section 16.1 (N5-P2-25).
        await until("the status item to name both kinds", () =>
          item.text === "$(globe) Risk: outside the repo, network" ? true : undefined,
        );
        // A click leads to what raised the newest signal, in the session window (section 16.3).
        const signal = state.events
          .map((event) => foundOf(event))
          .find((found) => found?.signal.kind === "network");
        assert.ok(signal, "the network signal");
        assert.deepEqual(item.command, {
          command: "lemon.openSessionWindow",
          title: "LEMON",
          arguments: [
            {
              selection: { host: "local", session: signal.session },
              target: { event: signal.signal.event },
            },
          ],
        });
        assert.match(
          String(item.tooltip),
          /^Session: .+\nWrites outside the repository: .*notes\.txt\nContacts example\.invalid\n/,
        );

        // One notification per signal.
        await until("a notification for each signal", () => (shown.length >= 2 ? true : undefined));
        assert.equal(shown.length, 2);
        const network = shown.find((n) => /Contacts example\.invalid · Session: /.test(n.message));
        const write = shown.find((n) => /: Writes outside the repository: /.test(n.message));
        assert.ok(network, `a network notification in ${JSON.stringify(shown)}`);
        assert.ok(write, `an outside-write notification in ${JSON.stringify(shown)}`);
        assert.match(network.message, /^Claude Code #\d+: /);
        assert.match(write.message, /^Claude Code #\d+: /);
        assert.ok(write.message.includes("notes.txt"));
        // A danger signal offers Stop, a warn signal only Open session.
        assert.deepEqual(network.items, ["Open session"]);
        assert.deepEqual(write.items, ["Open session", "Stop"]);
        // The session is in the message: VS Code draws the detail of modal messages only.
        for (const n of shown) {
          assert.match(n.message, / · Session: .+$/);
          assert.equal(n.detail, undefined);
        }

        // Another curl within 10 minutes is a new signal, counted into the first notification.
        await record("PostToolUse", {
          tool_name: "Bash",
          tool_input: { command: "curl -s https://example.invalid/more.json" },
          tool_response: { stdout: "", stderr: "", interrupted: false },
        });
        await until("the second curl signal", () =>
          (signalsOf(state).get("network")?.length ?? 0) >= 2 ? true : undefined,
        );
        await sleep(1000);
        assert.equal(shown.length, 2, "the second signal of a kind raises no notification");
        // The first message is over, so the status bar says that one more came (S11).
        await until("the count in the status bar", () =>
          item.text === "$(globe) Risk: outside the repo, network · and 1 more" ? true : undefined,
        );
      } finally {
        restore();
        rmSync(outside, { recursive: true, force: true });
      }
    },
  ],
];
