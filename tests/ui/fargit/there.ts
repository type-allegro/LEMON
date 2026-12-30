// The folder of a paired computer in the tests of git (docs/inside.md section 9.3,
// docs/canvas-timeline.md section 15.4): the computers, what their hosts have, how one goes away and comes
// back, and what was asked of it.
import type { Computer } from "../../../shared/bridge.ts";
import { computer, project } from "../../../ui/state/testing.ts";
import type { Canned } from "../bridge.ts";
import type { OpenOptions, View } from "../harness.ts";
import type { FarSample, Sample } from "../sample.ts";
import { LONG_COMPUTER, SELF } from "../setup/table.ts";

export const NAS = computer("nas", 12);
export const LONG = computer(LONG_COMPUTER, 15);
/** The repository on screen, which the paired computers have too. */
const REPO = "e".repeat(40);
/** The project on screen as its host knows it, and as that of a paired computer does. */
export const HERE = "w-expense-cli";
export const THERE = "p-expenses";
export const keyAt = ({ ref }: Computer, id = THERE): string => `${id}@${ref}`;

/** A paired computer that has the repository on screen in one folder. */
export const having = (
  one: Computer,
  answers: Record<string, Canned>,
  state: Partial<FarSample["state"]> = {},
): FarSample => ({
  computer: { ...one },
  state: {
    ...{ seq: 1, projects: [folder()], calls: [], requests: [] },
    ...{ running: 0, runs: 0, records: null },
    ...state,
  },
  answers,
  // Nothing but git is said of what was done there.
  ...{ plans: {}, events: {}, stored: {}, words: {}, outputs: {}, has: [] },
});
export const folder = (id = THERE, change: Parameters<typeof project>[1] = {}) =>
  project(id, { name: "expense-cli", repo: REPO, ...change });

/** The options of a window with these paired computers. */
export const paired = (
  there: (sample: Sample) => FarSample[],
  change?: OpenOptions["change"],
): Pick<OpenOptions, "change"> => ({
  change(sample) {
    change?.(sample);
    for (const one of sample.state.projects) if (one.id === HERE) one.repo = REPO;
    sample.far = { self: SELF, computers: there(sample) };
  },
});

type Told = Pick<View, "page">;
/** The main process tells how the computers are now. */
const turn = ({ page }: Told, ref: string, state: Computer["state"]): Promise<void> =>
  page.evaluate(
    ({ ref, state }) => {
      const { sample, send } = window.harness;
      const { self, computers: all } = sample.far!;
      const one = all.find(({ computer }) => computer.ref === ref)!;
      one.computer = { ...one.computer, state };
      const computers = all.map(({ computer }) => computer);
      send({ type: "computers", computers, offer: null, self });
      if (state === "connected") send({ type: "farNews", computer: ref, seq: one.state.seq });
    },
    { ref, state },
  );
export const goesAway = (view: Told, { ref }: Computer): Promise<void> => turn(view, ref, "away");
export const comesBack = (view: Told, { ref }: Computer): Promise<void> =>
  turn(view, ref, "connected");

/** Something changes there, and its host tells the news of it. */
export const putThere = (
  { page }: Told,
  { ref }: Computer,
  { answers = {}, ...change }: Partial<FarSample["state"]> & { answers?: Record<string, Canned> },
): Promise<void> =>
  page.evaluate(
    ({ ref, change, answers }) => {
      const { sample, send } = window.harness;
      const one = sample.far!.computers.find(({ computer }) => computer.ref === ref)!;
      Object.assign(one.answers, answers);
      one.state = { ...one.state, ...change, seq: one.state.seq + 1 };
      send({ type: "farNews", computer: ref, seq: one.state.seq });
    },
    { ref, change, answers },
  );
/** Another answer from now on, of which there are no news. */
export const answerThere = (
  { page }: Told,
  { ref }: Computer,
  answers: Record<string, Canned>,
): Promise<void> =>
  page.evaluate(
    ({ ref, answers }) => {
      const one = window.harness.sample.far!.computers.find(
        ({ computer }) => computer.ref === ref,
      )!;
      Object.assign(one.answers, answers);
    },
    { ref, answers },
  );

/** What went to a method, and to which computer: null for the one of the window. */
export async function askedOf(
  view: Pick<View, "log">,
  method: string,
): Promise<{ to: string | null; params: Record<string, unknown> }[]> {
  return (await view.log()).flatMap((one) => {
    if (one.kind !== "call" || one.method !== method) return [];
    const { change: _change, ...params } = one.params;
    return [{ to: one.computer ?? null, params }];
  });
}
/** What went to the host of a paired computer. */
export const askedThere = async (
  view: Pick<View, "log">,
  method: string,
  { ref }: Computer = NAS,
): Promise<Record<string, unknown>[]> =>
  (await askedOf(view, method)).flatMap(({ to, params }) => (to === ref ? [params] : []));

/** The controls of the parts in a place that can be used, by their names. */
export const liveIn = ({ page }: Told, place: string): Promise<string[]> =>
  page
    .locator(`${place} :is(button, input, textarea)`)
    .evaluateAll((all) =>
      all
        .filter((one) => !one.matches(":disabled") && one.getAttribute("aria-disabled") !== "true")
        .map((one) => one.ariaLabel ?? one.textContent ?? one.nodeName),
    );
/** Presses every control of a place where it stands, whatever the page says of it. */
export const pressAll = async ({ page }: Told, place: string): Promise<void> => {
  for (const one of await page.locator(`${place} :is(button, input, textarea)`).all())
    if (await one.isVisible()) await one.click({ force: true });
};
/** The line of a part whose computer is away. */
export const AWAY = {
  en: ({ name }: Computer, at = "14:31") =>
    `${name} is not connected now. This is what it had at ${at}.`,
  ko: ({ name }: Computer, at = "14:31") =>
    `${name}${name.endsWith("s") ? "가" : "이"} 지금 연결되어 있지 않습니다. ${at}에 읽은 내용입니다.`,
};
