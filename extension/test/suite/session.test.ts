// The VS Code suite of sessions in the window (docs/extension.md section 7.10: D18), and the
// driven-session helpers of the E2 and FW7 tests: the stand-in agents of section 7.9, which the
// real suite's host runs (LEMON_TEST_STANDIN, tests/ext/vscode.mjs). Synthetic data only.
import { execFile } from "node:child_process";
import * as assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import type { SessionRow } from "../../src/shared/messages";
import { lemonApi, waitFor } from "./window.test";

export const suite = "real";
const exec = promisify(execFile);

/** The folder of the stand-in launchers; their scenarios are `claude.json` and `codex.json`. */
export function standInScenario(name: "claude" | "codex", steps: unknown): void {
  const dir = process.env.LEMON_TEST_STANDIN;
  assert.ok(
    dir,
    "LEMON_TEST_STANDIN is not set: the real suite must start its host with the stand-in agents (tests/ext/vscode.mjs).",
  );
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(steps));
}

/** The folder of the test workspace where stand-ins write; removed after each test. */
export const SCRATCH = "lemon-e2e";

export function removeScratch(): void {
  const root = process.env.LEMON_TEST_WORKSPACE;
  if (root) rmSync(join(root, SCRATCH), { recursive: true, force: true });
}

export function workspaceId(lemon: LemonApi): string {
  const id = lemon.window.state.workspaces[0]?.workspace.id;
  assert.ok(id, "the test workspace is open in the journal");
  return id;
}

/**
 * Starts a driven stand-in session with the message the composer's Start sends, and waits for its
 * row. The window must be open; it is not revealed, so the focus stays where it is.
 */
export async function startDriven(
  lemon: LemonApi,
  prompt: string,
  tool: "claude-code" | "codex" = "claude-code",
): Promise<SessionRow> {
  await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
  const workspace = await waitFor("the workspace", () => lemon.window.state.workspaces[0]);
  await lemon.window.receive({
    type: "start",
    host: "local",
    workspace: workspace.workspace.id,
    tool,
    mode: "direct",
    prompt,
    tools: { edit: "allow", bash: "allow", web: "ask" },
  });
  return waitFor(
    `the driven session "${prompt}"`,
    () =>
      lemon.window.state.sessions.find(
        (row) => row.session.title === prompt && row.session.origin === "driven",
      ),
    15_000,
  );
}

/** Ends a driven session a failed test left running, so that it does not follow files later. */
export async function endDriven(lemon: LemonApi, row: SessionRow | undefined): Promise<void> {
  if (!row) return;
  const current = lemon.window.state.sessions.find((item) => item.session.id === row.session.id);
  if (!current || current.session.state === "ended") return;
  await lemon.window.receive({ type: "stop", host: row.host, session: row.session.id });
  await waitFor(
    `session ${row.session.id} ended`,
    () =>
      lemon.window.state.sessions.find((item) => item.session.id === row.session.id)?.session
        .state === "ended"
        ? true
        : undefined,
    15_000,
  );
}

/** The stand-in agents' log of what they read and did, for a failure message. */
export function standInLog(): string {
  const dir = process.env.LEMON_TEST_STANDIN;
  if (!dir) return "";
  try {
    return readFileSync(join(dir, "standin.log"), "utf8").split("\n").slice(-12).join("\n");
  } catch {
    return "";
  }
}

/**
 * Where the requests of the session `row` stand, for the message of a wait that ended without one:
 * which side lacks it, the window, the host, or the agent, which has not asked yet.
 */
export async function requestsNow(lemon: LemonApi, row: SessionRow): Promise<string> {
  const held = (await lemon.service.client?.call("approval.list", {})) as {
    approvals: { id: string; session: number; state: string }[];
  };
  const { selected } = lemon.window.state;
  return `session ${row.session.id}: the window shows ${selected?.session.id} with ${JSON.stringify(selected?.approvals.map((a) => [a.id, a.state]))}, the host holds ${JSON.stringify(held.approvals.map((a) => [a.id, a.session, a.state]))}\n${standInLog()}`;
}

/**
 * The ID of the request for `command` that the driven session `row` waits with, once the window and
 * the session's row show it; `earlier` names requests of the session that were answered before.
 *
 * The host keeps a Claude Code request without a new `seq` of its session (host/src/approval/mod.rs
 * `store`; a question gets one), and LEMON reads a session again only at a higher `seq`
 * (src/window/index.ts `snapshot`, src/state.ts): a request stored after the agent's last line comes
 * neither to the window nor to the row, which stays at its step. The log says so when it happens. The
 * session's Tools choice is then changed and changed back, which gives the session a new `seq` and
 * leaves the rest as it was, so that a frame shows the same in each look.
 */
