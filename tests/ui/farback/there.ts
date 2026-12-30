// The earlier moment of the timeline when some of the work after it was done on paired computers
// (docs/canvas-timeline.md section 15.5): the scene of `../bench/branched.ts`, in which conversations of
// the story run there, and hosts there that say what an undo would do in their own folder.
import assert from "node:assert/strict";
import type { Locator } from "playwright";
import type { Computer } from "../../../shared/bridge.ts";
import type { Canned } from "../bridge.ts";
import { MADE, openThen, SCENE, type ThenOptions } from "../bench/branched.ts";
import { askedOf, HERE, movedIn, NAS, STUDIO, THERE, type Moved } from "../farwork/there.ts";
import type { Harness, View } from "../harness.ts";
import { LONG_COMPUTER } from "../setup/table.ts";
import { momentOf, time } from "../story/engine.ts";
import { callOf, eventsOf } from "../story/events.ts";
import { storyOf } from "../story/host.ts";

export { HERE, NAS, STUDIO, THERE };
export const LONG: Computer = { ...NAS, name: LONG_COMPUTER };

/** Two steps were worked on there after the moment, and five here. */
export const ONE: readonly Moved[] = [{ on: NAS, convs: ["t2"] }];
export const TWO: readonly Moved[] = [...ONE, { on: STUDIO, convs: ["t5"] }];

/** The time of a clock on the day of the scene. */
export function timeAt(clock: string): number {
  const [hour, minute] = clock.split(":").map(Number);
  return new Date(time(0)).setHours(hour!, minute!, 0, 0);
}

/** What the hosts there name the undo of everything since, and the branch of the same files. */
export const UNDO = { preview: "undo-there", digest: "d-there" };
export const BRANCH = { ...MADE, branch: "lemon/20260304-1418-2", files: 2 };

/** What a host there says that an undo of everything since the moment would do. */
export const preview = (change: object = {}): Canned => ({
  result: {
    ...{ id: UNDO.preview, digest: UNDO.digest, target: { kind: "files" }, ok: true, files: [] },
    ...{ title: { code: "", args: {}, text: "" }, refusal: null },
    ...{ pause: null, also: [], ways: [] },
    ...change,
  },
});

/** What the host there answers about its folder: the files its own conversations wrote. */
function answersOf({ convs }: Moved): Record<string, Canned> {
  const own = new Set(convs.map(callOf));
  const wrote = new Set(
    eventsOf(momentOf(SCENE)).flatMap(({ event: { kind, call, files } }) =>
      kind === "edit" && call !== null && own.has(call) ? files : [],
    ),
  );
  const told = storyOf(SCENE, "en").host.answer("changes.list", {
    ...{ workspace: HERE, scope: { since: 0 } },
  });
  const { files: all } = (told as { result: { files: { path: string }[] } }).result;
  const files = all.filter(({ path }) => wrote.has(path));
  return {
    "changes.list": {
      result: { files, groups: [], totals: { files: files.length, added: 0, removed: 0 } },
    },
    "revert.preview": preview(),
    "revert.apply": {
      result: { revert: "r-1", files: files.map(({ path }) => path), session: 1, episode: 9 },
    },
    "branch.at": { result: BRANCH },
  };
}

export interface BackOptions extends ThenOptions {
  moves?: readonly Moved[];
  /** What the hosts of the paired computers answer in place of the above. */
  there?: Record<string, Canned>;
}

/** Opens the scene at its earlier moment, and waits until every host has said what an undo would do. */
export function openBack(
  harness: Harness,
  { moves = ONE, there = {}, language = "en", answers, change, ...options }: BackOptions = {},
): Promise<View> {
  const moved = movedIn(SCENE, language, moves);
  return openThen(harness, {
    ...{ ...options, language },
    answers: { ...moved.answers, ...answers },
    change(sample) {
      moved.change!(sample);
      for (const one of sample.far!.computers) {
        const move = moves.find(({ on }) => on.ref === one.computer.ref)!;
        Object.assign(one.answers, answersOf(move), there);
      }
      change?.(sample);
    },
  });
}

/** The same, with a look for problems of the page at the end. */
export async function withBack(
  harness: Harness,
  options: BackOptions,
  run: (view: View, page: View["page"]) => Promise<unknown>,
): Promise<void> {
  const view = await openBack(harness, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

// ---- what stands in the column ---------------------------------------------------------------

/** The part of the folder of a paired computer. */
export const partOf = ({ page }: Pick<View, "page">, { name }: Computer = NAS): Locator =>
  page.locator(".tl-rw-there").filter({ has: page.locator(".where-name", { hasText: name }) });
/** The buttons of a folder by the names a screen reader has for them, and whether each can be pressed. */
export const buttonsOf = (part: Locator): Promise<[name: string, isOn: boolean][]> =>
  part
    .getByRole("button")
    .evaluateAll((all) =>
      all.map((one) => [
        one.ariaLabel ?? one.textContent ?? "",
        !one.matches(":disabled") && one.getAttribute("aria-disabled") !== "true",
      ]),
    );
const wordsOf = (lines: Locator): Promise<string[]> =>
  lines.evaluateAll((all) =>
    all.map((line) =>
      [...line.children]
        .map((one) => one.textContent)
        .join(" ")
        .trim(),
    ),
  );
/** The lines of the list of a computer: what is lost there and when it was done. */
export const linesOf = (part: Locator): Promise<string[]> => wordsOf(part.locator(".tl-lst > p"));
/** And of the list of the folder here. */
export const ownLines = (page: View["page"]): Promise<string[]> =>
  wordsOf(page.locator(".tl-rw > .tl-lst > p"));

/** Writes down every text that the live regions get from now on. */
export const listen = (page: View["page"]): Promise<void> =>
  page.evaluate(() => {
    const heard: string[] = [];
    const last = new Map<Element, string>();
    const hear = () => {
      for (const one of document.querySelectorAll("[aria-live], [role=alert], [role=status]")) {
        const text = one.textContent.trim();
        if (last.get(one) === text) continue;
        last.set(one, text);
        if (text !== "") heard.push(text);
      }
    };
    hear();
    heard.length = 0;
    new MutationObserver(hear).observe(document.body, {
      ...{ subtree: true, childList: true, characterData: true },
    });
    Object.assign(window, { heard });
  });
export const heard = (page: View["page"]): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { heard: string[] }).heard);

// ---- what becomes of a computer ----------------------------------------------------------------

/** The computer is not reached any more, or is reached again. */
export const goes = (
  { page }: Pick<View, "page">,
  { ref }: Computer,
  state: Computer["state"],
): Promise<void> =>
  page.evaluate(({ ref, state }) => window.harness.putFar(ref, { computer: { state } }), {
    ref,
    state,
  });

/** Another answer of the host there from now on, of which there are no news. */
export const answers = (
  { page }: Pick<View, "page">,
  { ref }: Computer,
  method: string,
  answer: Canned,
): Promise<void> =>
  page.evaluate(
    ({ ref, method, answer }) => {
      const { computers } = window.harness.sample.far!;
      computers.find(({ computer }) => computer.ref === ref)!.answers[method] = answer;
    },
    { ref, method, answer },
  );

/** What went to a method, and to which computer: null for this one. Without the change it goes under. */
export const sent = async (
  view: Pick<View, "log">,
  method: string,
): Promise<[to: string | null, params: Record<string, unknown>][]> =>
  (await askedOf(view, method)).map(([to, { change: _change, ...params }]) => [to, params]);
