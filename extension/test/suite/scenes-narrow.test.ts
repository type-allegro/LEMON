// Scenes of the narrowest places a person can give LEMON (docs/extension.md sections 6.4, 6.7 and
// 27.1): a row of APPROVALS in the narrowest side bar, without and with its inline buttons, and the
// approval card of a command of 200 characters in the narrowest editor. A run of its own: VS Code
// changes the width of the side bar in steps of 60 px and stops at its least, so no later scene
// could have the width back it had before. The data of the side bar is the real host's, with the
// stand-in agent of ./scenes-approval.ts.
import * as assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import type { SessionWindowState } from "../../src/shared/messages";
import { foldersReady, windowFixture } from "./expense";
import { RealApproval } from "./scenes-approval";
import {
  atNewestRow,
  folder,
  freshWindow,
  lemonApi,
  narrowTo,
  shootScenes,
  wide,
  type Look,
  type Scene,
} from "./scenes";
import { showWaiting } from "./scenes-states.test";
import {
  SHOT_LANGUAGES,
  currentLook,
  restoreLook,
  setLanguage,
  shotsWanted,
  sizeWindow,
} from "./shots";
import { auditWebviews, clickIn, inputIn, measureIn, revealIn } from "./webviews";

export const suite = "scenes-narrow";

const COMMAND = "npm install date-fns@4";
/** 201 characters, one plain command as an agent writes it. */
const LONG_COMMAND =
  "npm install --save-dev typescript@6 eslint@10 prettier@4 vitest@5 @types/node@24 " +
  "@vitest/coverage-v8@5 eslint-config-prettier@11 eslint-plugin-import@3 typescript-eslint@9 " +
  "husky@10 lint-staged@17 tsx@5";
/** The least VS Code gives a side bar is 170 px, and an editor 220 px. */
const NARROWEST_SIDEBAR = 180;
const NARROWEST_EDITOR = 240;

const approval = new RealApproval();
let answer: (() => Promise<void>) | undefined;

/** The width of the side bar, as LEMON's map in it measures itself. */
async function sidebarWidth(lemon: LemonApi): Promise<number> {
  const answers = await auditWebviews(lemon, ["mapView"], "narrowest-sidebar");
  const map = answers.find((page) => page.view === "mapView");
  assert.ok(map, "the map of the side bar measures itself");
  return map.width;
}

/**
 * Makes the side bar narrower until VS Code stops. Its commands change the part that has the focus,
 * which the window's page takes: the editor grows, and the side bar gives way down to its least.
 */
async function narrowSidebar(lemon: LemonApi): Promise<void> {
  for (let before = Infinity, now = await sidebarWidth(lemon); now < before;) {
    before = now;
    await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
    await vscode.commands.executeCommand("workbench.action.increaseViewWidth");
    // The page learns its new width with the next layout of the workbench.
    await delay(500);
    now = await sidebarWidth(lemon);
  }
  const width = await sidebarWidth(lemon);
  assert.ok(width <= NARROWEST_SIDEBAR, `the side bar is still ${width} px wide`);
}

async function requestInSidebar(lemon: LemonApi, look: Look): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  answer = await approval.raise(COMMAND);
  await showWaiting(lemon, look);
  // Opens LEMON's side bar, which the window closed for the scene before.
  await vscode.commands.executeCommand("lemon.approvals.focus");
  await narrowSidebar(lemon);
  // Below 200 px the map draws no names (P6), and nothing works in the fresh host that its caption
  // could tell: a page without a word, which no frame may show. The rows are what the scene is of.
  await vscode.commands.executeCommand("lemon.map.removeView");
  await delay(500);
}

async function closeSidebar(lemon: LemonApi): Promise<void> {
  await answer?.();
  answer = undefined;
  await lemon.window.captureState(null);
  // Shows the map again, which the scene took away.
  await vscode.commands.executeCommand("lemon.map.focus");
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
}

