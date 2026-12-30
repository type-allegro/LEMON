// The part of an earlier moment with `New branch from here` (docs/inside.md section 8) in each of its
// states, in the three places the timeline has it: beside the code, in the large timeline and in a
// narrow window. For the tests and for pictures of them.
import type { Canned } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import type { Language } from "../sample.ts";
import { openBench, settled, type Page } from "./open.ts";
import { button } from "./words.ts";

export const SCENE = "pro-rewind";
/** The scene stands at this time. */
export const THEN = "14:18";
export const MADE = { branch: "lemon/20260304-1418", commit: "7d02f4c", files: 3 };
/** A name of 80 letters. */
export const LONG = `lemon/${"20260304-1418-".repeat(6)}`.slice(0, 80);
export const PART = ".tl-rw";

export const SIZES = {
  bench: { width: 1440, height: 900 },
  wide: { width: 1440, height: 900 },
  /** The narrowest window there is, as the tests of the narrow timeline have it. */
  narrow: { width: 360, height: 900 },
} as const;
export type Place = keyof typeof SIZES;

export const made = (change: Partial<typeof MADE> = {}): Canned => ({
  result: { ...MADE, ...change },
});
export const refused = (message: string): Canned => ({
  error: { kind: "refused", message, code: null },
});
/** An undo that the host would refuse says why, and nothing can be made of it. */
export const noUndo = (text: string): Canned => ({
  result: {
    ...{ id: "undo-1", digest: "d-1", target: { kind: "files" }, ok: false, files: [] },
    ...{ title: { code: "", args: {}, text: "" }, refusal: { code: "", args: {}, text } },
    ...{ pause: null, also: [], ways: [] },
  },
});

/** Waits until the moment has rested and the host has told what an undo would do. */
export async function rested(view: View): Promise<void> {
  await view.page.locator(PART).waitFor();
  await view.page.waitForTimeout(450);
  await settled(view);
}

const makeIt = async (page: Page, language: Language) => {
  await button(page, language, "time.branch.here").click();
};
const answered = async (view: View, language: Language) => {
  await makeIt(view.page, language);
  await view.page.locator(".tl-rw-made").waitFor();
};
const WHY = {
  en: "The folder changed since. Look at it again and press once more.",
  ko: "그사이 폴더가 변경되었습니다. 확인한 뒤 다시 누르세요.",
};

interface State {
  answers?: Record<string, Canned>;
  then?: (view: View, language: Language) => Promise<unknown>;
}
export const STATES = {
  ready: {},
  waits: {
    answers: { "branch.at": { never: true } },
    then: ({ page }, language) => makeIt(page, language),
  },
  made: { answers: { "branch.at": made() }, then: answered },
  long: { answers: { "branch.at": made({ branch: LONG, files: 128 }) }, then: answered },
  refused: {
    then: async (view, language) => {
      await view.answer("branch.at", refused(WHY[language]));
      await makeIt(view.page, language);
      await view.page.getByText(WHY[language]).waitFor();
    },
  },
  away: { then: (view) => view.send({ type: "host", host: { state: "away" } }) },
  task: {
    answers: { "branch.at": made() },
    then: async (view, language) => {
      await answered(view, language);
      await button(view.page, language, "time.branch.task").click();
      await view.page.getByRole("dialog").waitFor();
    },
  },
  taskLong: {
    answers: { "branch.at": made({ branch: LONG }) },
    then: async (view, language) => {
      await answered(view, language);
      await button(view.page, language, "time.branch.task").click();
      await view.page.getByRole("dialog").waitFor();
    },
  },
} satisfies Record<string, State>;
export type StateName = keyof typeof STATES;

export type ThenOptions = OpenOptions & { place?: Place };

/** Opens the scene in one of the places, and waits until its moment has rested. */
export async function openThen(
  harness: Harness,
  { place = "bench", ...options }: ThenOptions = {},
): Promise<View> {
  const view = await openBench(harness, { scene: SCENE, size: SIZES[place], ...options });
  if (place === "wide")
    await view.page.evaluate(async () => {
      const { useTimeline } = await window.harness.app!.timeline();
      useTimeline.getState().set({ wide: true });
    });
  await rested(view);
  return view;
}

/** Opens a state in one of the places, and waits until it stands still. */
export async function openBranched(
  harness: Harness,
  name: StateName,
  options: ThenOptions = {},
): Promise<View> {
  const { answers, then }: State = STATES[name];
  const view = await openThen(harness, {
    ...options,
    answers: { ...answers, ...options.answers },
  });
  await then?.(view, options.language ?? "en");
  await settled(view);
  return view;
}
