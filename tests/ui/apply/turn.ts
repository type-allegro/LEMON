// `My turn` of the timeline with the request to apply a result, for what stands there after the approval
// (docs/canvas-timeline.md section 14). Synthetic data only.
import assert from "node:assert/strict";
import type { Canned } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { settled } from "../bench/open.ts";
import { applied, APPROVE, detailOf, PAUSE, PREVIEW, SCREENS, STILL } from "./open.ts";
import { answersAfter, approvedWith, goesOn, REST, WHOLE } from "./rest.ts";

type Page = View["page"];
const { scene } = SCREENS.timeline;

/** The applied card. */
export const DONE = ".tl-applied";
export const doneOf = (page: Page) => page.locator(DONE);
export const askOf = (page: Page, request: string) =>
  page.locator(`.tl-rbody .cd-card[data-request="${request}"]`);

/** Opens the workbench: the column at the right has the request of the whole result. */
export async function openTurn(harness: Harness, options: OpenOptions = {}): Promise<View> {
  const view = await harness.open({ ...{ scene, language: "en" }, ...options });
  await toBench(view);
  await askOf(view.page, WHOLE).waitFor();
  await view.page.waitForTimeout(STILL);
  return view;
}
export async function toBench(view: View): Promise<void> {
  await view.page.evaluate(async () => {
    const { useTimeline } = await window.harness.app!.timeline();
    useTimeline.getState().set({ page: null, request: null, right: "turn" });
  });
  await view.page.locator(".tl-rbody").waitFor();
  await settled(view);
}

export async function withTurn(
  harness: Harness,
  options: OpenOptions,
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const view = await openTurn(harness, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

const pathsOf = async (page: Page) => (await detailOf(page)).files.map(({ path }) => path);
const nowOf = (page: Page) => page.evaluate(() => Date.now());

/** All of it is approved on the card, with the keys or the button of this name. */
export async function approveAll(
  view: View,
  { button, moved = [] }: { button?: string | RegExp; moved?: [string, string][] } = {},
): Promise<string[]> {
  const { page } = view;
  const [files, now] = [await pathsOf(page), await nowOf(page)];
  const { result } = approvedWith({ scene, stage: "asked", now }, moved);
  const { rest: _, at: __, ...said } = result.run.applied!;
  const run = { ...result.run, successor: null, applied: { ...said, files, at: now } };
  await view.answer(APPROVE, { result: { ...result, run, files, rest: [] } });
  const card = askOf(page, WHOLE);
  if (button === undefined) {
    await card.locator(".ui-button-answer").focus();
    await page.keyboard.press("Enter");
  } else await card.getByRole("button", { name: button }).click();
  await page.waitForTimeout(100);
  await applied(view, files, now);
  await doneOf(page).waitFor();
  return files;
}

/** A part is approved on the page of the result, and the person goes back. The rest is still checked. */
export async function approvePart(view: View, left = 3): Promise<string[]> {
  const { page } = view;
  await page.evaluate(async (request) => {
    const { useTimeline } = await window.harness.app!.timeline();
    useTimeline.getState().set({ page: "apply", request });
  }, WHOLE);
  await page.locator(SCREENS.timeline.view).waitFor();
  await page.waitForTimeout(STILL);
  const now = await nowOf(page);
  const told = approvedWith({ scene, stage: "checking", now, left });
  await view.answer(APPROVE, told as Canned);
  await page.getByRole("button", { name: /^(Choose one by one|하나씩 고르기)$/ }).click();
  await view.answer(PREVIEW, { result: { files: [], digest: "d-part" } });
  await page.getByRole("checkbox").first().click();
  await page.locator(".tl-apply .ui-button-answer:not(:disabled)").click();
  await page.waitForTimeout(100);
  await goesOn(view, { scene, stage: "checking", left });
  await toBench(view);
  await doneOf(page).waitFor();
  await page.waitForTimeout(PAUSE);
  return told.result.files;
}

/** The checks of the rest passed: its request comes. */
export async function restComes(view: View, left = 3): Promise<void> {
  await goesOn(view, { scene, stage: "asked", left });
  await askOf(view.page, REST).waitFor();
  await view.page.waitForTimeout(STILL);
}

/** The rest is approved on its card. */
export async function approveRest(view: View, left = 3): Promise<void> {
  const { page } = view;
  const now = await nowOf(page);
  const after = { scene, stage: "applied", now, left } as const;
  const { runs } = (answersAfter(after)["coderun.list"] as { result: { runs: { id: string }[] } })
    .result;
  const run = runs.find(({ id }) => id === REST) as { applied?: { files: string[] } };
  await view.answer(APPROVE, {
    result: { run, files: run.applied!.files, episode: 2, rest: [] },
  });
  await askOf(page, REST).locator(".ui-button-answer:not(:disabled)").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(100);
  await goesOn(view, { scene, stage: "applied", left });
  await askOf(page, REST).waitFor({ state: "detached" });
}
