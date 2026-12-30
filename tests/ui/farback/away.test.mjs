// The part of a paired computer at an earlier moment while that computer is away
// (docs/canvas-timeline.md section 15.5): it stays as it was read, without colour, with the time it was
// read last, and nothing in it can be pressed.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled } from "../bench/open.ts";
import { button, word } from "../bench/words.ts";
import { openHarness } from "../harness.ts";
import {
  buttonsOf,
  goes,
  linesOf,
  NAS,
  partOf,
  preview,
  sent,
  STUDIO,
  TWO,
  withBack,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** A window in which every list has room for all it has. */
const TALL = { size: { width: 1440, height: 1500 } };
const within = (options, run) => withBack(harness, options, run);
const AWAY = {
  en: "nas is not connected now. This is what it had at 14:31.",
  ko: "nas가 지금 연결되어 있지 않습니다. 14:31에 읽은 내용입니다.",
};
/** What went to a paired computer about its folder. */
const asked = async (view) => {
  const all = [];
  for (const method of ["changes.list", "revert.preview", "revert.apply", "branch.at"])
    all.push(...(await sent(view, method)).filter(([to]) => to !== null));
  return all;
};
const pressAll = async (part) => {
  for (const one of await part.getByRole("button").all()) await one.click({ force: true });
};

describe("a computer that goes away", { concurrency: 2 }, () => {
  for (const language of ["en", "ko"])
    test(`keeps its part as it was read, and says since when: ${language}`, () =>
      within({ language, ...TALL }, async (view, page) => {
        const lines = await linesOf(partOf(view));
        const before = await asked(view);
        await goes(view, NAS, "away");
        await partOf(view).getByText(AWAY[language], { exact: true }).waitFor();
        assert.deepEqual(await linesOf(partOf(view)), lines);
        assert.equal(
          await partOf(view).evaluate((one) => getComputedStyle(one).filter),
          "grayscale(1)",
        );
        assert.deepEqual(
          (await buttonsOf(partOf(view))).map(([, isOn]) => isOn),
          [false, false],
        );
        await pressAll(partOf(view));
        await settled(view);
        // It is asked nothing, and the folder here goes on.
        assert.deepEqual(await asked(view), before);
        assert.ok(await button(page, language, "time.past.go").isEnabled());
        assert.ok(await button(page, language, "time.branch.here").isEnabled());
      }));

  test("gives its buttons the reason, and the focus stays in the part", () =>
    within({}, async (view, page) => {
      await partOf(view).getByRole("button").first().focus();
      await goes(view, NAS, "away");
      await partOf(view).getByText(AWAY.en).waitFor();
      const said = await partOf(view)
        .getByRole("button")
        .evaluateAll((all) =>
          all.map(
            (one) =>
              document.getElementById(one.getAttribute("aria-describedby") ?? "")?.textContent,
          ),
        );
      assert.deepEqual(said, [AWAY.en, AWAY.en]);
      assert.equal(
        await page.evaluate(() => document.activeElement?.ariaLabel),
        "Going back on nas",
      );
    }));

  test("keeps what its host said of the undo", () => {
    const there = { "revert.preview": preview({ pause: { sessions: [4] } }) };
    const said = "An agent still works on these files. It is paused first.";
    return within({ there }, async (view) => {
      await goes(view, NAS, "away");
      await partOf(view).getByText(AWAY.en).waitFor();
      assert.ok(await partOf(view).getByText(said).isVisible());
    });
  });

  test("is asked again when it is back, and then can go back", () =>
    within({}, async (view) => {
      await goes(view, NAS, "away");
      await partOf(view).getByText(AWAY.en).waitFor();
      const before = await asked(view);
      await goes(view, NAS, "connected");
      await settled(view);
      assert.equal(await partOf(view).getByText(AWAY.en).count(), 0);
      assert.ok((await asked(view)).length > before.length);
      await partOf(view).getByRole("button").first().click();
      await partOf(view).getByText("Went back to 14:18 on nas").waitFor();
    }));

  test("takes nothing from another one", () =>
    within({ moves: TWO }, async (view) => {
      await goes(view, NAS, "away");
      await partOf(view).getByText(AWAY.en).waitFor();
      assert.deepEqual(
        (await buttonsOf(partOf(view, STUDIO))).map(([, isOn]) => isOn),
        [true, true],
      );
      assert.equal(await partOf(view, STUDIO).getAttribute("data-away"), null);
    }));
});

test("one that is away from the start has the work that was read of it, and nothing to press", () =>
  within({}, async (view, page) => {
    await goes(view, NAS, "away");
    await page.keyboard.press("ArrowLeft");
    await settled(view);
    await partOf(view).getByText(AWAY.en).waitFor();
    assert.ok((await linesOf(partOf(view))).length > 0);
    // Nobody could say what an undo since this moment would do, and that is no failure of it.
    assert.equal(await partOf(view).getByRole("status").count(), 0);
  }));

test("without the host of this computer no folder can go back, and the column says so once", () =>
  within({}, async (view, page) => {
    await view.send({ type: "host", host: { state: "away" } });
    await page.locator(".tl-rw").getByText(word("en", "time.past.away")).waitFor();
    assert.deepEqual(
      (await buttonsOf(page.locator(".tl-rw"))).map(([, isOn]) => isOn),
      [false, false, false, false],
    );
    await pressAll(partOf(view));
    assert.deepEqual(await sent(view, "revert.apply"), []);
  }));
