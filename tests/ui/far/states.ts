// The canvas and the timeline with a paired computer in each of its states, for the tests and for the
// pictures: a scene of the reference's story, what the paired computer has, and what the person did.
import type { Harness, OpenOptions, Size, Theme, View } from "../harness.ts";
import type { Language } from "../sample.ts";
import { answersOf } from "../bench/open.ts";
import { STILL } from "../cards/open.ts";
import { chosen } from "../talk/scenes.ts";
import {
  ASKED,
  CLAUDE,
  CODEX,
  keyOf,
  leave,
  LONG_NAME,
  paired,
  read,
  type Pairing,
} from "./paired.ts";

type Page = View["page"];

const WINDOW: Size = { width: 1440, height: 900 };
const LAPTOP: Size = { width: 1280, height: 800 };
const NARROW: Size = { width: 424, height: 900 };
const SMALL: Size = { width: 360, height: 720 };

export interface State {
  scene: string;
  size?: Size;
  pairing?: Pairing;
  /** The paired computer goes away once the window has read it. */
  away?: boolean;
  act?: (view: View, page: Page) => Promise<unknown>;
}

/** Changes what the person chose on the canvas, as another part of the screen does. */
export const onCanvas = ({ page }: View, change: object): Promise<void> =>
  page.evaluate(async (change) => {
    const { useCanvas } = await window.harness.app!.canvas();
    useCanvas.getState().set(change);
  }, change);

const bar = async (_: View, page: Page) => {
  await page.keyboard.press("Control+l");
  await page.locator(".cv-say").waitFor();
};
const menu = async (view: View, page: Page) => {
  await bar(view, page);
  await page.locator(".cv-say-which").click();
  await page.locator(".ui-menu").waitFor();
};
/** The line of the project that only the paired computer has. */
export const lineThere = (page: Page) =>
  page
    .locator(":is(.cv-other, .tl-other button, .tl-wide-other, .tl-n-other button)")
    .filter({ hasText: /thumbnail/ })
    .first();
const pressThere = (_: View, page: Page) => lineThere(page).click();
/** The page with the answers of its request. */
const page = async (_: View, page: Page) => {
  await page
    .locator(`[data-request="${keyOf(ASKED)}"] .cd-larger`)
    .first()
    .click();
  await page.locator(".tl-ask-request").waitFor();
};
const talk = (call: string) => (view: View) =>
  chosen(view, { call: keyOf(call), right: "talk", tab: "time", at: null, wide: false });

/** Its conversations ended. LEMON goes on with them, or cannot. */
const endedWith = (send: "takes" | "never"): Pairing => ({
  alone: true,
  asks: [],
  far: ({ state }, { now }) => {
    for (const one of state.calls)
      Object.assign(one, {
        ...{ state: "ended", ended: { at: now - 120_000, how: "closed" }, resume: "claude -r 1" },
        reach: { by: "hooks", send, why: null, hold: null },
      });
  },
});
const ended = endedWith("takes");
/** They left steps of the plan open: the first conversation one, and the second the others. */
const stopped = (send: "takes" | "never"): Pairing => ({
  ...endedWith(send),
  far: (far, sample) => {
    endedWith(send).far?.(far, sample);
    const plan = sample.plans[sample.settings.project ?? ""];
    const open = plan?.steps.filter(({ state }) => state === "doing") ?? [];
    open.forEach((step, i) => (step.owners = [keyOf(i === 0 ? CLAUDE : CODEX)]));
  },
});
const REST = {
  ...{ state: "idle", ended: null },
  reach: { by: "hooks", send: "takes", why: null, hold: null },
} as const;
/** The plan on screen was not started, and only a conversation of this place can start it. */
const proposed = (where: "there" | "here"): Pairing => ({
  asks: [],
  far: ({ state }, sample) => {
    const here = sample.settings.project;
    const own = sample.state.calls.filter(({ project }) => project === here);
    sample.state.requests = [];
    if (where === "there") sample.state.calls = [];
    else state.calls = [];
    for (const one of [...own, ...state.calls]) Object.assign(one, structuredClone(REST));
    const plan = here === null ? null : sample.plans[here];
    if (plan) Object.assign(plan, { state: "proposed" });
  },
});
const long: Pairing = { name: LONG_NAME };
/** Of the other projects nothing waits but the question of the one that is only there. */
const only: Pairing = {
  ...{ alone: true, asks: ["q-photos"] },
  far: (_, sample) => {
    sample.state.requests = [];
  },
};

