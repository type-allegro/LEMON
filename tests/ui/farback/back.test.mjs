// Going back to an earlier moment in the folder of a paired computer (docs/canvas-timeline.md section
// 15.5): whose work the column lists, what goes to which computer, and what stands there afterwards.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { refused, rested, THEN } from "../bench/branched.ts";
import { pass, settled } from "../bench/open.ts";
import { button, clock } from "../bench/words.ts";
import { happensOn } from "../farwork/there.ts";
import { openHarness } from "../harness.ts";
import { momentOf } from "../story/engine.ts";
import { callOf, eventsOf } from "../story/events.ts";
import {
  answers,
  buttonsOf,
  goes,
  heard,
  HERE,
  linesOf,
  listen,
  NAS,
  ONE,
  ownLines,
  partOf,
  preview,
  sent,
  STUDIO,
  THERE,
  timeAt,
  TWO,
  UNDO,
  withBack,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** A window in which every list has room for all it has. */
const TALL = { size: { width: 1440, height: 1500 } };
/** Two presses that are closer to each other count as one (ui/state/decide.ts). */
const NEXT = 750;
const within = (options, run) => withBack(harness, options, run);
const go = (part) => part.getByRole("button", { name: "Go back to here on nas", exact: true });
const chosenAt = (page) =>
  page.evaluate(async () => (await window.harness.app.timeline()).useTimeline.getState().at);
/** Goes to another moment and waits until the line has rested there. */
const look = async (view, at) => {
  await view.page.evaluate(
    async (at) => (await window.harness.app.timeline()).useTimeline.getState().set({ at }),
    at,
  );
  await rested(view);
};
const WENT = "Went back to 14:18 on nas";

/** What was done in the story, and the last file that was saved of what is on the paired computer. */
const story = eventsOf(momentOf("pro-rewind")).map(({ event }) => event);
const saved = story.findLast(({ kind, call }) => kind === "edit" && call === callOf("t2"));
const timesOf = (clock) => ({ at: timeAt(clock) - 1000, until: timeAt(clock) });

describe("whose work is lost", { concurrency: 2 }, () => {
  test("stands under the computer it was done on, that of this one first", () =>
    within({ ...TALL, moves: TWO }, async (view, page) => {
      const all = await ownLines(page);
      assert.deepEqual(
        all.map((line) => line.slice(-5)),
        ["14:23", "14:24", "14:28", "14:29"],
      );
      const there = page.locator(".tl-rw-there");
      assert.deepEqual(await there.locator(".where").allInnerTexts(), ["nas", "studio"]);
      const times = [];
      for (const on of [NAS, STUDIO])
        times.push((await linesOf(partOf(view, on))).map((line) => line.slice(-5)));
      assert.deepEqual(times, [["14:26", "14:28"], ["14:30"]]);
      // One heading and one sentence are for all of them.
      assert.equal(await page.locator(".tl-rw h4").count(), 1);
    }));

  test("stands under both computers when they worked on one step", () => {
    const { step } = story.find(
      ({ kind, call, until }) =>
        kind === "edit" && call === callOf("t1") && until > timeAt("14:18"),
    );
    const change = ({ far }) => {
      const { events } = far.computers[0];
      events[THERE].push({ ...saved, id: 900, step, ...timesOf("14:20") });
    };
    return within({ ...TALL, change }, async (view, page) => {
      const names = (lines) => lines.map((line) => line.slice(0, -6));
      const [here, there] = [names(await ownLines(page)), names(await linesOf(partOf(view)))];
      assert.equal(there.length, 3);
      assert.equal(there.filter((name) => here.includes(name)).length, 1);
    });
  });

  test("has no group of a computer that did nothing after the moment", () => {
    const change = ({ far }) => {
      const { events } = far.computers[1];
      events[THERE] = events[THERE].filter(
        ({ until }) => until !== null && until < timeAt("14:18"),
      );
    };
    return within({ moves: TWO, change }, async (_, page) => {
      assert.deepEqual(await page.locator(".tl-rw-there .where").allInnerTexts(), ["nas"]);
    });
  });
});

describe("going back there", { concurrency: 2 }, () => {
  test("asks that computer what an undo of everything since would do, by the project there", () =>
    within({}, async (view, page) => {
      const at = await chosenAt(page);
      const scope = { since: Math.floor(at) + 1 };
      const ofThere = (all) => all.filter(([to]) => to !== null);
      assert.deepEqual(ofThere(await sent(view, "changes.list")), [
        [NAS.ref, { workspace: THERE, scope }],
      ]);
      const [[to, { workspace, target }], ...more] = ofThere(await sent(view, "revert.preview"));
      assert.deepEqual([to, workspace, target.scope, more], [NAS.ref, THERE, scope, []]);
      assert.deepEqual(await sent(view, "revert.apply"), []);
    }));

  test("undoes the files there once, and leaves the folder here and the moment alone", () =>
    within({}, async (view, page) => {
      await listen(page);
      const at = await chosenAt(page);
      await go(partOf(view)).dblclick();
      await partOf(view).getByText(WENT).waitFor();
      assert.deepEqual(await sent(view, "revert.apply"), [
        [NAS.ref, { workspace: THERE, ...UNDO, retire: [] }],
      ]);
      assert.equal(await chosenAt(page), at);
      assert.equal(await clock(page), THEN);
      // The line stands in the place of the list, and nothing is left to do there.
      assert.equal(await partOf(view).locator(".tl-lst").count(), 0);
      assert.deepEqual(await buttonsOf(partOf(view)), [
        ["Go back to here on nas", false],
        ["New branch from here on nas", false],
      ]);
      assert.ok((await ownLines(page)).length > 0);
      assert.ok(await button(page, "en", "time.past.go").isEnabled());
      await pass(page, 1500);
      assert.deepEqual(await heard(page), [WENT]);
    }));

  test("lists what was saved there since then, once there is more", () =>
    within(TALL, async (view, page) => {
      await go(partOf(view)).click();
      await partOf(view).getByText(WENT).waitFor();
      // Anything else that happens there changes nothing in the folder.
      const next = { ...saved, id: 901, ...timesOf("14:31") };
      await happensOn(view, NAS, [{ ...next, kind: "read" }]);
      await settled(view);
      assert.ok(await partOf(view).getByText(WENT).isVisible());
      await happensOn(view, NAS, [{ ...next, id: 902 }]);
      await partOf(view).locator(".tl-lst").waitFor();
      assert.equal(await partOf(view).getByText(WENT).count(), 0);
      assert.equal((await linesOf(partOf(view))).length, 1);
      await settled(view);
      assert.ok(await go(partOf(view)).isEnabled());
      await pass(page, NEXT);
      await go(partOf(view)).click();
      await partOf(view).getByText(WENT).waitFor();
      assert.equal((await sent(view, "revert.apply")).length, 2);
    }));

  test("is still said when the person comes back to the moment", () =>
    within({}, async (view, page) => {
      await go(partOf(view)).click();
      await partOf(view).getByText(WENT).waitFor();
      const at = await chosenAt(page);
      await look(view, at - 120_000);
      assert.equal(await partOf(view).getByText(WENT).count(), 0);
      assert.ok((await linesOf(partOf(view))).length > 0);
      await look(view, at);
      assert.ok(await partOf(view).getByText(WENT).isVisible());
      assert.equal((await sent(view, "revert.apply")).length, 1);
    }));

  test("keeps the focus in its part, with the keys alone", () =>
    within({}, async (view, page) => {
      const focused = () => page.evaluate(() => document.activeElement?.ariaLabel);
      await button(page, "en", "time.branch.here").focus();
      await page.keyboard.press("Tab");
      assert.equal(await focused(), "Go back to here on nas");
      await page.keyboard.press("Space");
      await partOf(view).getByText(WENT).waitFor();
      assert.equal(await focused(), "Going back on nas");
      assert.equal(await clock(page), THEN);
    }));

  test("holds the focus while it waits, and neither of both can be pressed again", () =>
    within({ there: { "revert.apply": { never: true } } }, async (view, page) => {
      await go(partOf(view)).focus();
      await page.keyboard.press("Enter");
      await settled(view);
      assert.deepEqual(await buttonsOf(partOf(view)), [
        ["Go back to here on nas", false],
        ["New branch from here on nas", false],
      ]);
      assert.equal(
        await page.evaluate(() => document.activeElement?.ariaLabel),
        "Go back to here on nas",
      );
      await pass(page, NEXT);
      await page.keyboard.press("Enter");
      assert.equal((await sent(view, "revert.apply")).length, 1);
      // The folder here is another matter.
      assert.ok(await button(page, "en", "time.past.go").isEnabled());
    }));

  test("asks again at the news of that computer, and this one is not asked for it", () =>
    within({}, async (view) => {
      const before = await sent(view, "changes.list");
      await happensOn(view, NAS, [{ ...saved, id: 903, ...timesOf("14:31") }]);
      await settled(view);
      const news = (await sent(view, "changes.list")).slice(before.length);
      assert.deepEqual(
        news.map(([to]) => to),
        [NAS.ref],
      );
    }));
});

test("the button of this computer leaves every other folder alone", () =>
  within({ moves: TWO }, async (view, page) => {
    await button(page, "en", "time.past.go").click();
    await settled(view);
    assert.deepEqual(
      (await sent(view, "revert.apply")).map(([to, { workspace }]) => [to, workspace]),
      [[null, HERE]],
    );
    assert.equal(await chosenAt(page), null);
  }));

test("one press goes back on one of several computers", () =>
  within({ moves: TWO }, async (view) => {
    await partOf(view, STUDIO)
      .getByRole("button", { name: "Go back to here on studio", exact: true })
      .click();
    await partOf(view, STUDIO).getByText("Went back to 14:18 on studio").waitFor();
    assert.deepEqual(
      (await sent(view, "revert.apply")).map(([to]) => to),
      [STUDIO.ref],
    );
    assert.equal((await linesOf(partOf(view, NAS))).length > 0, true);
  }));

describe("what is said there", { concurrency: 2 }, () => {
  test("which conversations are paused first", () => {
    const there = { "revert.preview": preview({ pause: { sessions: [4, 5] } }) };
    return within({ there, moves: ONE }, async (view, page) => {
      const said = "2 agents still work on these files. They are paused first.";
      assert.ok(await partOf(view).getByText(said).isVisible());
      assert.equal(await page.locator(".tl-rw").getByText(said).count(), 1);
    });
  });

  test("why its host refuses the undo, and then nothing can be pressed there", () => {
    const text = "src/csv.mjs has a later change that LEMON did not record.";
    const refusal = { code: "", args: {}, text };
    const there = { "revert.preview": preview({ ok: false, refusal }) };
    return within({ there }, async (view, page) => {
      assert.ok(await partOf(view).getByRole("status").getByText(text).isVisible());
      assert.deepEqual(
        (await buttonsOf(partOf(view))).map(([, isOn]) => isOn),
        [false, false],
      );
      assert.ok(await button(page, "en", "time.past.go").isEnabled());
      assert.equal(await page.locator(".tl-rw").getByText(text).count(), 1);
    });
  });

  test("a refusal of the press, after which the next one goes out with a new preview", () => {
    const why = "The folder changed since. Look at it again and press once more.";
    return within({ there: { "revert.apply": refused(why) } }, async (view, page) => {
      await listen(page);
      const before = await sent(view, "revert.preview");
      await go(partOf(view)).click();
      await partOf(view).getByRole("status").getByText(why).waitFor();
      await settled(view);
      assert.equal(await page.locator(".tl-rw").getByText(why).count(), 1);
      const asked = (await sent(view, "revert.preview")).slice(before.length);
      assert.deepEqual(
        asked.map(([to]) => to),
        [NAS.ref],
      );
      assert.ok((await linesOf(partOf(view))).length > 0);
      assert.deepEqual(await heard(page), [why]);
      await answers(view, NAS, "revert.apply", { result: { revert: "r-2", files: [] } });
      await pass(page, NEXT);
      await go(partOf(view)).click();
      await partOf(view).getByText(WENT).waitFor();
      assert.equal(await page.getByText(why).count(), 0);
    });
  });

  test("that its files could not be read, without a word about the folder here", () => {
    const there = { "changes.list": refused("The records of this project cannot be read.") };
    return within({ there }, async (view, page) => {
      const said = partOf(view).getByRole("status");
      assert.equal(await said.innerText(), "The records of this project cannot be read.");
      assert.ok(await button(page, "en", "time.past.go").isEnabled());
    });
  });

  test("that the link was lost under the press, until the computer is back", () =>
    within({ there: { "revert.apply": { never: true } } }, async (view, page) => {
      const lost = "nas is not connected now.";
      const code = { code: "computer.refused.away", args: { name: "nas" } };
      await answers(view, NAS, "revert.apply", { error: { kind: "away", message: lost, ...code } });
      await go(partOf(view)).click();
      await partOf(view).getByRole("status").getByText(lost, { exact: true }).waitFor();
      await goes(view, NAS, "away");
      await settled(view);
      // The line of a computer that is away says it already.
      assert.equal(
        await partOf(view)
          .getByText(/not connected/)
          .count(),
        1,
      );
      await goes(view, NAS, "connected");
      await settled(view);
      assert.equal(
        await partOf(view)
          .getByText(/not connected/)
          .count(),
        0,
      );
      assert.equal(await page.locator(".tl-rw-there").count(), 1);
      assert.ok(await go(partOf(view)).isEnabled());
    }));
});

test("in Korean, with the names in Korean", () =>
  within({ language: "ko" }, async (view, page) => {
    assert.deepEqual(await buttonsOf(partOf(view)), [
      ["nas에서 여기로 되돌리기", true],
      ["nas에 여기서 새 브랜치", true],
    ]);
    await partOf(view).getByText("여기로 되돌리기", { exact: true }).click();
    await partOf(view).getByText("nas에서 14:18의 모습으로 되돌렸습니다").waitFor();
    assert.equal(await clock(page), THEN);
  }));
