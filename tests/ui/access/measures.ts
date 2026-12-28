// Every whole window with everything twice as large, and in the smallest window (docs/desktop.md
// sections 12.1 and 15.4): nothing is cut, covered, over something else or off the screen, everything
// can be read, and every control has a name and a ring that is seen. The other parts of the tests
// measure both themes at 100%. Each language has a test file of its own.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Locator, Page } from "playwright";
import { openHarness, WINDOW, type Harness, type Size, type View } from "../harness.ts";
import { measure, measureControls, type Finding, type MeasureOptions } from "../measure.ts";
import type { Language } from "../sample.ts";
import type { Shot } from "../table.ts";
import { openShot, settledTree, WINDOWS } from "./windows.ts";

/** The window as a person has it at the end, in its own pixels: 1440 × 900 at 200% is half of it. */
const SIZES: Record<string, { zoom: number; size: Size }> = {
  "at 200%": { zoom: 2, size: { width: 720, height: 450 } },
  "at 480 × 640": { zoom: 1, size: { width: 480, height: 640 } },
};
/** What the drafts dim: what is off, a step that was dropped, and what a file is not concerned by. */
const QUIET = [
  ...[":disabled", "[data-disabled]", ".ui-choice:has(:disabled)"],
  ...[".lite-dropped *", ".lite-reason-went *"],
  ...["[data-dim] *", "[data-ghost] *", ".map-line *"],
  // The ring of the chosen file lies in the box of its name, and is no ground the name stands on.
  ".map-name[data-chosen] *",
].join(", ");

/**
 * A window gets to its state at its own size, as some states are made on a map or in a tree that a
 * small one does not have. Then a person makes it smaller, or what is in it larger.
 */
async function openSmall(
  harness: Harness,
  shot: Shot,
  { zoom, size }: { zoom: number; size: Size },
  language: Language,
): Promise<View> {
  const own = shot.size ?? WINDOW;
  // The harness divides by the zoom: only the number of pixels in one is to be that of the zoom.
  const view = await openShot(harness, shot, {
    ...{ language, zoom },
    size: { width: own.width * zoom, height: own.height * zoom },
  });
  // The pointer that made the state is not over something else afterwards.
  await view.page.mouse.move(0, 0);
  await view.page.setViewportSize(size);
  await settledTree(view);
  return view;
}

/** What is behind a layer is measured in the window without it. */
const TOPMOST = [".ui-menu", "[role=dialog]", "body"];
const topmost = async ({ page }: View): Promise<string> => {
  for (const layer of TOPMOST) if (await page.locator(layer).first().isVisible()) return layer;
  return "body";
};

/** Runs in the page: where a thing begins, in the words of the measure. */
const placeOf = (one: Element): string => {
  const { x, y } = one.getBoundingClientRect();
  return `at ${Math.round(x)}, ${Math.round(y)}`;
};

/** The icons that begin at these places, found before anything is scrolled. */
async function iconsAt(page: Page, places: readonly string[]): Promise<Map<string, Locator>> {
  const found = new Map<string, Locator>();
  if (places.length === 0) return found;
  const icons = page.locator("svg");
  for (const icon of await icons.all()) {
    const place = await icon.evaluate(placeOf);
    if (places.includes(place)) found.set(place, icon);
  }
  return found;
}

/** The measure names a longer text by its first letters. */
const NAMED = 60;

/**
 * Of a text that the edge of a scrolled box cuts through only some pixels are seen, and their
 * contrast says nothing. An icon there is partly off the screen. Both are measured again where all of
 * them is seen.
 */
async function measureWhole(page: Page, options: MeasureOptions): Promise<Finding[]> {
  const found = await measure(page, options);
  const isPale = ({ kind }: Finding) => kind === "contrast";
  const isOff = ({ kind }: Finding) => kind === "offscreen";
  const icons = await iconsAt(
    page,
    found.filter(isOff).map(({ detail }) => detail),
  );
  const left = found.filter((one) => !isPale(one) && !icons.has(one.detail));
  for (const icon of icons.values()) {
    await icon.evaluate((one) => one.scrollIntoView({ block: "center" }));
    const place = await icon.evaluate(placeOf);
    left.push(
      ...(await measure(page, options)).filter((one) => isOff(one) && one.detail === place),
    );
  }
  for (const { what } of found.filter(isPale)) {
    const text = page.getByText(what, { exact: what.length < NAMED });
    await text.first().evaluate((one) => one.scrollIntoView({ block: "center" }));
    left.push(...(await measure(page, options)).filter((one) => isPale(one) && one.what === what));
  }
  return left;
}

/**
 * The timeline has little room in these, and its last row goes while the measure is at the one before
 * it: only the rows on screen are drawn. The rows are measured in the other windows, and here all
 * around them.
 */
const AROUND_THE_ROWS = [".ui-title", ".pro-work", ".pro-status"];
const FEW_ROWS: Record<string, readonly string[]> = {
  "at 200%": ["pro-two", "pro-failed"],
  "at 480 × 640": ["pro-lost"],
};

const said = ({ kind, what, detail }: Finding) => `${kind}: ${what} ${detail}`.trim();

export function testMeasures(language: Language): void {
  let harness: Harness;
  let opened: Promise<Harness> | undefined;
  before(async () => {
    harness = await (opened = openHarness());
  });
  // With a filter that leaves no test here, it is not open yet.
  after(async () => (await opened)?.close());
  for (const [name, size] of Object.entries(SIZES))
    describe(`every window can be read and used ${name}, ${language}`, { concurrency: 4 }, () => {
      for (const shot of WINDOWS)
        test(shot.name, async () => {
          const view = await openSmall(harness, shot, size, language);
          try {
            const within = await topmost(view);
            const texts = await measureWhole(view.page, { within, quiet: QUIET });
            const isLow = FEW_ROWS[name]?.includes(shot.name);
            const controls: Finding[] = [];
            for (const part of isLow ? AROUND_THE_ROWS : [within])
              controls.push(...(await measureControls(view.page, { within: part })));
            assert.deepEqual([...texts, ...controls].map(said), []);
          } finally {
            await view.close();
          }
        });
    });
}
