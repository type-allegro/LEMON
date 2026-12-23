import { execFile } from "node:child_process";
import * as assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { activeChangesPanels } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import { windowFixture } from "./expense";
import { freshRoot, resetWorkspace } from "./hostRoot";
import { exitCodeShell } from "./terminal.test";
import {
  assertScreenShots,
  capture,
  shotsWanted,
  type LemonView,
  type Screen,
  type ServedTrees,
  type ShotLanguage,
} from "./shots";

export const suite = "real";
const exec = promisify(execFile);
const extensionId = "type-allegro.lemon-vscode";

/**
 * The screens of docs/extension.md section 1.4 (docs/design/beta/png) that the real suite saves. W15
 * fails after the run when one of them has no shot of this run in every theme and both languages. A
 * screen with `pendingFrom` comes with that slice and is checked once it lands. The screens of the
 * session window itself are saved by the looks suite (looks.test.ts) and the run-* screens by the
 * runs suite (run.test.ts); both check theirs the same way.
 */
export const SCREENS: readonly Screen[] = [
  { name: "map-modules" }, // map.test.ts
  { name: "map-files" }, // map.test.ts
  { name: "map-clusters" }, // map.test.ts
  { name: "changes-episode" }, // changes.test.ts
  { name: "changes-session" }, // changes.test.ts
  { name: "changes-run" }, // changes.test.ts
  { name: "impact-symbol" }, // changes.test.ts
  { name: "revert-preview" }, // revert.test.ts
  { name: "revert-refused" }, // revert.test.ts
  { name: "remote-connected" },
  { name: "remote-reconnecting" },
];

export async function lemonApi(): Promise<LemonApi> {
  const extension = vscode.extensions.getExtension<LemonApi>(extensionId);
  assert.ok(extension);
  return extension.isActive ? extension.exports : extension.activate();
}

export async function waitFor<T>(
  label: string,
  get: () => T | undefined,
  timeout = 8000,
): Promise<T> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = get();
    if (value !== undefined) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

export { nativeTrees, visibleTrees, type ServedTrees } from "./shots";

/** The seq each tree had served, taken before the language changes. */
export const treesAsked = (trees: ServedTrees): Record<string, number> =>
  Object.fromEntries(Object.entries(trees).map(([name, tree]) => [name, tree.served?.seq ?? 0]));

/**
 * Waits until every tree served its root, after `asked` was taken, in `language`. VS Code asks a
 * tree for its root again when the tree fires a change, and a hidden tree only when it shows; the
 * rows on screen are the ones the provider returned for the root, so a screenshot taken before that
 * shows the other language (the Decisions tree stayed English in the Korean sidebar shots). A tree
 * that never serves fails here with what each tree served last.
 */
export async function untilTreesServed(
  trees: ServedTrees,
  asked: Record<string, number>,
  language: "en" | "ko",
  timeout = 8000,
): Promise<void> {
  const waiting = () =>
    Object.entries(trees)
      .filter(
        ([name, tree]) =>
          !(
            tree.served &&
            tree.served.seq > (asked[name] ?? 0) &&
            tree.served.language === language
          ),
      )
      .map(([name]) => name);
  try {
    await waitFor(
      `the visible LEMON trees to serve their root in ${language}`,
      () => (waiting().length === 0 ? true : undefined),
      timeout,
    );
  } catch (error) {
    const last = Object.fromEntries(Object.entries(trees).map(([name, t]) => [name, t.served]));
    throw new Error(
      `${(error as Error).message} Not served in ${language}: ${waiting().join(", ")}; asked ${JSON.stringify(asked)}, last served ${JSON.stringify(last)}.`,
    );
  }
}

const webviewTabs = (viewType: string) =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputWebview &&
        (viewType.endsWith(".")
          ? tab.input.viewType.includes(viewType)
          : tab.input.viewType.endsWith(viewType)),
    );
const sessionTabs = () => webviewTabs("lemon.session");

