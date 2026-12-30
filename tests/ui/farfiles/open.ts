// Opens the window beside a paired computer that has the repository on screen, and lets that computer
// go away, come back and change (far.ts).
import assert from "node:assert/strict";
import type { Canned, Logged } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import type { FarSample } from "../sample.ts";
import { settled } from "../tabs/open.ts";
import { hashOf, NAS, pair, type FarOptions } from "./far.ts";

export type Page = View["page"];

/** Longer than the time in which a second press counts for the same one. */
export const PRESS_MS = 750;

export interface NextOptions extends Omit<OpenOptions, "change"> {
  far?: FarOptions;
  /** Without a paired computer. */
  alone?: boolean;
}

/** Opens a scene of the story beside the paired computer, and looks for problems of the page at the end. */
export async function withFar(
  harness: Harness,
  { far = {}, alone = false, ...options }: NextOptions,
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const { language } = options;
  const view = await harness.open({
    ...options,
    ...(!alone && { change: (sample) => pair(sample, { language, ...far }) }),
  });
  try {
    await view.page.evaluate(writeThere);
    await settled(view);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/**
 * Runs in the page: `file.write` of the paired computer as its host does it (shared/app.ts). It writes
 * only over what was read, and `journal.file` gives the new text afterwards.
 */
function writeThere(): void {
  const { harness, lemonade } = window;
  const call = lemonade.call.bind(lemonade);
  lemonade.call = async (method, params, options) => {
    const one = harness.sample.far?.computers.find(
      ({ computer }) => computer.ref === options?.computer,
    );
    const isOff = one?.computer.state !== "connected";
    if (method !== "file.write" || !one || isOff || one.answers[method])
      return call(method, params, options);
    harness.log.push({ kind: "call", method, params, computer: one.computer.ref });
    const { project, path, text, was } = params as Record<string, string>;
    const asked = `journal.file ${JSON.stringify({ workspace: project, path })}`;
    const now = one.answers[asked] as { result: { hash: string } };
    const message = "This file changed since it was read. Nothing was written.";
    if (now.result.hash !== was)
      return { ok: false, error: { kind: "stale", message, code: null } };
    const bytes = new TextEncoder().encode(text);
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hash = [...sum].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    one.answers[asked] = { result: { ...now.result, text, hash, size: bytes.length } };
    return { ok: true, result: { hash, size: bytes.length } };
  };
}

// ---- the paired computer -------------------------------------------------------------------------

/** It goes away, or is connected again: then the news of its host come too. */
export async function setAway(view: View, away: boolean): Promise<void> {
  await view.page.evaluate(
    (state) => {
      const { sample, send } = window.harness;
      const { self, computers } = sample.far!;
      for (const one of computers) one.computer = { ...one.computer, state };
      const all = computers.map(({ computer }) => computer);
      send({ type: "computers", computers: all, offer: null, self });
      if (state === "connected")
        for (const { computer, state: told } of computers)
          send({ type: "farNews", computer: computer.ref, seq: told.seq });
    },
    (away ? "away" : "connected") as FarSample["computer"]["state"],
  );
  await settled(view);
}

/** Its host answers this way from now on, and tells of news. */
export async function newsThere(
  view: View,
  answers: Record<string, Canned>,
  state: Partial<FarSample["state"]> = {},
): Promise<void> {
  await view.page.evaluate(
    ({ answers, state }) => {
      const { sample, send } = window.harness;
      const [one] = sample.far!.computers;
      Object.assign(one!.answers, answers);
      one!.state = { ...one!.state, ...state, seq: one!.state.seq + 1 };
      send({ type: "farNews", computer: one!.computer.ref, seq: one!.state.seq });
    },
    { answers, state },
  );
  await settled(view);
}

/** Another program writes a file there, and nobody tells of it. */
export const writeOver = (view: View, asked: string, text: string): Promise<void> =>
  view.page.evaluate(
    ({ asked, text, hash }) => {
      const { answers } = window.harness.sample.far!.computers[0]!;
      const { result } = answers[asked] as { result: object };
      answers[asked] = { result: { ...result, text, hash } };
    },
    { asked, text, hash: hashOf(text) },
  );

/** What the file there has now. */
export const readThere = (view: View, asked: string): Promise<string> =>
  view.page.evaluate((asked) => {
    const { answers } = window.harness.sample.far!.computers[0]!;
    return (answers[asked] as { result: { text: string } }).result.text;
  }, asked);

type Call = Extract<Logged, { kind: "call" }>;
const callsOf = async (view: View, method: string, isThere: boolean) =>
  (await view.log()).flatMap((one) =>
    one.kind === "call" && one.method === method && (one.computer === NAS.ref) === isThere
      ? [(one as Call).params]
      : [],
  );
/** What the host of the paired computer was asked under this name, and what the one here was. */
export const askedThere = (view: View, method: string) => callsOf(view, method, true);
export const askedHere = (view: View, method: string) => callsOf(view, method, false);

// ---- the screen ----------------------------------------------------------------------------------

/** The bar, or in a narrow window the row, of the set of this time. */
export const setAt = (page: Page, time: string) =>
  page.locator(`.tl-bar[aria-label^="${time} "], .tl-set:has-text("${time}")`);
export async function choose(view: View, time: string): Promise<void> {
  await setAt(view.page, time).click();
  await settled(view);
}
export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });

/** Opens the file on screen of a set there in the file view. */
export async function openFile(view: View, time: string, path?: string): Promise<void> {
  const { page } = view;
  await choose(view, time);
  if (path !== undefined) await page.locator(`.tl-code-tab:has-text("${path}")`).click();
  await page.locator(".tl-code-open").click();
  await page.locator(".tl-vsub .where").waitFor();
  await settled(view);
}
