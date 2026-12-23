// Scenes of the states around the LEMON screens that the mockups of section 1.4 do not draw
// (docs/extension.md sections 6.6, 6.7, 11.5, 14.7 and 15.4's neighbours): the notification toast of
// an approval beside the status bar item, the quick pick of `Import a past session…` and the New Run form of the
// command palette. Each scene is shot in dark, light and hc, in English and Korean (./scenes.ts).
// The data is the real host's, with stand-in agents of section 7.9 (here `lemon-host mcp` called as
// Claude Code calls its permission prompt tool, ./approval.test.ts).
import * as assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { activeApprovals, sessionOf } from "../../src/approvals";
import type { LemonApi } from "../../src/extension";
import { showDesktopPairingCode } from "../../src/remote";
import { hostRunner, pairAdd, pairCode } from "../../src/remote/pair";
import { windowFixture } from "./expense";
import { RealApproval, assertApprovalsAgree } from "./scenes-approval";
import { untilTreesServed, visibleTrees } from "./window.test";
import {
  folder,
  freshWindow,
  hostBinary,
  root,
  shootScenes,
  until,
  workspace,
  type Look,
  type Scene,
} from "./scenes";
import { choiceScenes } from "./scenes-choices";
import { nativeScenes } from "./scenes-native";
import { hideToasts, showToasts } from "./shots";

export const suite = "scenes-states";

const COMMAND = "npm install date-fns@4";
const home = process.env.HOME || process.env.USERPROFILE || "";
const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");

/**
 * Past sessions of this folder, as three transcripts that ran at different times (F9): the list of
 * `Import a past session…` shows a person's history, not one session shot three times a minute
 * apart. The host lists a transcript by the time its file was last written, so each file gets it.
 */
const PAST_SESSIONS = [
  {
    id: "scenes-states-past-0001",
    prompt: "Warn me when a category goes over its monthly limit",
    reply: "I will read how expenses are stored first.",
    hoursAgo: 3,
  },
  {
    id: "scenes-states-past-0002",
    prompt: "Round the totals in the report to whole won",
    reply: "The report sums cents, so I will round when it prints.",
    hoursAgo: 26,
  },
  {
    id: "scenes-states-past-0003",
    prompt: "Why does the CSV import skip rows with a comma in the note?",
    reply: "The parser splits on every comma; I will look at it.",
    hoursAgo: 4 * 24,
  },
];

/** Claude Code's folder name for a working directory: every character outside [A-Za-z0-9] is `-`. */
const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");

/** Past Claude Code transcripts in the test home for `Import a past session…` to list. */
function writePastSession(): void {
  const dir = join(claudeDir, "projects", slug(workspace));
  mkdirSync(dir, { recursive: true });
  for (const past of PAST_SESSIONS) {
    const start = Date.now() - past.hoursAgo * 3_600_000;
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const lines = [
      {
        type: "user",
        uuid: `${past.id}-u1`,
        sessionId: past.id,
        timestamp: at(0),
        cwd: workspace,
        message: { role: "user", content: past.prompt },
      },
      {
        type: "assistant",
        uuid: `${past.id}-a1`,
        timestamp: at(2),
        message: {
          id: `msg_${past.id}`,
          model: "claude-sonnet-5-6",
          role: "assistant",
          content: [{ type: "text", text: past.reply }],
          usage: { input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 100 },
        },
      },
    ];
    const file = join(dir, `${past.id}.jsonl`);
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    const written = new Date(start + 2 * 60_000);
    utimesSync(file, written, written);
  }
}

/** Two more transcripts of this folder: one too long to count its prompts, one of no JSON at all. */
const HARD_SESSIONS = ["scenes-states-past-0004", "scenes-states-past-0005"].map((id) =>
  join(claudeDir, "projects", slug(workspace), `${id}.jsonl`),
);