/** The window's fixture, its request for a command of 200 characters, its session ten days old. */
function longRequest(): SessionWindowState {
  const state = longHeader(false);
  const selected = state.selected!;
  selected.approvals = selected.approvals.map((request) => ({
    ...request,
    title: {
      code: "approval.title.run",
      args: { command: LONG_COMMAND },
      text: `Run ${LONG_COMMAND}`,
    },
    detail: { ...request.detail, command: LONG_COMMAND },
  }));
  return state;
}

/** The longest form of the time: hours and two digits of minutes, for as long as a check runs. */
const LONG_AGO = (240 * 60 + 40) * 60_000;

/** A session that waits for an approval and began ten days ago, here or on a desktop that is away. */
function longHeader(away: boolean): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  selected.session = { ...selected.session, started: state.now - LONG_AGO };
  if (!away) return state;
  const local = state.workspaces[0]!.workspace;
  state.hosts.push({
    ...state.hosts[0]!,
    id: "desktop",
    label: "desktop",
    state: "lost",
  });
  state.workspaces.push({
    host: "desktop",
    workspace: { ...local, root: "/home/ada/code/expense-cli" },
  });
  selected.host = "desktop";
  selected.today = { host: "desktop", costUsd: 12.05 };
  return state;
}

/** One name without a place to break it, as a script of a project has it. */
const UNBROKEN =
  "./tools/check-the-synthetic-ledger-against-every-exported-statement-of-the-year.sh";

/** A step whose words do not name the long command it ran, then the edit under way when `editing`. */
function longCommand(editing: boolean): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  const ran = selected.events.find(({ detail }) => detail.kind === "command")!;
  const cause = selected.steps.find(({ kind }) => kind === "cause")!;
  const args = { command: UNBROKEN, exit: 1, count: 2 };
  state.selected = {
    ...selected,
    approvals: [],
    editingNow: editing ? selected.editingNow : null,
    events: [
      ...selected.events,
      {
        ...ran,
        id: 60,
        seq: 60,
        step: cause.id,
        summary: `Ran ${UNBROKEN} (exit 1)`,
        summaryCode: { ...ran.summaryCode!, args },
        detail: { ...ran.detail, command: UNBROKEN } as typeof ran.detail,
      },
    ],
    steps: selected.steps
      .filter(({ id }) => id <= cause.id)
      .map((step) => (step.id === cause.id ? { ...step, events: [60] } : step)),
  };
  return state;
}

/** A connected desktop with two projects of one name, and no session of it selected. */
function twoProjects(): SessionWindowState {
  const state = windowFixture();
  const local = state.workspaces[0]!.workspace;
  state.selected = { ...state.selected!, approvals: [] };
  state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop" });
  for (const [id, root] of [
    ["dw-1", "/home/ada/code/expense-cli"],
    ["dw-2", "/home/ada/customers/northwind/expense-cli"],
  ] as const)
    state.workspaces.push({ host: "desktop", workspace: { ...local, id, root } });
  return foldersReady(state);
}

/** `New task` on desktop with a text, in an editor that narrow; `folder` is chosen when given. */
async function taskOnDesktop(
  lemon: LemonApi,
  look: Look,
  [share, width]: readonly [number, number],
  folder?: string,
): Promise<void> {
  await freshWindow(lemon);
  await narrowTo(lemon, "session", share, width);
  await lemon.window.captureState(twoProjects());
  await lemon.window.painted();
  const choose = async (label: string, value: string) => {
    await inputIn(lemon, "session", `.session-composer select[aria-label="${label}"]`, value);
    await delay(300);
  };
  const korean = look.language === "ko";
  await clickIn(lemon, "session", '.session-segments button[role="radio"]:nth-child(2)');
  await delay(300);
  await inputIn(
    lemon,
    "session",
    ".session-composer textarea",
    korean ? "월별 합계를 추가하세요." : "Add a monthly total.",
  );
  await choose(korean ? "호스트" : "Host", "desktop");
  if (folder) await choose(korean ? "폴더" : "Folder", folder);
}

