// The places of the app where the parts of git stand (docs/inside.md section 7): after an approval on
// the canvas and on the timeline, in the changes of the timeline, in the window of a new task and in the
// settings. The host behind them is that of the scenes (../story/git.ts), and a test says what it
// answers otherwise.
import assert from "node:assert/strict";
import type { AppMethods, CheckCommand, GitLook, GitStatus } from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import {
  answer,
  APPROVE,
  applied,
  detailOf,
  SCREENS,
  STILL,
  until,
  type Screen,
} from "../apply/open.ts";
import type { Canned } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { openSettings, SETTINGS } from "../setup/table.ts";
import { statusOf } from "../story/git.ts";
import { chosen, openTab, settled } from "../tabs/open.ts";
import { REFUSED } from "./states.ts";

export { chosen, lookAt } from "../tabs/open.ts";
export { COMMIT, statusOf } from "../story/git.ts";
export { SCREENS, settled };

type Page = View["page"];
export type Options = Omit<OpenOptions, "scene" | "address">;

export const HERE = "w-expense-cli";
export const WIDE = { width: 1440, height: 900 };
export const SLIM = { width: 360, height: 800 };
/** The second press of a double click counts for nothing. */
export const PAUSE = 750;

/** What the host refuses, as the bridge gives it to the window. */
export const refusing = ({ code, args, text }: Coded): Canned => ({
  error: { kind: "invalid", code, args, message: text },
});
export const says = (change: Partial<GitStatus>): Record<string, Canned> => ({
  "git.status": { result: statusOf(change) },
});
/** So many commits are not pushed. */
export const ahead = (count: number): Partial<GitStatus> => ({
  target: { ...statusOf().target!, ahead: count },
});
export const NO_REMOTE = { target: null, refused: { commit: null, push: REFUSED.noRemote } };

// ---- after an approval --------------------------------------------------------------------------

/** What stands in the place of the request once the result is in the folder. */
export const AFTER = { canvas: ".cv-apply-after", timeline: ".tl-apply-bar" } as const;

/** Approves the result on a screen. The host applied `files`, or all of them. */
export async function approve(
  harness: Harness,
  screen: Screen,
  { files, ...options }: Options & { files?: (all: string[]) => string[] },
): Promise<{ view: View; files: string[] }> {
  const view = await harness.open({
    ...{ scene: screen.scene, ...options },
    answers: { [APPROVE]: { result: {} }, ...options.answers },
  });
  const { page } = view;
  await page.locator(screen.view).waitFor();
  await until(page, screen, true);
  await page.waitForTimeout(STILL);
  const all = (await detailOf(page)).files.map(({ path }) => path);
  const taken = files?.(all) ?? all;
  const now = await page.evaluate(() => Date.now());
  await answer(page, screen).press("Enter");
  await applied(view, taken, now);
  await answer(page, screen).waitFor({ state: "detached" });
  await settled(view);
  // The next press is no second one of a double click.
  await page.waitForTimeout(PAUSE);
  return { view, files: taken };
}

// ---- the changes --------------------------------------------------------------------------------

export const openChanges = (harness: Harness, options: Options = {}): Promise<View> =>
  openTab(harness, { scene: "pro-changes", tab: "changes", ...options });

/** Opens the set of a time, and tells its task and its files. */
export async function openSet(
  view: View,
  when: string,
): Promise<{ task: string; files: string[] }> {
  await view.page
    .locator(`.tl-bar[aria-label^="${when} "], .tl-set:has-text("${when}")`)
    .first()
    .click();
  await settled(view);
  const { change } = await chosen(view);
  return view.page.evaluate(
    async ({ project, task }) => {
      const told = await window.madeHost!("app.changes", { project, since: 0 });
      const { sets } = (told as { result: AppMethods["app.changes"]["result"] }).result;
      const set = sets.find((one) => one.task === task)!;
      return { task: set.task, files: set.files.map(({ path }) => path) };
    },
    { project: HERE, task: String(change) },
  );
}

