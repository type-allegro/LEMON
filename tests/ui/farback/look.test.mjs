// The column at an earlier moment with a paired computer in every state, measured: contrast, small
// letters, text that is cut or covered, and a name and a visible focus for every control. And its height
// (docs/canvas-timeline.md section 15.5): the lists give way, and the buttons stay in view.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openThen, PART, refused, SCENE } from "../bench/branched.ts";
import { settled } from "../bench/open.ts";
import { QUIET } from "../bench/words.ts";
import { askedOf } from "../farwork/there.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { momentOf } from "../story/engine.ts";
import { eventsOf } from "../story/events.ts";
import { openState, STATES } from "./states.ts";
import { linesOf, NAS, ownLines, partOf, THERE, timeAt, withBack } from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What a computer that is away has is dimmed on purpose, as its label is everywhere. */
const DIMMED = `${QUIET}, .where[data-away], .where[data-away] *`;
const LOOKS = {
  bench: [
    ["en", "light"],
    ["ko", "dark"],
  ],
  wide: [
    ["en", "dark"],
    ["ko", "light"],
  ],
  narrow: [
    ["en", "dark"],
    ["ko", "light"],
  ],
};
for (const [place, looks] of Object.entries(LOOKS))
  describe(place, { concurrency: 4 }, () => {
    for (const [language, theme] of looks)
      for (const state of Object.keys(STATES))
        test(`${state}: ${language}, ${theme}`, async () => {
          const view = await openState(harness, state, { place, language, theme });
          try {
            assert.deepEqual(await measure(view.page, { within: PART, quiet: DIMMED }), []);
            assert.deepEqual(await measureControls(view.page, { within: PART }), []);
            // One dark button at most, and it is the one of this computer.
            const dark = view.page.locator(`${PART} .kit-btn-dark`);
            assert.equal(await dark.count(), 1);
            assert.equal(await view.page.locator(".tl-rw-there .kit-btn-dark").count(), 0);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });

/** Whether each button of the column is whole in it. */
const seenIn = (page) =>
  page.evaluate((part) => {
    const column = document.querySelector(".tl-right").getBoundingClientRect();
    return [...document.querySelectorAll(`${part} .tl-answers button`)].map((one) => {
      const { top, bottom } = one.getBoundingClientRect();
      return top >= column.top && bottom <= column.bottom;
    });
  }, PART);
/** The person moves the bar between the code and the board. */
const share = (page, split) =>
  page.evaluate(async (split) => {
    (await window.harness.app.timeline()).useTimeline.getState().set({ split });
  }, split);
const heightOf = async (page) => (await page.locator(".tl-right").boundingBox()).height;

describe("the height of the column", { concurrency: 2 }, () => {
  for (const state of ["ready", "refused", "pauses", "cannot", "waits", "went", "away", "none"])
    for (const language of ["en", "ko"])
      test(`leaves the buttons of both folders in view: ${state}, ${language}`, async () => {
        const view = await openState(harness, state, { language });
        try {
          assert.deepEqual(await seenIn(view.page), [true, true, true, true]);
        } finally {
          await view.close();
        }
      });

  test("is shared by the lists, which say how many more there are, and grow with it", () =>
    withBack(harness, {}, async (view, page) => {
      const read = async () => [await ownLines(page), await linesOf(partOf(view))];
      const more = (lines) => lines.map((line) => /and (\d+) more/.exec(line)?.[1] ?? "0");
      let [own, there] = await read();
      assert.deepEqual([own.length, there.length], [2, 2]);
      assert.deepEqual(
        [more(own), more(there)],
        [
          ["0", "3"],
          ["0", "0"],
        ],
      );
      await share(page, 0.75);
      await settled(view);
      [own, there] = await read();
      assert.deepEqual([own.length, there.length], [5, 2]);
      assert.deepEqual(await seenIn(page), [true, true, true, true]);
      assert.ok(!(await page.locator(PART).evaluate((one) => one.matches(".tl-rw-tight"))));
    }));

  test("at its smallest leaves each list a line, and every button can be come to", () => {
    // The bar can be dragged up until the column has this little.
    return withBack(harness, {}, async (view, page) => {
      await share(page, 0);
      await settled(view);
      assert.ok((await heightOf(page)) < 200);
      assert.deepEqual(
        [(await ownLines(page)).length, (await linesOf(partOf(view))).length],
        [1, 1],
      );
      assert.deepEqual(await measure(page, { within: PART, quiet: DIMMED }), []);
      const buttons = page.locator(`${PART} .tl-answers button`);
      for (let i = 0; i < 4; i += 1) {
        await buttons.nth(i).focus();
        assert.ok((await seenIn(page))[i], `button ${i} is out of view with the focus on it`);
      }
      // What comes of a press is seen there too.
      await buttons.nth(2).click();
      const went = partOf(view).getByText("Went back to 14:18 on nas");
      await went.waitFor();
      const column = await page.locator(".tl-right").boundingBox();
      const line = await went.boundingBox();
      assert.ok(line.y >= column.y && line.y + line.height <= column.y + column.height);
    });
  });

  test("brings what its host said of a press into view, with the buttons below it", () => {
    const why = "The folder changed since. Look at it again and press once more.";
    return withBack(harness, { there: { "revert.apply": refused(why) } }, async (view, page) => {
      await share(page, 0);
      await settled(view);
      await partOf(view).getByRole("button").first().click();
      await partOf(view).getByRole("status").getByText(why).waitFor();
      await settled(view);
      assert.deepEqual((await seenIn(page)).slice(2), [true, true]);
      const head = await page.locator(".tl-ptab").last().boundingBox();
      const said = await partOf(view).getByRole("status").boundingBox();
      assert.ok(said.y >= head.y + head.height, "the head of the column covers what is said");
    });
  });

  test("brings a part into view as a whole where it has room", async () => {
    const view = await openState(harness, "tallest");
    try {
      const column = await view.page.locator(".tl-rw").boundingBox();
      const part = await partOf(view).boundingBox();
      assert.ok(part.y >= column.y && part.y + part.height <= column.y + column.height);
    } finally {
      await view.close();
    }
  });

  for (const place of ["wide", "narrow"])
    test(`grows with the parts in the other places, and the board begins below: ${place}`, async () => {
      const view = await openState(harness, "tallest", { place });
      try {
        const { page } = view;
        const [part, last] = await page.evaluate(() => {
          const card = document.querySelector(".tl-wide-then, .tl-n-then").getBoundingClientRect();
          const all = document.querySelectorAll(".tl-rw-made");
          return [card.bottom, all[all.length - 1].getBoundingClientRect().bottom];
        });
        assert.ok(last <= part, `the branch ends at ${last}, its card at ${part}`);
        assert.equal(await page.locator(".tl-rw-made").count(), 2);
        assert.equal(await page.locator(`${PART} [role=status]`).count(), 2);
      } finally {
        await view.close();
      }
    });
});

/** The picture of the column as it is on the screen. */
const pictureOf = async (view) => {
  await view.page.evaluate(() => document.activeElement?.blur());
  await view.page.mouse.move(0, 0);
  await view.page.waitForTimeout(300);
  return (await view.page.locator(PART).locator("..").screenshot()).toString("base64");
};
describe("nothing changes on screen for a computer without work after the moment", () => {
  const edit = eventsOf(momentOf(SCENE)).find(({ event }) => event.kind === "edit").event;
  for (const place of ["bench", "wide", "narrow"])
    for (const [language, theme] of [
      ["en", "light"],
      ["ko", "dark"],
    ])
      test(`${place}: ${language}, ${theme}`, async () => {
        const options = { place, language, theme };
        const alone = await openThen(harness, options);
        const before = await pictureOf(alone);
        await alone.close();
        // Somebody saved a file there earlier on that day.
        const at = timeAt("14:05");
        const change = ({ far }) => {
          far.computers[0].events[THERE] = [
            { ...edit, id: 1, call: null, actor: "person", step: null, at, until: at },
          ];
        };
        const moves = [{ on: NAS, convs: [] }];
        await withBack(harness, { ...options, moves, change }, async (view) => {
          assert.ok((await askedOf(view, "app.events")).some(([to]) => to === NAS.ref));
          assert.ok((await pictureOf(view)) === before, "the pictures of the column differ");
        });
      });
});