/** The New Run form that Isolated Run opened with one folder, in which the other one is chosen. */
async function runOnDesktop(
  lemon: LemonApi,
  look: Look,
  size: readonly [number, number],
): Promise<void> {
  await taskOnDesktop(lemon, look, size, "dw-1");
  await clickIn(lemon, "session", ".session-segments button:has(.codicon-git-branch)");
  await delay(300);
  await clickIn(lemon, "session", ".session-composer-end button.session-primary");
  await delay(300);
  await inputIn(lemon, "session", ".rn-form-row label:last-of-type select", "dw-2");
  await delay(300);
}

const closeEditor = async (lemon: LemonApi): Promise<void> => {
  await lemon.window.captureState(null);
  await wide();
};

async function timelineOf(
  lemon: LemonApi,
  state: SessionWindowState,
  share: number,
  width: number,
): Promise<void> {
  await freshWindow(lemon);
  await narrowTo(lemon, "session", share, width);
  await lemon.window.captureState(state);
  await lemon.window.painted();
  await atNewestRow(lemon);
}

/** The widest and the narrowest page of the check: 220 px is the least VS Code gives an editor. */
const WIDEST = 420;
const LEAST = 220;

const HEADER = {
  state: ".session-live-title .session-state-chip",
  time: ".session-meta-elapsed .session-meta-text",
  line: ".session-live-meta",
  page: ".session-main",
};

/** Lays the editor of the LEMON page out `width` px wide; `total` is the width of both editors. */
async function editorOf(width: number, total: number): Promise<void> {
  await vscode.commands.executeCommand("vscode.setEditorLayout", {
    orientation: 0,
    groups: [{ size: width }, { size: total - width }],
  });
}

/**
 * What the header cuts at any width from WIDEST to LEAST, one pixel after the other: one line for
 * each part with the widths it is cut at. VS Code lays the page out at each width, and the page
 * measures itself.
 */
async function cutsOf(lemon: LemonApi, what: string): Promise<string[]> {
  const cuts = new Map<string, number[]>();
  const total = vscode.window.tabGroups.all.length === 2 ? await bothEditors(lemon) : 0;
  assert.ok(total > WIDEST, `${what}: two editors, ${total} px wide`);
  for (let width = WIDEST; width >= LEAST; width--) {
    let page = await measureIn(lemon, "session", Object.values(HEADER));
    const until = Date.now() + 8000;
    for (let ask = width; page.width !== width; ask += Math.sign(width - page.width)) {
      assert.ok(Date.now() < until, `${what}: VS Code gives ${page.width} px, not ${width}`);
      await editorOf(ask, total);
      page = await measureIn(lemon, "session", Object.values(HEADER));
    }
    const [state, time, line, main] = page.parts;
    const note = (part: string, bad: boolean) => {
      if (bad) cuts.set(part, [...(cuts.get(part) ?? []), width]);
    };
    // Half a pixel of rounding cuts nothing.
    note(`the state "${state?.text}"`, !state || state.cut > 0.5 || state.over > 1);
    note(`the time "${time?.text}"`, !time || time.cut > 0.5 || time.over > 1);
    note("the meta line", !line || line.over > 1);
    note("the page, which scrolls sideways", !main || main.over > 1);
  }
  return [...cuts].map(
    ([part, widths]) =>
      `${what}: ${part} is cut at ${widths.length} widths, ${widths.at(-1)} to ${widths[0]} px`,
  );
}

/** The width of the two editors together: that of the page when it has half of it, twice. */
async function bothEditors(lemon: LemonApi): Promise<number> {
  await editorOf(1, 2);
  await delay(300);
  return 2 * (await measureIn(lemon, "session", [])).width;
}