export async function closeWindow() {
  const lemon = await lemonApi();
  lemon.window.close();
  await waitFor("session tab disposal", () =>
    !lemon.window.isOpen && sessionTabs().length === 0 ? true : undefined,
  );
}

async function selectedPrevious(lemon: LemonApi) {
  const row = await waitFor("a recorded session", () => lemon.window.state.sessions[0]);
  lemon.window.open({ selection: { host: row.host, session: row.session.id } });
  return waitFor("the recorded session window", () =>
    lemon.window.state.selected?.session.id === row.session.id
      ? lemon.window.state.selected
      : undefined,
  );
}

async function windowId(): Promise<string> {
  const { stdout } = await exec("xdotool", ["search", "--onlyvisible", "--class", "code"]);
  const id = stdout.trim().split("\n").at(-1);
  assert.ok(id, "a visible VS Code X11 window");
  return id;
}

/**
 * Saves the VS Code window once the session window acknowledged its newest frame (section 5.5):
 * the page sends the acknowledgement after the browser composited the frame. `mode` is the
 * composer mode the screen must show; the acknowledged frame names the mode it painted, so a
 * screenshot of another screen fails here. `keyed` says a `key` drove the screen: the
 * acknowledgement the screenshot waited for must be newer than the one that proved the key.
 * `views` are the LEMON webviews the screen shows (./shots.ts `capture` audits them).
 */
export async function screenshot(
  name: string,
  {
    frame = true,
    mode,
    keyed = false,
    language,
    views = ["session"],
  }: {
    frame?: boolean;
    mode?: "message" | "newTask";
    keyed?: boolean;
    language: ShotLanguage;
    views?: LemonView[];
  },
) {
  assert.ok(shotsWanted());
  if (frame) {
    const { window } = await lemonApi();
    const acknowledgement = await window.painted();
    if (keyed) {
      assert.ok(
        acknowledgement > window.keyAcknowledgement,
        `${name}: the screenshot waited for acknowledgement ${acknowledgement}, not one after the key's ${window.keyAcknowledgement}`,
      );
    }
    if (mode) assert.equal(window.paintedMode, mode, `${name} shows the ${mode} screen`);
  }
  await capture(await lemonApi(), name, { views, language });
}