export async function shownRequest(
  lemon: LemonApi,
  row: SessionRow,
  command: string,
  earlier: readonly string[] = [],
): Promise<string> {
  const host = lemon.service.client;
  assert.ok(host, "the extension is connected to the host");
  const until = Date.now() + 20_000;
  let id: string | undefined;
  while (!id) {
    const held = (await host.call("approval.list", {})) as {
      approvals: { id: string; session: number; state: string; detail: { command?: string } }[];
    };
    id = held.approvals.find(
      (item) =>
        item.session === row.session.id &&
        item.state === "pending" &&
        item.detail.command === command &&
        !earlier.includes(item.id),
    )?.id;
    if (!id && Date.now() > until)
      throw new Error(
        `Timed out waiting for the request ${command} of ${await requestsNow(lemon, row)}`,
      );
    if (!id) await delay(50);
  }
  const session = () =>
    lemon.service
      .stateList()
      .map((state) => state.sessions.get(row.session.id))
      .find(Boolean);
  const shown = () =>
    session()?.now?.activity === "approval" &&
    lemon.window.state.selected?.approvals.some(
      (item) => item.id === id && item.state === "pending",
    )
      ? true
      : undefined;
  await waitFor("the request in the window", shown, 2_000).catch(async () => {
    console.log(`       LEMON missed the pending request ${id}: the session's seq did not change`);
    const tools = session()?.process?.tools;
    assert.ok(tools, "the driven session has its Tools choice");
    const other = tools.web === "ask" ? "allow" : "ask";
    for (const web of [other, tools.web] as const)
      await host.call("session.tools", {
        session: row.session.id,
        tools: { ...tools, web },
        change: `shown-request-${id}-${web}`,
      });
    await waitFor("the request in the window after the new seq", shown).catch(
      async (error: Error) => {
        throw new Error(`${error.message} ${await requestsNow(lemon, row)}`);
      },
    );
  });
  return id;
}

/** The selected session once its process is in `state`. */
export async function untilProcess(
  lemon: LemonApi,
  session: number,
  state: string,
  timeout = 15_000,
) {
  const until = Date.now() + timeout;
  for (;;) {
    const selected = lemon.window.state.selected;
    if (selected?.session.id === session && selected.session.process?.state === state)
      return selected;
    if (Date.now() > until) {
      const row = lemon.window.state.sessions.find((item) => item.session.id === session);
      throw new Error(
        `Timed out waiting for session ${session} ${state}: selected ${selected?.session.id} ` +
          `(${selected?.session.state}, process ${selected?.session.process?.state}), row ` +
          `${row?.session.state}/${row?.session.process?.state}, window ${lemon.window.diagnostics()}\n${standInLog()}`,
      );
    }
    await delay(50);
  }
}

/** X11 input to the focused VS Code window (Linux, the e2e display of tests/ext/vscode.mjs). */
async function focusedWindow(): Promise<void> {
  const { stdout } = await exec("xdotool", ["search", "--onlyvisible", "--class", "code"]);
  const id = stdout.trim().split("\n").at(-1);
  assert.ok(id, "a visible VS Code X11 window");
  await exec("xdotool", ["windowfocus", "--sync", id]);
}

/**
 * Types `text` into the active text editor, one character every 15 ms. Linux: X11 input with
 * xdotool. Windows: each character is inserted at the cursor through the VS Code API and the
 * cursor moves past it, as a keystroke does. No input goes through the desktop, so it does not
 * depend on which window has the keyboard, and the other VS Code windows on it never get a key.
 */
export async function typeKeys(text: string): Promise<void> {
  if (process.platform === "win32") {
    for (const character of text) {
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor, "a text editor to type into");
      const at = editor.selection.active;
      assert.ok(
        await editor.edit((edit) => edit.insert(at, character)),
        `the keystroke "${character}" reached the editor`,
      );
      const after = editor.document.positionAt(editor.document.offsetAt(at) + character.length);
      editor.selection = new vscode.Selection(after, after);
      await delay(15);
    }
    return;
  }
  await focusedWindow();
  await exec("xdotool", ["type", "--delay", "15", text]);
}

/** A key as the person presses it, so that VS Code's keybinding runs (`ctrl+Return`: Send). */
export async function pressKey(key: string): Promise<void> {
  await focusedWindow();
  await exec("xdotool", ["key", key]);
}

/** Letters that say where they stand: `000100020003…`, without a space that a trim could take. */
const numbered = (from: number, count: number) =>
  Array.from({ length: count }, (_, at) => String(from + at).padStart(4, "0")).join("");

/**
 * Presses ctrl+enter and types on without a pause, one letter every 15 ms, until `done` says so.
 * Resolves to all that was typed after the key.
 */
async function sendAndTypeOn(done: () => boolean): Promise<string> {
  await focusedWindow();
  let typed = numbered(1, 5);
  await exec("xdotool", ["key", "ctrl+Return", "type", "--delay", "15", typed]);
  while (!done()) {
    const next = numbered(typed.length / 4 + 1, 5);
    await exec("xdotool", ["type", "--delay", "15", next]);
    typed += next;
  }
  return typed;
}