export const STATES = {
  canvas: { scene: "lite-now" },
  "canvas-away": { scene: "lite-now", away: true },
  "canvas-long": { scene: "lite-now", pairing: long },
  "canvas-wide": {
    scene: "lite-now",
    act: async (view, page) => {
      await onCanvas(view, { wide: keyOf(ASKED) });
      await view.openRequest(keyOf(ASKED));
      await page.locator(".cv-panel-wide").waitFor();
    },
  },
  "canvas-there": { scene: "lite-now", act: pressThere },
  "canvas-there-away": {
    scene: "lite-now",
    act: async (view, page) => {
      await pressThere(view, page);
      await leave(view);
    },
  },
  "canvas-alone": { scene: "lite-now", pairing: { alone: true } },
  "canvas-alone-long": { scene: "lite-now", size: LAPTOP, pairing: { ...long, alone: true } },
  "canvas-alone-away": { scene: "lite-now", pairing: { alone: true }, away: true },
  "canvas-ended": { scene: "lite-now", pairing: ended },
  "canvas-ended-away": { scene: "lite-now", pairing: ended, away: true },
  "canvas-stopped": { scene: "lite-now", pairing: stopped("takes") },
  "canvas-stopped-never": { scene: "lite-now", pairing: stopped("never") },
  "canvas-step": {
    scene: "lite-now",
    pairing: { steps: ["s3"] },
    act: (view) => onCanvas(view, { step: "s3" }),
  },
  bar: { scene: "lite-now", size: LAPTOP, pairing: { alone: true, asks: [] }, act: bar },
  "bar-away": {
    ...{ scene: "lite-now", size: LAPTOP, pairing: { alone: true, asks: [] }, away: true },
    act: bar,
  },
  "bar-long": {
    ...{ scene: "lite-now", size: LAPTOP, pairing: { ...long, alone: true, asks: [] } },
    act: bar,
  },
  "bar-menu": { scene: "lite-now", size: LAPTOP, act: menu },
  "bar-menu-long": { scene: "lite-now", size: LAPTOP, pairing: long, act: menu },
  "bar-small": {
    ...{ scene: "lite-list", size: SMALL, pairing: { ...long, alone: true, asks: [] } },
    act: bar,
  },
  proposed: { scene: "lite-now", pairing: proposed("there") },
  "proposed-away": { scene: "lite-now", pairing: proposed("there"), away: true },
  "proposed-here": { scene: "lite-now", pairing: proposed("here") },
  "proposed-small": {
    ...{ scene: "lite-list", size: SMALL, pairing: { ...proposed("there"), ...long } },
  },
  list: { scene: "lite-list", size: NARROW, pairing: { alone: true } },
  "list-away": { scene: "lite-list", size: NARROW, pairing: { alone: true }, away: true },

  time: { scene: "pro-now" },
  "time-away": { scene: "pro-now", away: true },
  "time-long": { scene: "pro-now", pairing: long },
  "time-there": { scene: "pro-now", act: pressThere },
  "time-alone": { scene: "pro-now", pairing: { alone: true } },
  "time-ended": { scene: "pro-now", pairing: ended },
  "time-ended-away": { scene: "pro-now", pairing: ended, away: true },
  "time-stopped": { scene: "pro-now", pairing: stopped("takes") },
  "time-stopped-away": { scene: "pro-now", pairing: stopped("takes"), away: true },
  "time-stopped-never": { scene: "pro-now", pairing: stopped("never") },
  "time-step": {
    scene: "pro-now",
    pairing: { steps: ["s3"] },
    act: (view) => chosen(view, { step: "s3", right: "step" }),
  },
  "time-page": {
    ...{ scene: "pro-now", pairing: { ...long, alone: true, steps: ["s3"] } },
    act: (view) => chosen(view, { step: "s3", page: "step" }),
  },
  talk: { scene: "pro-now", act: talk(CLAUDE) },
  "talk-away": { scene: "pro-now", away: true, act: talk(CLAUDE) },
  "talk-menu": {
    ...{ scene: "pro-now", pairing: long },
    act: async (view, page) => {
      await talk(CLAUDE)(view);
      await page.locator("button.tl-talk-one").click();
      await page.locator(".ui-menu").waitFor();
    },
  },
  wide: { scene: "pro-wide" },
  "wide-alone": { scene: "pro-wide", size: LAPTOP, pairing: only },
  "wide-long": { scene: "pro-wide", size: LAPTOP, pairing: { ...only, ...long } },
  "wide-there": { scene: "pro-wide", pairing: only, act: pressThere },
  "wide-away": { scene: "pro-wide", pairing: only, away: true },
  "wide-ended": { scene: "pro-wide", pairing: ended },
  "wide-stopped": { scene: "pro-wide", pairing: stopped("takes") },
  strip: { scene: "pro-list", size: NARROW, pairing: { alone: true } },
  "strip-there": { scene: "pro-list", size: NARROW, pairing: { alone: true }, act: pressThere },
  "strip-away": { scene: "pro-list", size: NARROW, pairing: { alone: true }, away: true },
  ask: { scene: "pro-now", pairing: { ...long, alone: true }, act: page },
} satisfies Record<string, State>;
export type StateName = keyof typeof STATES;

export interface FarOptions extends Pick<OpenOptions, "answers" | "pixels"> {
  language?: Language;
  theme?: Theme;
}

/** Opens the window in this state, and waits until everything in it stands. */
export async function openFar(
  harness: Harness,
  state: State,
  { answers = {}, ...options }: FarOptions = {},
): Promise<View> {
  const { scene, size = WINDOW, pairing = {}, away = false, act } = state;
  const view = await harness.open({
    ...{ ...options, scene, size, change: paired(pairing) },
    answers: { ...answersOf(scene), ...answers },
  });
  try {
    await read(view);
    if (away) await leave(view);
    await act?.(view, view.page);
    await read(view);
    // A card answers nothing in its first moment, and its buttons are pale meanwhile.
    await view.page.waitForTimeout(STILL);
  } catch (error) {
    await view.close();
    throw error;
  }
  return view;
}
