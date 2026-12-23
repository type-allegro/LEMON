// The session window in each look (docs/extension.md section 6.14, W15): its screens of section 1.4,
// in dark, light and high contrast, in English and in Korean. Each look starts on a host root of its
// own and plays its sessions again, which takes minutes: a suite of its own (tests/ext/vscode.mjs),
// so that neither it nor the tests of the real suite come near the limit of one VS Code run.
import * as assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as vscode from "vscode";
import { OVERLAY_NOW_MS } from "../../src/mapView";
import type { JournalEvent } from "../../src/shared/journal";
import type { MapViewState, SessionRow } from "../../src/shared/messages";
import { painted as lensesPainted } from "./confidence.test";
import { LIMITS_COMMAND, LIMITS_TASK, limitsStory, windowFixture } from "./expense";
import { askAgain, freshRoot, resetWorkspace } from "./hostRoot";
import { questionSession, retrySession } from "./scenes";
import { assertApprovalsAgree } from "./scenes-approval";
import {
  endDriven,
  requestsNow,
  shownRequest,
  standInScenario,
  startDriven,
  untilProcess,
} from "./session.test";
import {
  SHOT_LANGUAGES,
  THEME_KEYS,
  assertScreenShots,
  nativeTrees,
  setLanguage,
  setTheme,
  shotsFolder,
  shotsWanted,
  sizeWindow,
  visibleTrees,
  type Screen,
} from "./shots";
import {
  closeWindow,
  lemonApi,
  screenshot,
  treesAsked,
  untilTreesServed,
  waitFor,
} from "./window.test";

export const suite = "looks";

/** The screens of section 1.4 this suite saves; its last test checks them. */
export const SCREENS: readonly Screen[] = [
  { name: "session-live" },
  { name: "session-new-task" },
  { name: "start-first-run" },
  { name: "start-no-session" },
  { name: "sidebar-live" },
];