export const tests: [string, () => Promise<void>][] = [
  [
    "D18 a task typed in the composer starts, a message reaches the timeline, Stop ends it",
    async () => {
      const lemon = await lemonApi();
      standInScenario("claude", [
        { expect: "user" },
        { write: { path: `${SCRATCH}/d18.txt`, text: "started from the composer\n" } },
        { result: "Task done." },
        { expect: "user" },
        { result: "Message read." },
        { expect: "user" },
      ]);
      const task = "Synthetic composer task for D18";
      const message = "Synthetic steering message for D18";
      let row: SessionRow | undefined;
      try {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        lemon.window.open();
        await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
        lemon.window.select(null);
        await lemon.window.painted();
        // alt+n: New task focuses the composer; the text is typed into the webview, ctrl+enter
        // (lemon.send) starts it.
        await lemon.window.key("newTask");
        let started: number;
        if (process.platform === "linux") {
          await typeKeys(task);
          started = Date.now();
          await pressKey("ctrl+Return");
        } else {
          const workspace = workspaceId(lemon);
          started = Date.now();
          await lemon.window.receive({
            type: "start",
            host: "local",
            workspace,
            tool: "claude-code",
            mode: "direct",
            prompt: task,
            tools: { edit: "allow", bash: "ask", web: "ask" },
          });
        }
        const driven = await waitFor(
          "the started session in Running",
          () =>
            lemon.window.state.sessions.find(
              (item) =>
                item.session.title === task &&
                item.session.origin === "driven" &&
                item.group === "running",
            ),
          5000,
        );
        row = driven;
        const elapsed = Date.now() - started;
        assert.ok(elapsed <= 2000, `in Running after ${elapsed} ms`);
        assert.equal(driven.session.tool, "claude-code");
        // Start selects the started session; its message composer keeps the focus (section 6.5).
        await untilProcess(lemon, driven.session.id, "idle");
        await lemon.window.painted();
        if (process.platform === "linux") {
          await typeKeys(message);
          await pressKey("ctrl+Return");
        } else {
          await lemon.window.receive({
            type: "send",
            host: "local",
            session: driven.session.id,
            text: message,
          });
        }
        const shown = await waitFor("the message in the timeline", () =>
          lemon.window.state.selected?.events.find(
            (event) => event.detail.kind === "prompt" && event.detail.text === message,
          ),
        );
        assert.equal(shown.session, driven.session.id);
        await lemon.window.painted();
        await untilProcess(lemon, driven.session.id, "idle");

        // End session (lemon.stopSession).
        await vscode.commands.executeCommand("lemon.stopSession");
        const ended = await waitFor(
          "the session Ended",
          () => {
            const selected = lemon.window.state.selected;
            return selected?.session.id === driven.session.id && selected.session.state === "ended"
              ? selected
              : undefined;
          },
          15_000,
        );
        assert.equal(ended.session.process?.state, "ended");
      } finally {
        await endDriven(lemon, row);
        removeScratch();
      }
    },
  ],
  [
    "D18 what is typed without a pause from Start until 2 s after the session shows is the message to it",
    async () => {
      // Typing into the page needs X11; elsewhere no input goes to the desktop.
      if (process.platform !== "linux") return;
      const lemon = await lemonApi();
      const tasks = ["Synthetic typed on one.", "Synthetic typed on two."];
      try {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        lemon.window.open();
        await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
        lemon.window.select(null);
        await lemon.window.painted();
        // From the start page, and then under the session the first one started.
        for (const task of tasks) {
          standInScenario("claude", [
            { expect: "user" },
            { result: "Task done." },
            { expect: "user" },
            { result: "Message read." },
            { expect: "user" },
          ]);
          await lemon.window.key("newTask");
          await typeKeys(task);
          const shows = () => {
            const selected = lemon.window.state.selected;
            return selected?.session.title.startsWith(task) ? selected : undefined;
          };
          const until = Date.now() + 20_000;
          let since = 0;
          const typed = await sendAndTypeOn(() => {
            if (!since && shows()) since = Date.now();
            return since ? Date.now() - since >= 2000 : Date.now() > until;
          });
          const shown = await waitFor("the started session on screen", shows, 1000);
          const row = lemon.window.state.sessions.find(
            (item) => item.session.id === shown.session.id,
          );
          assert.ok(row, "the started session is in the list");
          await untilProcess(lemon, row.session.id, "idle");
          await lemon.window.painted();
          await pressKey("ctrl+Return");
          const prompts = await waitFor("the message in the timeline", () => {
            const selected = lemon.window.state.selected;
            if (selected?.session.id !== row.session.id) return undefined;
            const said = selected.events.flatMap((event) =>
              event.detail.kind === "prompt" ? [event.detail.text] : [],
            );
            return said.length > 1 ? said : undefined;
          });
          assert.deepEqual(prompts, [task, typed], "every letter once, in order, in the message");
          assert.ok(typed.length > 80, `typed on for 2 s: "${typed}"`);
          await untilProcess(lemon, row.session.id, "idle");
        }
      } finally {
        // Also the session of a case that failed before it showed.
        for (const row of lemon.window.state.sessions)
          if (
            row.session.origin === "driven" &&
            tasks.some((it) => row.session.title.startsWith(it))
          )
            await endDriven(lemon, row);
      }
    },
  ],
];