function writeHardSessions(): void {
  const [long, broken] = HARD_SESSIONS;
  const line = (uuid: string, content: string) =>
    JSON.stringify({
      type: "user",
      uuid,
      sessionId: "scenes-states-past-0004",
      timestamp: new Date(Date.now() - 600_000).toISOString(),
      cwd: workspace,
      message: { role: "user", content },
    });
  // The host reads the first 256 KiB and the last 64 KiB of a transcript for the list.
  const lines = Array.from({ length: 400 }, (_, i) =>
    line(`hard-${i}`, `Part ${i} ${"x".repeat(1_000)}`),
  );
  const first = line(
    "hard-first",
    "Compare the totals of every month with the bank statement and list each expense that has no match",
  );
  writeFileSync(long!, [first, ...lines].join("\n") + "\n");
  writeFileSync(broken!, "This is not a transcript.\n");
}

const approval = new RealApproval();

let answer: (() => Promise<void>) | undefined;
let desktopCode: { code: string; fingerprint: string } | undefined;

const statusbarScenes: Scene[] = ["running", "approval", "risk", "following", "desktop"].map(
  (item, index) => ({
    name: `statusbar-${item}-tooltip`,
    views: ["session"],
    show: async (lemon) => {
      const state = windowFixture();
      state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
      state.sessions[3]!.host = "desktop";
      await freshWindow(lemon);
      await lemon.window.captureState(state);
      await vscode.commands.executeCommand("workbench.statusBar.focusFirst");
      // The isolated Git workbench contributes the remote indicator, branch and sync before LEMON.
      for (let i = 0; i < 3 + index; i++)
        await vscode.commands.executeCommand("workbench.statusBar.focusNext");
      await vscode.commands.executeCommand("workbench.action.showHover");
      await delay(500);
    },
    hide: async (lemon) => {
      await vscode.commands.executeCommand("workbench.statusBar.clearFocus");
      await lemon.window.captureState(null);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    },
  }),
);

/**
 * The side bar and the session window on the request the host holds: the APPROVALS view lists it
 * and the window shows its card.
 */
export async function showWaiting(lemon: LemonApi, look: Look): Promise<void> {
  await freshWindow(lemon);
  // The window shows the session the host really holds, the one whose request the APPROVALS
  // view lists (F6): the window's fixture beside the sidebar of
  // the host made the two screens disagree.
  const waiting = activeApprovals()?.pending[0];
  assert.ok(waiting, "the host holds the request");
  // Selecting the same session again keeps what the window read of it before the request: select
  // nothing first, so that the window reads the session anew.
  lemon.window.select(null);
  lemon.window.open({
    selection: { host: waiting.host, session: sessionOf(waiting) },
    focus: "approval",
  });
  await until("the window shows the card of the request", () => {
    void lemon.window.refresh();
    return lemon.window.state.selected?.approvals.some((a) => a.state === "pending")
      ? true
      : undefined;
  });
  // The rail says "Reading the project…" until the host has read the files of its fresh root.
  await until("the map of the project", () => {
    void lemon.window.refresh();
    return lemon.window.state.miniMap?.graph.nodes.length ? true : undefined;
  });
  await vscode.commands.executeCommand("workbench.view.extension.lemon");
  await until("the sidebar and the window laid out", () =>
    lemon.sessions.visible && lemon.mapView.last?.type === "state" ? true : undefined,
  );
  await lemon.window.painted();
  await untilTreesServed(visibleTrees(lemon), {}, look.language);
  const tree = activeApprovals();
  assert.ok(tree && tree.pending.length >= 1, "the APPROVALS view has the request");
  assertApprovalsAgree(lemon);
}