// ---- a new task ---------------------------------------------------------------------------------

export const READY = "coderun.ready";
export const NO_COPY: Record<string, Canned> = {
  [READY]: {
    result: {
      ready: false,
      refused: {
        ...{ code: "run.refused.notARepository", args: {} },
        text: "This folder is not a git repository: a task needs git.",
      },
    },
  },
};
export const FOLDER: GitLook = {
  ...{ repository: "none", files: 11_402, bytes: 101_200_000, most: 50_000 },
  folders: [
    { name: "node_modules", files: 11_204, bytes: 98_400_000 },
    { name: "dist", files: 86, bytes: 2_100_000 },
  ],
  ...{ secrets: [".env"], name: "One", email: "one@example.com" },
};
export const MADE: Canned = { result: { commit: "a".repeat(40), branch: "main", files: 112 } };

/** The window of a new task on the canvas or on the timeline. */
export async function openTask(
  harness: Harness,
  mode: "lite" | "pro",
  options: Options = {},
): Promise<View> {
  const view = await harness.open({
    ...{ scene: `${mode}-now`, ...options },
    answers: { ...NO_COPY, "git.look": { result: FOLDER }, "git.init": MADE, ...options.answers },
  });
  await view.page.keyboard.press("Control+n");
  await view.page.locator(".start-task textarea").first().waitFor();
  await settled(view);
  return view;
}

// ---- the settings -------------------------------------------------------------------------------

export interface Named {
  name: string;
  above?: string;
  checks?: CheckCommand;
}

/** The general settings of a window with these projects, scrolled to their end. */
export async function openChecks(
  harness: Harness,
  mode: "lite" | "pro",
  projects: readonly Named[],
  options: Options = {},
): Promise<View> {
  const view = await harness.open({
    ...{ scene: `${mode}-now`, ...options },
    answers: { ...SETTINGS.answers, ...options.answers },
    change: ({ state }) => {
      const [first] = state.projects;
      state.projects = projects.map(({ name, above = null, checks }, i) => ({
        ...{ ...first!, name, above, id: i === 0 ? HERE : `w-${i}` },
        checks: checks ?? { set: null, found: null },
      }));
    },
  });
  await openSettings(view, "general");
  await view.page.locator(".settings-page").evaluate((page) => page.scrollTo(0, page.scrollHeight));
  await settled(view);
  return view;
}

// ---- what is asked of every place ---------------------------------------------------------------

/** What reaches over the edge of its place, or is cut there without an ellipsis. */
export const outOf = (page: Page, place: string): Promise<string[]> =>
  page.locator(`${place} .git`).evaluateAll((all) =>
    all.flatMap((part) => {
      const { left, right } = part.getBoundingClientRect();
      return (
        [...part.querySelectorAll("*")]
          .filter((one) => {
            const box = one.getBoundingClientRect();
            return box.width > 0 && (box.left < left - 3 || box.right > right + 3);
          })
          // A name that is cut has its whole width inside of the box that cuts it.
          .filter((one) => !one.parentElement?.closest("[data-tip-cut]"))
          .map((one) => one.className || one.nodeName)
      );
    }),
  );

/** The dark buttons of a card: there is one at most. */
export const darkOf = (page: Page, place: string): Promise<string[]> =>
  page.locator(`${place} :is(.kit-btn-dark, .kit-btn-main, .ui-button-main)`).allInnerTexts();

/** The focus is inside of this. */
export const holdsFocus = (page: Page, place: string): Promise<boolean> =>
  page
    .locator(place)
    .first()
    .evaluate((one) => one.contains(document.activeElement));

/** Presses Tab until what has the focus is this. */
export async function tabTo(page: Page, selector: string): Promise<void> {
  for (let presses = 0; presses < 40; presses += 1) {
    if (await page.evaluate((one) => document.activeElement?.matches(one), selector)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`Tab does not reach ${selector}`);
}