export const scenes: Scene[] = [
  {
    // The row as it waits: how long, then as much of the command as fits.
    name: "sidebar-narrowest",
    views: ["session"],
    show: requestInSidebar,
    hide: closeSidebar,
  },
  {
    // The row a person stands on: its inline Approve and Deny take their room from its end.
    name: "sidebar-narrowest-actions",
    views: ["session"],
    show: async (lemon, look) => {
      await requestInSidebar(lemon, look);
      await vscode.commands.executeCommand("lemon.approvals.focus");
      await vscode.commands.executeCommand("list.focusFirst");
      await delay(500);
    },
    hide: closeSidebar,
  },
  {
    // The card's heading has the row to itself and breaks inside the command; nothing is cut, nor
    // the longest time in the header.
    name: "approval-narrowest-command",
    views: ["session"],
    show: async (lemon) => {
      await freshWindow(lemon);
      await narrowTo(lemon, "session", 0.1, NARROWEST_EDITOR);
      await lemon.window.captureState(longRequest());
      await lemon.window.painted();
    },
    hide: closeEditor,
  },
  {
    // The command of the step ends in `…`, and the edit card fits: its code lines alone scroll
    // sideways, inside their own box. The timeline is three lines high here: the audit reads it all.
    name: "timeline-narrowest",
    views: ["session"],
    show: (lemon) => timelineOf(lemon, longCommand(true), 0.1, NARROWEST_EDITOR),
    hide: closeEditor,
  },
  {
    // The edit card in an editor of 420 px, whose timeline has room for it.
    name: "timeline-narrow-edit",
    views: ["session"],
    show: (lemon) => timelineOf(lemon, longCommand(true), 0.28, WIDEST + 1),
    hide: closeEditor,
  },
  {
    // The step with the long command, as the last row there.
    name: "timeline-narrow-command",
    views: ["session"],
    show: (lemon) => timelineOf(lemon, longCommand(false), 0.28, WIDEST + 1),
    hide: closeEditor,
  },
  {
    // Two projects on desktop: a new task asks which, and Start is off until then.
    name: "folder-narrowest-asked",
    views: ["session"],
    show: async (lemon, look) => {
      await taskOnDesktop(lemon, look, [0.1, NARROWEST_EDITOR]);
      // The composer whole: what it asks for, the choice of the folder and Start at its end.
      await revealIn(lemon, "session", ".session-composer");
    },
    hide: closeEditor,
  },
  {
    // The New Run form fits the narrowest editor, with its Folder choice.
    name: "folder-narrowest-run",
    views: ["session"],
    show: (lemon, look) => runOnDesktop(lemon, look, [0.1, NARROWEST_EDITOR]),
    hide: closeEditor,
  },
  {
    // The same in an editor of 420 px: it says above Start where the Run goes.
    name: "folder-narrow-run",
    views: ["session"],
    show: (lemon, look) => runOnDesktop(lemon, look, [0.28, WIDEST + 1]),
    hide: closeEditor,
  },
];

export const tests: [string, () => Promise<void>][] = [
  [
    `the header's state and time are whole at every width from ${LEAST} to ${WIDEST} px`,
    async () => {
      // Only a page started for the screenshots measures itself.
      if (!shotsWanted()) return;
      const lemon = await lemonApi();
      const look = currentLook();
      const found: string[] = [];
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await sizeWindow();
      await vscode.commands.executeCommand("workbench.action.closeSidebar");
      try {
        await folder(lemon);
        for (const language of SHOT_LANGUAGES) {
          await setLanguage(lemon, language);
          for (const away of [false, true]) {
            await freshWindow(lemon);
            await narrowTo(lemon, "session", 0.3, WIDEST + 1);
            await lemon.window.captureState(longHeader(away));
            await lemon.window.painted();
            found.push(...(await cutsOf(lemon, `${language}, ${away ? "desktop away" : "local"}`)));
            await lemon.window.captureState(null);
            await wide();
          }
        }
      } finally {
        await lemon.window.captureState(null);
        await restoreLook(look);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
      assert.deepEqual(found, []);
    },
  ],
  [
    "scenes of the narrowest side bar and the narrowest window",
    async () => {
      await shootScenes(
        scenes,
        async (lemon) => {
          await folder(lemon);
          await approval.start();
        },
        { freshRoot: true },
      ).finally(() => approval.stop());
    },
  ],
];
