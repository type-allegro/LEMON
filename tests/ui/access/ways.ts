// Goes the lines of `functions.ts` in one size of the window (docs/desktop.md section 15.4). Each size
// has a test file of its own, so that three run at the same time.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { AppRequest } from "../../../shared/app.ts";
import { openHarness, type Harness, type Size, type View } from "../harness.ts";
import { FUNCTIONS } from "./functions.ts";
import { addressIn, lineIn, modesOf, stepsIn, type Line, type Mode } from "./line.ts";
import { walker, type Wrong } from "./walker.ts";

interface Way {
  size: Size;
  zoom: number;
  /** Below 760 pixels a page has other ways (12.1). */
  isNarrow: boolean;
}

const WAYS = {
  whole: { size: { width: 1440, height: 900 }, zoom: 1, isNarrow: false },
  large: { size: { width: 1440, height: 900 }, zoom: 2, isNarrow: true },
  small: { size: { width: 480, height: 640 }, zoom: 1, isNarrow: true },
} as const satisfies Record<string, Way>;

interface Gone {
  line: Line;
  mode: Mode;
}

/** The lines that exist in this size, each in every mode it has. */
const linesIn = ({ isNarrow }: Way): Gone[] =>
  FUNCTIONS.filter((line) => lineIn(line, isNarrow) !== null).flatMap((line) =>
    modesOf(line).map((mode) => ({ line, mode })),
  );

const nameOf = ({ line, mode }: Gone): string =>
  `${line.name} (${line.section}, ${line.where === "setup" ? "setup" : mode})`;

interface Result {
  /** What is wrong with the focus on the way. */
  wrong: Wrong[];
  /** The way that ends too early, or what is not there at the end. */
  missing: string[];
  problems: string[];
}

/** What answers a request, and what else a person sends for one. */
const ANSWERS = ["approval.decide", "question.answer", "coderun.resolve", "coderun.approve"];

/** The made-up host ends a request that was answered, as the real one does: the news comes at once. */
const endAnswered = ({ page }: View): Promise<void> =>
  page.evaluate((methods) => {
    const real = window.lemonade.call;
    window.lemonade.call = async (method, params) => {
      const reply = await real(method, params);
      const { sample, send, answers } = window.harness;
      if (!reply.ok || !methods.includes(method) || !answers[method]) return reply;
      const named = Object.values(params ?? {});
      const seq = sample.state.seq + 1;
      const isOver = (one: AppRequest) =>
        named.includes(one.id) || ("run" in one.detail && named.includes(one.detail.run));
      const requests = sample.state.requests.filter((one) => !isOver(one));
      sample.state = { ...sample.state, seq, requests };
      setTimeout(() => send({ type: "news", seq }));
      return reply;
    };
  }, ANSWERS);

/** Loads the page again: the harness puts everything into it as at the first time. */
async function renew({ page, problems }: View): Promise<void> {
  problems.length = 0;
  await page.reload();
  await page.locator(".app-screen > *").first().waitFor({ state: "attached" });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await page.evaluate(() => document.fonts.ready);
}

/** These are asked while a window loads. Every other answer is asked for after a key. */
const ASKED_AT_ONCE = /^(app\.state|changes\.)/;

const numbers = new WeakMap<object, number>();
let last = 0;
const numberOf = (one: unknown): string => {
  if (typeof one !== "function" && (typeof one !== "object" || one === null)) return String(one);
  if (!numbers.has(one)) numbers.set(one, (last += 1));
  return `#${numbers.get(one)}`;
};

/** What a window of this line is opened with, and what its host answers later. */
function startOf({ line, mode }: Gone) {
  const { answers = {}, ...open } = line.open ?? {};
  const isLater = !open.host && !Object.keys(answers).some((method) => ASKED_AT_ONCE.test(method));
  const start = { ...open, ...(!isLater && { answers }), address: addressIn(line, mode) };
  const words = Object.entries(start).map(([name, value]) => `${name} ${numberOf(value)}`);
  // What happens in a window is told to its host as well, which does not forget it.
  const name = line.happens ? `only ${nameOf({ line, mode })}` : words.sort().join(", ");
  return { name, start, later: isLater ? answers : {} };
}

