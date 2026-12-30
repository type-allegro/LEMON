// The states of an approval in part, of its rest and of a folder in the way, as they are measured and
// drawn on the canvas and in the timeline.
import type { Page } from "playwright";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { storyOf } from "../story/host.ts";
import {
  answer,
  APPROVE,
  applied,
  detailOf,
  PAUSE,
  PREVIEW,
  previewsOf,
  SCREENS,
  STILL,
  until,
  type Screen,
} from "./open.ts";
import { approvedWith, cardOf, inPlace, openRest, refusalOf, type RestOptions } from "./rest.ts";

/** The narrowest window is that of desktop/window/bounds.ts. */
export const SIZES = {
  wide: { width: 1440, height: 900 },
  narrow: { width: 480, height: 640 },
} as const;

interface State extends RestOptions {
  /** The result of the scene itself, of which nothing was applied yet. */
  isWhole?: true;
  act?: (view: View, screen: Screen, language: "en" | "ko") => Promise<unknown>;
}

/** Turns the first feature off. */
async function part({ page, answer: say, ...view }: View, screen: Screen): Promise<void> {
  const of = await previewsOf({ page, answer: say, ...view });
  await until(page, screen, true);
  if (screen === SCREENS.timeline) {
    const pick = page.locator(".tl-apply-answers > button", {
      hasText: /Choose one by one|하나씩 고르기/,
    });
    if ((await pick.count()) > 0) await pick.click();
  }
  await say(PREVIEW, of([]));
  await page.getByRole("checkbox").first().click();
  await page.waitForTimeout(150);
}

const LONG = "packages/reports/src/generated/build-output/templates/monthly/summary";
const FOLDERS = {
  one: [["build", "build.moved"]],
  several: [
    ["build", "build.moved"],
    ["dist/reports", "dist/reports.moved-2"],
    [LONG, `${LONG}.moved`],
  ],
} as const;

/** The approval is refused for these folders. */
const refused =
  (paths: readonly (readonly [string, string])[]): NonNullable<State["act"]> =>
  async (view, screen, language) => {
    const { page } = view;
    await view.answer(APPROVE, inPlace(...paths.map(([from]) => from)));
    await until(page, screen, true);
    await answer(page, screen).click();
    await refusalOf(page, language).waitFor();
    await page.waitForTimeout(PAUSE);
  };
/** And then the folders are moved aside. */
const moved =
  (paths: readonly (readonly [string, string])[]): NonNullable<State["act"]> =>
  async (view, screen, language) => {
    await refused(paths)(view, screen, language);
    const { page } = view;
    const now = await page.evaluate(() => Date.now());
    const files = (await detailOf(page)).files.map(({ path }) => path);
    const said = approvedWith({ scene: screen.scene, stage: "asked", now }, paths);
    await view.answer(APPROVE, { result: { ...said.result, files, rest: [] } });
    await until(page, screen, true);
    await cardOf(page, screen).getByRole("button", { name: ASIDE }).click();
    await page.waitForTimeout(100);
    await applied(view, files, now);
    await answer(page, screen).waitFor({ state: "detached" });
    await page.waitForTimeout(400);
  };
export const ASIDE = /^(Move the folders aside and apply|폴더를 옆으로 옮기고 적용)$/;
export const DISCARD = /^(Discard the rest|나머지 버리기)$/;
export const BEFORE = /(applied before|먼저 적용한 파일)/;

const press =
  (name: RegExp): NonNullable<State["act"]> =>
  async ({ page }, screen) => {
    await cardOf(page, screen).getByRole("button", { name }).click();
    await page.waitForTimeout(STILL);
  };

export const STATES = {
  "before-a-part": { isWhole: true, act: (view, screen) => part(view, screen) },
  "applied-rest-checked": { on: "whole", stage: "checking" },
  "applied-rest-waits": { on: "whole", stage: "asked" },
  "applied-rest-applied": { on: "whole", stage: "applied" },
  "applied-rest-discarded": { on: "whole", stage: "discarded", left: 1 },
  "rest-many": { left: 6 },
  "rest-one": { left: 1 },
  "rest-names": { left: 3, act: press(BEFORE) },
  "rest-part": { left: 6, act: (view, screen) => part(view, screen) },
  "rest-asks": { left: 3, act: press(DISCARD) },
  "rest-blocked": { stage: "blocked" },
  "rest-checking": { stage: "checking" },
  "rest-unfit": { stage: "unfit" },
  "rest-failed": { stage: "failed" },
  "rest-interrupted": { stage: "interrupted" },
  "rest-applied": { stage: "applied" },
  "rest-discarded": { stage: "discarded" },
  "refused-one": { isWhole: true, act: refused(FOLDERS.one) },
  "refused-several": { isWhole: true, act: refused(FOLDERS.several) },
  "refused-rest": { left: 3, act: refused(FOLDERS.one) },
  "moved-one": { isWhole: true, act: moved(FOLDERS.one) },
  "moved-several": { isWhole: true, act: moved(FOLDERS.several) },
} as const satisfies Record<string, State>;
export type StateName = keyof typeof STATES;

/** Opens a screen in one of the states. */
export async function openState(
  harness: Harness,
  screen: Screen,
  name: StateName,
  options: OpenOptions,
): Promise<View> {
  const { isWhole, act, ...state }: State = STATES[name];
  const { language = "en" } = options;
  const view = isWhole
    ? await harness.open({ scene: screen.scene, ...options })
    : await openRest(harness, screen, { ...state, ...options });
  const { page } = view;
  await page.locator(screen.view).waitFor();
  if (isWhole) await page.waitForTimeout(STILL);
  await act?.(view, screen, language);
  await page.waitForTimeout(150);
  return view;
}

/** The clock of the scene. */
export const nowOf = (screen: Screen): number => storyOf(screen.scene, "en").sample.now;

/** The person chooses the brightness: what is on screen stays. */
export async function inTheme(page: Page, brightness: "light" | "dark"): Promise<void> {
  await page.evaluate((chosen) => {
    const { sample, send } = window.harness;
    send({ type: "settings", settings: { ...sample.settings, brightness: chosen } });
  }, brightness);
  await page.locator(`[data-theme="${brightness}"]`).first().waitFor();
  await page.waitForTimeout(250);
}
