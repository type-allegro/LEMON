// The commands of a step alone on a page (ui/output, docs/inside.md section 10), as the canvas and the
// timeline draw them: the row, what its `Output` reads, and each thing the record can say of it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import {
  answersOf,
  commandOf,
  FIRST,
  HERE,
  linesOf,
  LONG_COMMAND,
  LONG_LINE,
  output,
  several,
} from "./commands.ts";
import {
  EACH,
  FAILED,
  LOOKS,
  NONE,
  PASSED,
  press,
  row,
  RUNNING,
  settled,
  SHORTER,
  time,
  withPlace,
} from "./open.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const BOTH = ["canvas", "timeline"];
const SIZE = { width: 420, height: 1000 };
const withPart = (place, options, run) =>
  withPlace(harness, place, { size: SIZE, events: EACH, ...options }, run);
const linesIn = (item) => item.locator(".out-line > span").allInnerTexts();
const text = (item) => item.locator(".out-text");
const names = (out) =>
  out
    .locator("[data-command] > button")
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
const isFocused = (locator) => locator.evaluate((one) => one === document.activeElement);

const WORDS = {
  en: {
    names: [
      `Output of ${LONG_COMMAND}, Running, 14:29`,
      ...["Output of git status --short, Ended, 14:28", "Output of npm test, Failed, 14:27"],
      "Output of npm run lint, Succeeded, 14:26",
    ],
    running: ["Still running"],
    none: ["The record has no output"],
    failed: ["Exit 1", "Ran 12 s", "The first 1.2 MB are not shown"],
    passed: ["Exit 0", "Ran 1.4 s"],
  },
  ko: {
    names: [
      `${LONG_COMMAND}의 출력, 실행 중, 14:29`,
      ...["git status --short의 출력, 종료됨, 14:28", "npm test의 출력, 실패, 14:27"],
      "npm run lint의 출력, 성공, 14:26",
    ],
    running: ["아직 실행 중"],
    none: ["기록에 출력이 없습니다"],
    failed: ["종료 코드 1", "12초 실행", "앞부분 1.2 MB는 표시하지 않습니다"],
    passed: ["종료 코드 0", "1.4초 실행"],
  },
};

describe("a command", { concurrency: 3 }, () => {
  for (const place of BOTH)
    for (const language of ["en", "ko"])
      test(`says how it stands and what the record has, ${place}, ${language}`, () =>
        withPart(place, { language }, async ({ view, out }) => {
          const words = WORDS[language];
          assert.deepEqual(await names(out), words.names);
          // Nothing is read before a press.
          assert.deepEqual(await view.calls("app.output"), []);
          for (const [id, what] of [
            [RUNNING, "running"],
            [NONE, "none"],
            [FAILED, "failed"],
            [PASSED, "passed"],
          ]) {
            await press(view, out, id);
            assert.deepEqual(await linesIn(row(out, id)), words[what], what);
            assert.equal(await text(row(out, id)).count(), what === "none" ? 0 : 1, what);
          }
          assert.deepEqual(
            await view.calls("app.output"),
            [RUNNING, NONE, FAILED, PASSED].map((event) => ({ project: HERE, event })),
          );
        }));

  test("that was not let through, and one of which nobody told how it ended", () => {
    const events = [
      commandOf({ id: FIRST, text: "rm -rf dist", at: time(38), state: "denied" }),
      commandOf({ id: FIRST + 1, text: "npm run seed", at: time(37), state: "ended" }),
    ];
    return withPart("canvas", { events }, async ({ out }) => {
      assert.deepEqual(await names(out), [
        ...["Output of rm -rf dist, Denied, 14:28", "Output of npm run seed, Ended, 14:27"],
      ]);
      const marks = out.locator(".out-mark");
      assert.deepEqual(await marks.evaluateAll((all) => all.map((one) => one.dataset.tip)), [
        "Denied",
        "Ended",
      ]);
      assert.equal(await marks.nth(0).locator("[data-state='dropped']").count(), 1);
    });
  });

  test("that wrote nothing says so and has no box", () =>
    withPart(
      "timeline",
      { answers: answersOf({ [PASSED]: { text: "\n", took: 40 } }) },
      async ({ view, out }) => {
        await press(view, out, PASSED);
        assert.deepEqual(await linesIn(row(out, PASSED)), [
          "Exit 0",
          "Ran 0.1 s",
          "It wrote nothing",
        ]);
        assert.equal(await text(out).count(), 0);
      },
    ));

  test("on one line, with the whole of it at the pointer and at the focus", () =>
    withPart("timeline", { hash: "#280" }, async ({ page, out }) => {
      const command = row(out, RUNNING).locator(".out-command");
      assert.ok(await command.evaluate((one) => one.scrollWidth > one.clientWidth));
      const own = row(out, RUNNING).locator(".out-row");
      assert.equal((await own.boundingBox()).height, 28);
      await command.hover();
      await page.clock.runFor(1000).catch(() => {});
      const tip = page.locator(".ui-tooltip");
      await tip.waitFor();
      assert.equal(await tip.innerText(), LONG_COMMAND);
      await page.mouse.move(0, 0);
      await tip.waitFor({ state: "detached" });
      await page.keyboard.press("Tab");
      while (!(await isFocused(own))) await page.keyboard.press("Tab");
      await tip.waitFor();
      assert.equal(await tip.innerText(), LONG_COMMAND);
    }));
});