/**
 * The windows of one size. To open one takes twice as long as to load it again, and most lines begin
 * in the same few, so a window whose walk is over is loaded again for the next line that starts there.
 */
class Windows {
  readonly #free = new Map<string, View[]>();
  /** How many lines are still to come, by where they start. */
  readonly #left = new Map<string, number>();
  readonly #way: Way;

  constructor(way: Way, lines: readonly Gone[]) {
    this.#way = way;
    for (const gone of lines) this.#count(startOf(gone).name, 1);
  }

  #count(name: string, by: number): number {
    const left = (this.#left.get(name) ?? 0) + by;
    this.#left.set(name, left);
    return left;
  }

  get isNarrow(): boolean {
    return this.#way.isNarrow;
  }

  async take(harness: Harness, gone: Gone): Promise<View> {
    const { name, start, later } = startOf(gone);
    const { size, zoom } = this.#way;
    this.#count(name, -1);
    const free = this.#free.get(name)?.pop();
    if (free) await renew(free);
    const view = free ?? (await harness.open({ ...start, size, zoom }));
    for (const [method, answer] of Object.entries(later)) await view.answer(method, answer);
    return view;
  }

  /** A window in which something went wrong is not used again. */
  async leave(gone: Gone, view: View, isWell: boolean): Promise<void> {
    const { name } = startOf(gone);
    const free = this.#free.get(name) ?? [];
    if (isWell && free.length < (this.#left.get(name) ?? 0)) this.#free.set(name, [...free, view]);
    else await view.close();
  }
}

/** Goes one line in a window that nobody has touched. */
async function goLine(harness: Harness, gone: Gone, windows: Windows): Promise<Result> {
  const view = await windows.take(harness, gone);
  let isWell = false;
  try {
    const result = await walkIn(view, gone.line, windows.isNarrow);
    isWell = result.wrong.length + result.missing.length + result.problems.length === 0;
    return result;
  } finally {
    await windows.leave(gone, view, isWell);
  }
}

async function walkIn(view: View, line: Line, isNarrow: boolean): Promise<Result> {
  await endAnswered(view);
  await line.happens?.(view);
  const here = lineIn(line, isNarrow);
  if (!here) throw new Error(`${line.name} does not exist in this width`);
  const walk = await walker(view, here.end);
  const missing: string[] = [];
  try {
    await walk.go(stepsIn(here.way, isNarrow));
    missing.push(...(await walk.missing(here.end)));
  } catch (error) {
    missing.push(error instanceof Error ? error.message : String(error));
  }
  return { wrong: walk.wrong, missing, problems: [...view.problems] };
}

const said = ({ what, at, detail }: Wrong) => `${what}: ${at}, ${detail}`;

/** A test for each line in each mode it has, in one size of the window. */
export function testWays(name: keyof typeof WAYS): void {
  const way = WAYS[name];
  const lines = linesIn(way);
  const windows = new Windows(way, lines);
  let harness: Harness;
  let opened: Promise<Harness> | undefined;
  before(async () => {
    harness = await (opened = openHarness());
  });
  // With a filter that leaves no test here, it is not open yet.
  after(async () => (await opened)?.close());
  describe(`every function works with the keyboard alone, ${name}`, { concurrency: 5 }, () => {
    for (const gone of lines)
      test(nameOf(gone), async () => {
        const { wrong, missing, problems } = await goLine(harness, gone, windows);
        // The ring around a whole list is looked at by itself in focus.test.mjs.
        const met = wrong.filter(({ what }) => what !== "wholeRing").map(said);
        assert.deepEqual([...missing, ...met, ...problems], []);
      });
  });
}