export const scenes: Scene[] = [
  {
    name: "notification-approval-toast",
    views: [],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await showToasts();
      // The toast of the approval is the only one on screen (F12).
      await vscode.commands.executeCommand("notifications.clearAll");
      answer = await approval.raise(COMMAND);
      // The toast comes after the host told the extension of the request, which takes seconds on a
      // busy computer; VS Code then slides it in.
      await until("the request that the toast names", () => {
        void lemon.window.refresh();
        return activeApprovals()?.pending.length ? true : undefined;
      });
      await delay(1500);
    },
    hide: async () => {
      await answer?.();
      answer = undefined;
      await hideToasts();
    },
  },
  {
    // sidebar-live with an approval the host stores (finding P1-8): the APPROVALS view lists it.
    name: "sidebar-approval-pending",
    views: ["session", "mapView"],
    show: async (lemon, look) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
      answer = await approval.raise(COMMAND);
      await showWaiting(lemon, look);
    },
    hide: async (lemon) => {
      await answer?.();
      answer = undefined;
      await lemon.window.captureState(null);
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
    },
  },
  {
    // The side bar of a project no agent has worked in: each view says so and what to do.
    name: "sidebar-no-session",
    views: ["mapView"],
    show: async (lemon, look) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("workbench.view.extension.lemon");
      await until("the sidebar laid out with the map of the project", () =>
        lemon.sessions.visible && lemon.mapView.last?.type === "state" ? true : undefined,
      );
      await untilTreesServed(visibleTrees(lemon), {}, look.language);
      assert.deepEqual(lemon.window.state.sessions, [], "the host has no session");
      // The side bar opens the session window with it the first time it shows.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await delay(500);
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
    },
  },
  {
    name: "import-session-tool",
    views: [],
    show: async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      void vscode.commands.executeCommand("lemon.importSession");
      await delay(1500);
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    },
  },
  {
    name: "import-session-list",
    views: [],
    show: async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      void vscode.commands.executeCommand("lemon.importSession");
      await delay(1500);
      // The first pick names the tool; the second lists its past sessions of this folder.
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await delay(2000);
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    },
  },
  {
    // A title that is cut, a session without its number of prompts, and the note on a transcript
    // LEMON could not read.
    name: "import-session-unread",
    views: [],
    show: async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      writeHardSessions();
      await showToasts();
      await vscode.commands.executeCommand("notifications.clearAll");
      void vscode.commands.executeCommand("lemon.importSession");
      await delay(1500);
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await delay(2000);
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await hideToasts();
      for (const file of HARD_SESSIONS) rmSync(file, { force: true });
    },
  },
  {
    name: "run-new-form-quickpick",
    views: [],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      // The window of a person's first run in each look: the first session of a look (session-declined)
      // ends the first run of the real one.
      await freshWindow(lemon);
      await lemon.window.captureState(windowFixture("first"));
      void vscode.commands.executeCommand("lemon.newRun");
      await delay(1500);
    },
    hide: async (lemon) => {
      await lemon.window.captureState(null);
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    },
  },
  {
    name: "sidebar-approval-actions",
    views: ["session", "mapView"],
    show: async (lemon, look) => {
      const sidebar = scenes.find((scene) => scene.name === "sidebar-approval-pending")!;
      await sidebar.show(lemon, look);
      await vscode.commands.executeCommand("lemon.approvals.focus");
      await vscode.commands.executeCommand("list.focusFirst");
      await delay(500);
    },
    hide: async (lemon) => {
      await scenes.find((scene) => scene.name === "sidebar-approval-pending")!.hide?.(lemon);
    },
  },
  ...choiceScenes(),
  ...nativeScenes(),
  ...statusbarScenes,
  {
    name: "remote-pair-desktop-code",
    views: [],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      if (!desktopCode) {
        const run = hostRunner(hostBinary);
        const laptop = join(root, "pair-code-scene-laptop");
        const desktop = join(root, "pair-code-scene-desktop");
        const client = await pairCode(run, laptop, "127.0.0.1");
        const accepted = await pairAdd(run, desktop, {
          name: "scene-laptop",
          code: client.code,
          expect: "client",
        });
        assert.ok(accepted.code);
        desktopCode = { code: accepted.code, fingerprint: accepted.fingerprint };
      }
      void showDesktopPairingCode(lemon.l10n, desktopCode.code, desktopCode.fingerprint);
      await delay(500);
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    },
  },
];

export const tests: [string, () => Promise<void>][] = [
  [
    "scenes of the states: approval toast, import quick pick, New Run form",
    async () => {
      assert.ok(hostBinary, "the debug host is known");
      await shootScenes(
        scenes,
        async (lemon) => {
          writePastSession();
          await folder(lemon);
          await approval.start();
        },
        { freshRoot: true },
      ).finally(() => approval.stop());
    },
  ],
];