describe("its output", { concurrency: 3 }, () => {
  test("is folded by a second press, and read again at the next unfolding", () =>
    withPart("canvas", {}, async ({ view, out }) => {
      const own = row(out, PASSED);
      const button = own.locator(".out-row");
      assert.equal(await button.getAttribute("aria-expanded"), "false");
      await press(view, out, PASSED);
      assert.equal(await button.getAttribute("aria-expanded"), "true");
      assert.match(await text(own).innerText(), /^Checked 41 files/);
      await press(view, out, PASSED);
      assert.equal(await button.getAttribute("aria-expanded"), "false");
      assert.equal(await own.locator(".out-wrote").count(), 0);
      assert.equal((await view.calls("app.output")).length, 1);
      const [key] = Object.keys(answersOf({ [PASSED]: {} }));
      await view.answer(key, { result: output({ text: "Another text" }) });
      await press(view, out, PASSED);
      assert.equal(await text(own).innerText(), "Another text");
      assert.equal((await view.calls("app.output")).length, 2);
    }));

  test("of a command that runs is read again by itself when the command has its end", () =>
    withPart("timeline", {}, async ({ view, out }) => {
      const own = row(out, RUNNING);
      await press(view, out, RUNNING);
      assert.deepEqual(await linesIn(own), ["Still running"]);
      const asked = async () => (await view.calls("app.output")).length;
      assert.equal(await asked(), 1);
      // News of another command does not ask again.
      const other = commandOf({ id: FIRST + 8, text: "npm run other", at: time(40) });
      await view.happen([other]);
      await settled(view);
      assert.equal(await asked(), 1);
      const [key] = Object.keys(answersOf({ [RUNNING]: {} }));
      await view.answer(key, { result: output({ text: "TAP version 13\n# fail 1", exit: 1 }) });
      const at = time(39);
      const ended = commandOf({ id: RUNNING, text: LONG_COMMAND, at, state: "failed" });
      await view.happen([ended]);
      await settled(view);
      assert.equal(await asked(), 2);
      assert.deepEqual(await linesIn(own), ["Exit 1", "Ran 12 s"]);
      assert.equal(await own.getAttribute("data-stands"), "failed");
      assert.match(await text(own).innerText(), /# fail 1$/);
    }));

  test("that the host refuses says why, and `Try again` asks once more", () => {
    const code = "nothing.of.the.window";
    const error = { code, args: {}, message: "The record of this conversation is gone." };
    return withPart("canvas", { answers: { "app.output": { error } } }, async (all) => {
      const { view, page, out } = all;
      const own = row(out, PASSED);
      await press(view, out, PASSED);
      assert.equal(await own.getByRole("alert").innerText(), error.message);
      assert.equal(await text(own).count(), 0);
      const again = own.getByRole("button", { name: "Try again" });
      await again.focus();
      await page.keyboard.press("Enter");
      await settled(view);
      assert.equal((await view.calls("app.output")).length, 2);
      assert.equal(await own.getByRole("alert").innerText(), error.message);
      await view.answer("app.output", { result: output() });
      await page.keyboard.press("Enter");
      await settled(view);
      assert.equal(await own.getByRole("alert").count(), 0);
      assert.equal(await text(own).innerText(), "53 tests passed");
      // The button is gone, and the keys go on at the command.
      assert.ok(await isFocused(own.locator(".out-row")));
    });
  });

  test("that does not come yet is told after a moment", () =>
    withPart("canvas", { answers: { "app.output": { never: true } } }, async ({ out }) => {
      await row(out, PASSED).locator(".out-row").click();
      await row(out, PASSED).getByText("Loading…").waitFor();
      assert.equal(await text(out).count(), 0);
    }));

  test("of 2,000 lines is sixteen lines high, and the newest are in view", () =>
    withPart("timeline", {}, async ({ view, page, out }) => {
      await press(view, out, FAILED);
      const box = text(row(out, FAILED));
      const look = () =>
        box.evaluate(({ scrollTop, scrollHeight, clientHeight }) => ({
          ...{ lines: clientHeight / 21, below: scrollHeight - clientHeight - scrollTop },
        }));
      const { lines, below } = await look();
      assert.equal(lines, 16);
      assert.ok(below <= 1, `${below}`);
      assert.equal((await box.innerText()).split("\n").length, 2000);
      // The keys scroll it, and the timeline does not take them.
      await box.focus();
      await page.keyboard.press("PageUp");
      await page.waitForFunction(() => {
        const one = document.querySelector(".out-text");
        return one.scrollHeight - one.clientHeight - one.scrollTop > 100;
      });
    }));

  test("of one line of 4,000 letters goes on in the next lines", () =>
    withPart(
      "canvas",
      { hash: "#280", answers: answersOf({ [PASSED]: { text: LONG_LINE } }) },
      async ({ view, out }) => {
        await press(view, out, PASSED);
        const box = text(row(out, PASSED));
        assert.equal(await box.innerText(), LONG_LINE);
        const [across, high] = await box.evaluate((one) => [
          one.scrollWidth - one.clientWidth,
          one.clientHeight / 21,
        ]);
        assert.deepEqual([across, high], [0, 16]);
      },
    ));

  test("is text: no markup, no link, no colour of a terminal", () => {
    const wrote =
      '<img src="x" onerror="window.hurt = 1"><b>bold</b>\n[a](https://x.test) https://x.test\n';
    const answers = answersOf({ [PASSED]: { text: `${wrote}\u001b[31mred\u001b[0m` } });
    return withPart("canvas", { answers }, async ({ view, page, out }) => {
      await press(view, out, PASSED);
      const box = text(row(out, PASSED));
      assert.equal(await box.innerText(), `${wrote}red`);
      assert.equal(await box.locator("*").count(), 0);
      assert.equal(await page.evaluate(() => window.hurt), undefined);
    });
  });

  test("is the way it was written in both languages", () =>
    withPart("canvas", { language: "ko" }, async ({ view, out }) => {
      await press(view, out, FAILED);
      assert.equal(await text(row(out, FAILED)).innerText(), linesOf(2000));
    }));
});

describe("many commands", { concurrency: 3 }, () => {
  test("are six, the newest first, and all on a press", () =>
    withPart("timeline", { events: several(8, time(40)) }, async ({ out }) => {
      const texts = () => out.locator(".out-command").allInnerTexts();
      const parts = (...ids) => ids.map((id) => `npm run part-${id}`);
      assert.deepEqual(await texts(), parts(8, 7, 6, 5, 4, 3));
      await out.getByRole("button", { name: "Show all", exact: true }).click();
      assert.deepEqual(await texts(), parts(8, 7, 6, 5, 4, 3, 2, 1));
      await out.getByRole("button", { name: "Show less", exact: true }).click();
      assert.deepEqual(await texts(), parts(8, 7, 6, 5, 4, 3));
    }));

  test("leave one in its place whose output is read", () =>
    withPart("timeline", { events: several(6, time(38)) }, async ({ view, out }) => {
      await press(view, out, FIRST);
      const more = [1, 2].map((i) =>
        commandOf({ id: FIRST + 10 + i, text: `npm run more-${i}`, at: time(39 + i / 2) }),
      );
      await view.happen(more);
      await settled(view);
      assert.equal(await text(row(out, FIRST)).count(), 1);
      assert.equal(await row(out, FIRST + 1).count(), 0);
      await press(view, out, FIRST);
      assert.equal(await row(out, FIRST).count(), 0);
    }));

  test("no more than six have no button for the rest, and none have no part", async () => {
    await withPart("canvas", { events: several(6, time(40)) }, async ({ out }) => {
      assert.equal(await out.locator("[data-command]").count(), 6);
      assert.equal(await out.locator(".out-all").count(), 0);
    });
    await withPart("canvas", { events: [] }, async ({ place, out }) => {
      assert.equal(await place.getByRole("heading").count(), 1);
      assert.equal(await out.count(), 0);
    });
  });
});

test("the keys alone unfold an output, scroll it and fold it", () =>
  withPart("timeline", {}, async ({ view, page, out }) => {
    const [own, box] = [row(out, FAILED).locator(".out-row"), text(row(out, FAILED))];
    for (let i = 0; i < 40 && !(await isFocused(own)); i += 1) await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await settled(view);
    await page.keyboard.press("Tab");
    assert.ok(await isFocused(box));
    assert.equal(await box.getAttribute("aria-label"), "Output of npm test");
    const top = () => box.evaluate((one) => one.scrollTop);
    const end = await top();
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.querySelector(".out-text").scrollTop === 0);
    assert.ok(end > 0);
    await page.keyboard.press("Shift+Tab");
    assert.ok(await isFocused(own));
    await page.keyboard.press("Space");
    assert.equal(await box.count(), 0);
  }));

describe("the part is readable", { concurrency: 2 }, () => {
  for (const place of BOTH)
    for (const hash of ["#280", "#360"])
      for (const { language, theme } of LOOKS)
        test(`${place}, ${hash.slice(1)} px, ${language}, ${theme}`, () =>
          withPart(
            place,
            { hash, language, theme, answers: SHORTER },
            async ({ view, page, out }) => {
              for (const id of [RUNNING, NONE, FAILED, PASSED]) await press(view, out, id);
              const within = ".page-out";
              assert.deepEqual(await measure(page, { within }), []);
              assert.deepEqual(await measureControls(page, { within }), []);
              // Nothing stands out of the part at its sides.
              const isWide = await out.evaluate((one) => one.scrollWidth > one.clientWidth);
              assert.equal(isWide, false);
            },
          ));
});