export const tests: [string, () => Promise<void>][] = [
  [
    "W15 saves the session window in dark, light and high contrast, in English and Korean",
    async () => {
      if (!shotsWanted()) return;
      const lemon = await lemonApi();
      const root = process.env.LEMON_TEST_WORKSPACE;
      assert.ok(root);
      await mkdir(shotsFolder, { recursive: true });
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("notifications.clearAll");
      await sizeWindow();
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
      const config = vscode.workspace.getConfiguration();
      const theme = config.inspect("workbench.colorTheme")?.globalValue;
      const language = config.inspect("lemon.language")?.globalValue;
      const live = windowFixture();
      const follow = config.inspect("lemon.follow.enabled")?.globalValue;
      const followed = join(root, "src", "commands", "add.ts");
      let driven: SessionRow | undefined;
      /** The request the driven session of the look waits with. */
      let request: string | undefined;
      /**
       * Ends the driven session of the look. The person refuses its request first and the agent ends
       * its turn: the stand-in reads no Stop while it waits for an answer, and the host then gives it
       * 5 s twice before it ends it.
       */
      const endLook = async () => {
        const row = driven;
        const approval = request;
        driven = undefined;
        request = undefined;
        if (!row) return;
        if (approval) {
          await lemon.service.client?.call("approval.decide", {
            approval,
            decision: "deny",
            change: `window-shots-deny-${approval}`,
          });
          await waitFor(
            "the turn over after the refusal",
            () =>
              lemon.window.state.sessions.find((item) => item.session.id === row.session.id)
                ?.session.state === "idle"
                ? true
                : undefined,
            15_000,
          ).catch(async (error: Error) => {
            throw new Error(`${error.message} ${await requestsNow(lemon, row)}`);
          });
        }
        await endDriven(lemon, row);
      };
      /**
       * Each look starts on a host root of its own (./hostRoot.ts) with the project as the fixture
       * committed it: the start screens have no session behind them, in the list, in the editor or
       * in git, and every look shows the same sessions, numbers and counts.
       */
      const stage = async (label: string) => {
        // The real state again, not the fixture of the shot before: the driven session ends there.
        await lemon.window.captureState(null);
        await endLook();
        await resetWorkspace();
        await freshRoot(lemon, label);
        lemon.window.open();
        await waitFor("session webview ready", () => (lemon.window.isReady ? true : undefined));
      };
      /**
       * The sessions of the look, recorded by the real host: one of a terminal that found and fixed
       * a failing test, one of Codex that answered a question, and the driven session of the
       * contract's fixture, which waits with the same request for the person (finding P1-8).
       */
      const play = async () => {
        await lemon.window.captureState(null);
        const hook = await retrySession(lemon, "window-shots-hook");
        await questionSession(lemon, "window-shots-codex");
        // Follow would open each file the session reads and edits beside the window while it is
        // photographed alone: it is on again once the session waits, and opens nothing by then.
        await config.update("lemon.follow.enabled", false, vscode.ConfigurationTarget.Global);
        standInScenario("claude", limitsStory(2_500));
        driven = await startDriven(lemon, LIMITS_TASK);
        const row = driven;
        await untilProcess(lemon, row.session.id, "running");
        lemon.window.select({ host: row.host, session: row.session.id });
        // One wait for each step the story tells, so that no limit covers two runs of npm: on a slow
        // computer npm alone takes 10 s.
        const told = (step: string, shown: (events: readonly JournalEvent[]) => boolean) =>
          waitFor(
            step,
            () => {
              const { selected } = lemon.window.state;
              return selected?.session.id === row.session.id && shown(selected.events)
                ? true
                : undefined;
            },
            20_000,
          );
        const tested = (passed: boolean) => (events: readonly JournalEvent[]) =>
          events.some(
            ({ detail }) =>
              detail.kind === "command" &&
              detail.command === "npm test" &&
              (passed ? detail.exitCode === 0 : detail.failed),
          );
        await told("the edit of the test", (events) =>
          events.some(
            ({ detail }) => detail.kind === "edit" && detail.path === "test/budget.test.ts",
          ),
        );
        await told("the tests that fail", tested(false));
        await told("the tests that pass once the cause is fixed", tested(true));
        // The window while the agent edits add.ts, as the host's records make it: the agent goes on,
        // so the state is kept for its shot.
        const editing = await waitFor(
          "EDITING NOW of the driven session",
          () => {
            const { selected } = lemon.window.state;
            const edit = selected?.session.id === row.session.id ? selected.editingNow : null;
            return edit?.now && edit.path === "src/commands/add.ts"
              ? structuredClone(lemon.window.state)
              : undefined;
          },
          20_000,
        );
        assert.match(editing.selected!.editingNow!.diff!, /^\+.*checkLimit/m);
        request = await shownRequest(lemon, row, LIMITS_COMMAND);
        // The same edit once the agent went on: EDITED, with its lines while the session runs.
        const edited = await waitFor("EDITED of the driven session", () => {
          const edit = lemon.window.state.selected?.editingNow;
          return edit && !edit.now ? edit : undefined;
        });
        assert.deepEqual(edited, { ...editing.selected!.editingNow, now: false });
        await config.update("lemon.follow.enabled", follow, vscode.ConfigurationTarget.Global);
        return { driven: row, hook, editing };
      };
      /** The real record of a session, painted. */
      const real = async (row: SessionRow) => {
        await lemon.window.captureState(null);
        lemon.window.select({ host: row.host, session: row.session.id });
        await waitFor(`${row.session.title} in the window`, () =>
          lemon.window.state.selected?.session.id === row.session.id ? true : undefined,
        );
        await lemon.window.painted();
      };
      try {
        for (const key of THEME_KEYS) {
          await setTheme(key);
          for (const lang of SHOT_LANGUAGES) {
            // What each tree had served before the switch: the sidebar shot below needs a root
            // served after it, in this language.
            const asked = treesAsked(nativeTrees(lemon));
            await setLanguage(lemon, lang);
            await stage(`window-${key}-${lang}`);
            await lemon.window.captureState(windowFixture("first"));
            await screenshot(`start-first-run-${key}-${lang}`, { mode: "newTask", language: lang });
            await lemon.window.captureState(windowFixture("empty"));
            await screenshot(`start-no-session-${key}-${lang}`, {
              mode: "newTask",
              language: lang,
            });
            const rows = await play();
            await real(rows.hook);
            await screenshot(`session-hook-${key}-${lang}`, { mode: "message", language: lang });
            await lemon.window.captureState(rows.editing);
            // The followed file opens beside it, first with the lenses VS Code cached from the look
            // before.
            const beside = await waitFor("the followed file beside the session window", () =>
              vscode.window.visibleTextEditors.find(
                ({ document }) => document.uri.fsPath === vscode.Uri.file(followed).fsPath,
              ),
            );
            await lensesPainted(beside.document, await askAgain(beside.document), lang);
            await screenshot(`session-editing-${key}-${lang}`, {
              mode: "message",
              language: lang,
            });
            await real(rows.driven);
            await screenshot(`session-driven-${key}-${lang}`, { mode: "message", language: lang });
            await lemon.window.captureState(live);
            await lemon.window.key("newTask");
            await screenshot(`session-new-task-${key}-${lang}`, {
              mode: "newTask",
              keyed: true,
              language: lang,
            });
            // Closing the panel gives the live screenshot a fresh message composer.
            await closeWindow();
            lemon.window.open();
            await waitFor("new session webview ready", () =>
              lemon.window.isReady ? true : undefined,
            );
            await lemon.window.captureState(live);
            await screenshot(`session-live-${key}-${lang}`, { mode: "message", language: lang });
            // Beside the sidebar the window shows what the host holds too, so that the list, the
            // card, the map, APPROVALS, CHANGES and DECISIONS are of one session (F6).
            await real(rows.driven);
            await vscode.commands.executeCommand("workbench.view.extension.lemon");
            // The followed file opens in the group beside the session window (section 6.8).
            const editor = await vscode.window.showTextDocument(vscode.Uri.file(followed), {
              viewColumn: vscode.ViewColumn.Two,
              preview: true,
            });
            const askedLenses = await askAgain(editor.document);
            // Native views send no rendered message: wait until the workbench reports the sidebar
            // shown and the editor beside the session window, then until each LEMON tree on screen
            // served its root and the editor its lenses in this language (VS Code draws what it
            // cached from the earlier shot until it is given new ones), then for two frames the
            // session window painted after that.
            await waitFor("the sidebar and the editor laid out", () =>
              lemon.sessions.visible &&
              lemon.window.viewColumn === vscode.ViewColumn.One &&
              vscode.window.activeTextEditor?.document.uri.fsPath ===
                vscode.Uri.file(followed).fsPath &&
              lemon.mapView.last?.type === "state"
                ? true
                : undefined,
            );
            await untilTreesServed(visibleTrees(lemon), asked, lang);
            await lensesPainted(editor.document, askedLenses, lang);
            // The map of the sidebar rings what was edited or read in the last 10 s (section 12.7):
            // over by now in most looks, and in each look before its shot.
            await waitFor(
              "the rings of the last edit gone from the sidebar's map",
              () => {
                const last = lemon.mapView.last;
                if (last?.type !== "state") return undefined;
                const { overlays } = last.state as MapViewState;
                return overlays?.editing.length === 0 && overlays.reading.length === 0
                  ? true
                  : undefined;
              },
              OVERLAY_NOW_MS + 5_000,
            );
            await lemon.window.painted();
            // Fails when the APPROVALS view and the card disagree, as the frame would show.
            assertApprovalsAgree(lemon);
            await screenshot(`sidebar-live-${key}-${lang}`, {
              mode: "message",
              language: lang,
              views: ["session", "mapView"],
            });
            await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
            await vscode.commands.executeCommand("workbench.action.joinAllGroups");
            await vscode.commands.executeCommand("workbench.action.closeSidebar");
            lemon.window.open();
            // The window alone has the room for the whole row of the edit above the card: EDITED.
            await lemon.window.painted();
            await screenshot(`session-edited-${key}-${lang}`, { mode: "message", language: lang });
          }
        }
      } finally {
        await lemon.window.captureState(null);
        await endLook();
        await resetWorkspace();
        await config.update("lemon.follow.enabled", follow, vscode.ConfigurationTarget.Global);
        await config.update("lemon.language", language, vscode.ConfigurationTarget.Global);
        await config.update("workbench.colorTheme", theme, vscode.ConfigurationTarget.Global);
      }
    },
  ],
  [
    "W15 after the looks: each of their screens has shots of this run in dark, light and hc, in English and Korean, and no shot of this run has an audit finding",
    async () => {
      if (!shotsWanted()) return;
      assertScreenShots(SCREENS);
    },
  ],
];