export const tests: [string, () => Promise<void>][] = [
  [
    "W1 opens automatically once on a fresh profile",
    async () => {
      const lemon = await lemonApi();
      assert.ok(lemon.window.openedForFirstRun);
      await closeWindow();
      await lemon.window.revealFirstRun();
      assert.equal(sessionTabs().length, 0);
    },
  ],
  [
    "W2 the window, Project Map and Changes tabs are restored by their serializers on the same targets",
    async () => {
      const lemon = await lemonApi();
      const previous = await selectedPrevious(lemon);
      const workspace = previous.session.workspace;
      assert.ok(lemon.map.open({ workspace }), "the Project Map tab opens");
      const scope = { session: previous.session.id };
      await vscode.commands.executeCommand("lemon.openChanges", {
        host: previous.host,
        workspace,
        scope,
      });
      await waitFor("the three LEMON tabs", () =>
        webviewTabs("lemon.session").length === 1 &&
        webviewTabs("lemon.mapPanel").length === 1 &&
        webviewTabs("lemon.changes").length === 1
          ? true
          : undefined,
      );
      // A reload disposes every panel; VS Code then hands each serializer a new panel and the
      // state its webview saved.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await waitFor("every LEMON tab closed", () =>
        !lemon.window.isOpen && !lemon.map.has(workspace) && webviewTabs("lemon.").length === 0
          ? true
          : undefined,
      );
      lemon.window.select(null);
      const changes = activeChangesPanels();
      assert.ok(changes, "the Changes tabs are registered");
      const panel = (viewType: string, title: string) =>
        vscode.window.createWebviewPanel(viewType, title, vscode.ViewColumn.One, {
          enableScripts: true,
        });
      // Each tab is restored in turn: VS Code loads a webview only while its tab is visible.
      await lemon.window.serializer.deserializeWebviewPanel(panel("lemon.session", "LEMON"), {
        selected: { host: previous.host, session: previous.session.id },
        mode: "message",
        filters: { text: "", tool: "", host: "", state: "", workspace: "" },
        collapsed: [],
      });
      await waitFor("the restored session window on its session", () =>
        lemon.window.isReady && lemon.window.state.selected?.session.id === previous.session.id
          ? true
          : undefined,
      );
      await lemon.window.painted();
      lemon.map.adopt(panel("lemon.mapPanel", "Project Map"), workspace);
      await waitFor("the restored Project Map on its workspace", () =>
        lemon.map.lastMessage(workspace)?.type === "state" ? true : undefined,
      );
      await changes.serializer().deserializeWebviewPanel(panel("lemon.changes", "Changes"), {
        host: previous.host,
        workspace,
        scope,
      });
      const restored = await waitFor("the restored Changes tab on its scope", () => {
        const state = changes.lastState();
        return state?.workspace === workspace ? state : undefined;
      });
      assert.deepEqual(restored.scope, scope);
      assert.equal(webviewTabs("lemon.session").length, 1);
      assert.equal(webviewTabs("lemon.mapPanel").length, 1);
      assert.equal(webviewTabs("lemon.changes").length, 1);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    },
  ],
  [
    "W3 container, status-bar command, palette command and global key open one window",
    async () => {
      const lemon = await lemonApi();
      await closeWindow();
      const alreadyOpened = lemon.window.openedFromActivity;
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
      await vscode.commands.executeCommand("workbench.view.extension.lemon");
      if (alreadyOpened) {
        await delay(200);
        assert.equal(sessionTabs().length, 0);
      } else {
        await waitFor("container to open the window", () => sessionTabs()[0]);
        assert.ok(lemon.window.openedFromActivity);
      }
      await closeWindow();
      const row = lemon.window.state.sessions[0];
      assert.ok(row);
      await vscode.commands.executeCommand("lemon.openSessionWindow", {
        selection: { session: row.session.id, host: row.host },
      });
      await waitFor("status bar target", () => sessionTabs()[0]);
      await closeWindow();
      await vscode.commands.executeCommand("lemon.openSessionWindow");
      await waitFor("palette target", () => sessionTabs()[0]);
      if (process.platform === "linux") {
        await closeWindow();
        const id = await windowId();
        await exec("xdotool", ["windowfocus", id]);
        await exec("xdotool", ["key", "--window", id, "ctrl+alt+l"]);
        await waitFor("Ctrl+Alt+L", () => sessionTabs()[0]);
      }
      assert.equal(sessionTabs().length, 1);
    },
  ],
  [
    "W4 the auxiliary session editor keeps receiving state",
    async () => {
      const commands = await vscode.commands.getCommands(true);
      if (!commands.includes("workbench.action.moveEditorToNewWindow")) return;
      const lemon = await lemonApi();
      await selectedPrevious(lemon);
      await vscode.commands.executeCommand("lemon.openSessionWindowInNewWindow");
      await lemon.window.refresh();
      assert.equal(lemon.window.last?.type, "state");
      assert.ok(lemon.window.isOpen);
      await closeWindow();
    },
  ],
  [
    "W19 declares all five walkthrough steps in English and Korean with command completion events",
    async () => {
      const extension = vscode.extensions.getExtension(extensionId);
      assert.ok(extension);
      const walkthrough = extension.packageJSON.contributes.walkthroughs.find(
        (item: { id: string }) => item.id === "lemon.getStarted",
      );
      assert.ok(walkthrough);
      const commands = [
        "lemon.connectAgent",
        "lemon.openSessionWindow",
        "lemon.newTask",
        "lemon.openMap",
        "lemon.pairDesktop",
      ];
      assert.deepEqual(
        walkthrough.steps.flatMap((step: { completionEvents: string[] }) => step.completionEvents),
        commands.map((command) => `onCommand:${command}`),
      );
      const catalogs = await Promise.all(
        ["package.nls.json", "package.nls.ko.json"].map(
          async (name) =>
            JSON.parse(await readFile(join(extension.extensionPath, name), "utf8")) as Record<
              string,
              string
            >,
        ),
      );
      for (const [index, step] of walkthrough.steps.entries()) {
        for (const theme of ["dark", "light", "hc"]) {
          assert.ok(step.media.image[theme].endsWith(`-${theme}.png`));
          await readFile(join(extension.extensionPath, step.media.image[theme]));
        }
        const name = String(step.id).split(".").at(-1);
        for (const catalog of catalogs) {
          assert.ok(catalog[`walkthrough.${name}.title`]);
          assert.ok(catalog[`walkthrough.${name}.alt`]);
          assert.ok(
            catalog[`walkthrough.${name}.description`]?.includes(`(command:${commands[index]})`),
          );
        }
      }
      const korean = catalogs[1];
      assert.equal(korean?.["walkthrough.title"], "LEMON 시작하기");
      assert.deepEqual(
        [
          korean?.["walkthrough.connect.title"],
          korean?.["walkthrough.window.title"],
          korean?.["walkthrough.task.title"],
          korean?.["walkthrough.map.title"],
          korean?.["walkthrough.desktop.title"],
        ],
        [
          "에이전트 연결하기",
          "세션 창 열기",
          "작업 시작하기",
          "코드 흐름 보기",
          "데스크톱 작업 보기",
        ],
      );
      for (const key of Object.keys(korean ?? {}).filter((item) =>
        item.startsWith("walkthrough."),
      )) {
        assert.match(korean?.[key] ?? "", /[가-힣]/, key);
      }
      await vscode.commands.executeCommand(
        "workbench.action.openWalkthrough",
        `${extensionId}#lemon.getStarted`,
        false,
      );
      for (const command of commands) {
        let done = false;
        // A step's button runs its command through the workbench's command service, which is
        // what marks the step done; a command the extension host runs itself never reaches it.
        const execution = Promise.resolve(
          vscode.commands.executeCommand("runCommands", { commands: [command] }),
        ).finally(() => {
          done = true;
        });
        // Connect an Agent waits in its quick pick: closed as soon as it is open.
        while (command === "lemon.connectAgent" && !done) {
          await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
          await Promise.race([execution, delay(50)]);
        }
        await execution;
      }
      // Each step completes on its command (onCommand:). VS Code keeps the progress in its own
      // storage, so the screenshot shows the five steps marked done.
      if (shotsWanted()) {
        const lemon = await lemonApi();
        // The window beside the walkthrough shows only what the walkthrough's commands made: a
        // host root of its own (./hostRoot.ts), not the sessions of the tests before.
        await resetWorkspace();
        await freshRoot(lemon, "walkthrough-done");
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        lemon.window.open();
        await waitFor("session webview ready", () => (lemon.window.isReady ? true : undefined));
        await vscode.commands.executeCommand(
          "workbench.action.openWalkthrough",
          `${extensionId}#lemon.getStarted`,
          true,
        );
        // The walkthrough opens beside the window without taking focus; its tab has no API input.
        const beside = () =>
          vscode.window.tabGroups.all.find((group) => group.viewColumn === vscode.ViewColumn.Two);
        await waitFor("the walkthrough beside the session window", () =>
          lemon.window.viewColumn === vscode.ViewColumn.One &&
          beside()?.tabs.length === 1 &&
          beside()?.activeTab?.input === undefined
            ? true
            : undefined,
        );
        // The first step is done: the window names the agents that were connected, which this
        // computer of the test has not.
        try {
          await lemon.window.captureState(windowFixture("empty"));
          await lemon.window.painted();
          await screenshot("walkthrough-done-en", { language: "en" });
        } finally {
          await lemon.window.captureState(null);
        }
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
  [
    "TC7 in the session window: a terminal command that exits 3 shows in the person session's timeline within 3 s",
    async () => {
      const lemon = await lemonApi();
      // The person session's timeline holds only this test's command, and the list only the
      // sessions it made: a host root of its own (./hostRoot.ts).
      if (shotsWanted()) {
        await resetWorkspace();
        await freshRoot(lemon, "terminal");
      }
      const folder = vscode.workspace.workspaceFolders?.[0];
      assert.ok(folder, "a workspace folder");
      // The window starts as the only editor, as after W19 with shots: without them W19 leaves the
      // walkthrough and the Project Map in the window's group, and either can come to the front.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      lemon.window.open();
      await waitFor("session webview ready", () => (lemon.window.isReady ? true : undefined));
      const terminal = vscode.window.createTerminal({
        cwd: folder.uri.fsPath,
        ...exitCodeShell(),
      });
      // A command of its own, not the one terminal.test.ts ran (without screenshots both run in the
      // same person session): two runs of one command are two identical rows (F3).
      const command = `node -e "console.log('Food is over its monthly limit'); process.exit(3)"`;
      let exitCode: number | undefined;
      const ended = vscode.window.onDidEndTerminalShellExecution((event) => {
        if (
          event.terminal === terminal &&
          event.execution.commandLine.value.includes("process.exit(3)")
        )
          exitCode = event.exitCode;
      });
      try {
        terminal.show(true);
        const integration = await waitFor(
          "terminal shell integration",
          () => terminal.shellIntegration,
          15_000,
        );
        const started = Date.now();
        integration.executeCommand(command);
        assert.equal(await waitFor("the command to end", () => exitCode, 15_000), 3);
        // Section 4.15 TC7: within 3 s of the command's end its row is in the window's timeline.
        const deadline = Date.now() + 3000;
        const left = () => Math.max(0, deadline - Date.now());
        const found = await waitFor(
          "the command event with exit 3 in its person session",
          () => {
            for (const state of lemon.service.stateList()) {
              const event = state.events.find(
                (item) =>
                  item.actor === "person" &&
                  item.at >= started - 1000 &&
                  item.detail.kind === "command" &&
                  item.detail.exitCode === 3 &&
                  item.detail.command.includes("process.exit(3)"),
              );
              const session =
                event &&
                [...state.sessions.values()].find(
                  (item) => item.actor === "person" && item.id === event.session,
                );
              if (event && session) return { event, session };
            }
            return undefined;
          },
          left(),
        );
        // The person session is no list row (section 6.3); selecting it shows it all the same.
        lemon.window.open({ selection: { host: "local", session: found.session.id } });
        const selected = await waitFor(
          "the exit 3 row in the person session's timeline",
          () => {
            const current = lemon.window.state.selected;
            return current?.session.id === found.session.id &&
              current.events.some((item) => item.seq === found.event.seq)
              ? current
              : undefined;
          },
          left(),
        );
        // A hidden webview runs no animation frames, so its page never acknowledges a paint: the
        // reveal of the selection has taken effect before painted() asks.
        await waitFor("the session window on screen", () => lemon.window.viewColumn);
        await lemon.window.painted();
        assert.equal(selected.session.actor, "person");
        assert.match(
          selected.events.find((item) => item.seq === found.event.seq)?.summary ?? "",
          /\(exit 3\)/,
        );
        assert.equal(lemon.window.state.composer.mode, "newTask");
        if (shotsWanted()) {
          await waitFor("the map of the project", () =>
            lemon.window.state.miniMap?.graph?.nodes.length ? true : undefined,
          );
          // The timeline opens at its newest row (section 6.4): the TC7 row is in view.
          await screenshot("session-terminal-dark-en", { mode: "message", language: "en" });
        }
      } finally {
        ended.dispose();
        terminal.dispose();
      }
    },
  ],
  [
    "W15 after the run: each screen of section 1.4 has shots of this run in dark, light and hc, in English and Korean, and no shot of this run has an audit finding",
    async () => {
      if (!shotsWanted()) return;
      // The suites run in the order of their file names (./index.ts): this one runs last, so the
      // shots of every suite are written by now.
      const files = readdirSync(__dirname)
        .filter((name) => name.endsWith(".test.js"))
        .sort();
      assert.equal(files.at(-1), "window.test.js", `the summary runs last: ${files.join(", ")}`);
      assertScreenShots(SCREENS);
    },
  ],
];
