// Applying the work in copies to main, on the canvas and in the timeline (docs/canvas-timeline.md
// section 14, docs/desktop.md section 12.8): what is seen, what is chosen, and that the host is asked
// once with the digest of what was seen.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { slowScreen } from "../pace.ts";
import {
  answer,
  applied,
  APPROVE,
  button,
  detailOf,
  having,
  PAUSE,
  PREVIEW,
  previewsOf,
  request,
  SCREENS,
  until,
  withApply,
} from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What a call says without the ID it has as a command of its own. */
const without = ({ command, ...params }) => {
  assert.match(String(command), /^[0-9a-f-]{36}$/);
  return params;
};
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

for (const [name, screen] of Object.entries(SCREENS))
  describe(`the ${name}`, { concurrency: 2 }, () => {
    const isTimeline = name === "timeline";
    const inView = (options, run) => withApply(harness, screen, options, run);
    /** The timeline shows the boxes once one is asked for. */
    const pick = async (page) => {
      if (isTimeline) await button(page, screen, "Choose one by one").click();
    };
    /** Each part has a preview of its own from here on. */
    const withParts = async (view, off) => {
      const of = await previewsOf(view);
      const { files } = await detailOf(view.page);
      const paths = files.map(({ path }) => path).filter((path) => !off.test(path));
      await view.answer(PREVIEW, of(paths));
      return paths.sort();
    };

    test("shows each feature once, with a line to main", () =>
      inView({}, async (_, page) => {
        const { files } = await detailOf(page);
        // The name of the line of main is the last in the timeline.
        const count = (await page.locator(screen.features).count()) - (isTimeline ? 1 : 0);
        assert.equal(count, 4);
        assert.equal(await page.locator(screen.wires).count(), 4);
        const text = await textOf(page.locator(screen.view));
        for (const { path } of files) assert.ok(text.includes(path.split("/").at(-1)), path);
        for (const time of ["09:46", "10:24", "11:15", "14:56"])
          assert.ok(text.includes(time), time);
        assert.ok(text.includes("14 files"), text);
      }));

    test("two presses apply once, with the digest of the preview", () =>
      inView({}, async (view, page) => {
        await until(page, screen, true);
        await answer(page, screen).dblclick();
        await page.waitForTimeout(PAUSE);
        const calls = await view.calls(APPROVE);
        assert.equal(calls.length, 1);
        assert.deepEqual(without(calls[0]), { run: "run-all", digest: "d-1" });
      }));

    test("Alt A applies, and not in the first moment", async (t) => {
      // The first press says something only when it came while the answer was still off, which the
      // page notes. A computer that is busy brings it later now and then: the view opens once more.
      let early = false;
      for (let tries = 0; tries < 3 && !early; tries += 1)
        await inView({ still: false }, async (view, page) => {
          await page.evaluate((card) => {
            const isOff = () => {
              const one = document.querySelector(`${card} .ui-button-answer`);
              return !one || one.disabled || one.getAttribute("aria-disabled") === "true";
            };
            const noted = ({ code }) => void (code === "KeyA" && (window.wasOff ??= isOff()));
            window.addEventListener("keydown", noted, true);
          }, screen.request);
          await page.keyboard.press("Alt+A");
          early = await page.evaluate(() => window.wasOff === true);
          if (!early) return;
          assert.deepEqual(await view.calls(APPROVE), []);
          await until(page, screen, true);
          await page.keyboard.press("Alt+A");
          await page.waitForTimeout(PAUSE);
          assert.equal((await view.calls(APPROVE)).length, 1);
        });
      // On a slow screen the first moment is over before the view is seen and the press arrives.
      if (!early && slowScreen) return t.skip(slowScreen);
      assert.ok(early, "no press came in the first moment of the view");
    });

    test("a feature that is off is in neither the preview nor the approval, and is named", () =>
      inView({}, async (view, page) => {
        await pick(page);
        const paths = await withParts(view, /README/);
        // The feature that has the README is the second one of the plan.
        await page.getByRole("checkbox").nth(1).click();
        await until(page, screen, true);
        assert.equal(await page.locator(screen.wires).count(), 3);
        const text = await textOf(request(page, screen));
        assert.match(text, /README\.md/);
        assert.match(text, /13 files/);
        const asked = (await view.calls(PREVIEW)).at(-1);
        assert.deepEqual(asked, { run: "run-all", files: paths });
        await answer(page, screen).click();
        await page.waitForTimeout(100);
        const [call, ...more] = await view.calls(APPROVE);
        assert.deepEqual(more, []);
        assert.deepEqual(without(call), { run: "run-all", digest: "d-13", files: paths });
      }));

    test("a part is not applied before its own preview is there", () =>
      inView({}, async (view, page) => {
        await pick(page);
        await view.answer(PREVIEW, { never: true });
        await page.getByRole("checkbox").first().click();
        await until(page, screen, false);
        await page.keyboard.press("Alt+A");
        assert.deepEqual(await view.calls(APPROVE), []);
        await page.getByText("Reading what changes…").first().waitFor();
      }));

    test("with nothing chosen nothing can be applied", () =>
      inView({}, async (view, page) => {
        await pick(page);
        for (const box of await page.getByRole("checkbox").all()) await box.click();
        await until(page, screen, false);
        assert.equal(await page.locator(screen.wires).count(), 0);
        await page.keyboard.press("Alt+A");
        await page.waitForTimeout(100);
        assert.deepEqual(await view.calls(APPROVE), []);
        // Turned on again, all of it goes, with the first preview.
        for (const box of await page.getByRole("checkbox").all()) await box.click();
        await until(page, screen, true);
        await answer(page, screen).click();
        await page.waitForTimeout(100);
        const [call] = await view.calls(APPROVE);
        assert.deepEqual(without(call), { run: "run-all", digest: "d-1" });
      }));

    test("a folder with changes of its own turns the button off and is looked at again", () => {
      const change = { result: { files: [], digest: "d-1", changed: ["src/budget.mjs"] } };
      return inView({ answers: { [PREVIEW]: change } }, async (view, page) => {
        await page
          .getByText(/src\/budget\.mjs/)
          .first()
          .waitFor();
        await until(page, screen, false);
        await page.keyboard.press("Alt+A");
        assert.deepEqual(await view.calls(APPROVE), []);
        await view.answer(PREVIEW, (await previewsOf(view))(null));
        await button(page, screen, "Check again").click();
        await until(page, screen, true);
        assert.deepEqual(await view.calls("coderun.recheck"), []);
      });
    });

    test("a result that no longer fits is checked again on the folder as it is", () => {
      const blocked = { code: "", args: {}, text: "main changed since the copy was made." };
      return inView(having({ changed: true, blocked }), async (view, page) => {
        await page.getByText(blocked.text).first().waitFor();
        await until(page, screen, false);
        assert.deepEqual(await view.calls(PREVIEW), []);
        await button(page, screen, "Check again").click();
        await page.waitForTimeout(100);
        const [call] = await view.calls("coderun.recheck");
        assert.equal(call.run, "run-all");
      });
    });

    test("a file that other work touches is named, and its feature is off", () =>
      inView(having({ shared: ["README.md"] }), async (view, page) => {
        await page
          .getByText(/Another task changed README\.md too/)
          .first()
          .waitFor();
        assert.equal(await page.locator(screen.wires).count(), 3);
        const [asked] = (await view.calls(PREVIEW)).filter(({ files }) => files);
        assert.equal(asked.files.length, 13);
        assert.ok(!asked.files.includes("README.md"));
        await page.getByRole("checkbox", { checked: false }).click();
        assert.equal(await page.locator(screen.wires).count(), 4);
      }));

    test("later leaves the view and asks the host nothing", () =>
      inView({}, async (view, page) => {
        const before = (await view.log()).length;
        await button(page, screen, isTimeline ? "Not yet" : "Later").click();
        await page.locator(screen.view).waitFor({ state: "detached" });
        // The frame says where it can be opened again (SPEC.md chapter 5, the toast).
        await page
          .getByRole("status")
          .getByText(
            isTimeline
              ? "Not applied. You can reopen this from Changes"
              : "Postponed. Open it again from the last block",
          )
          .waitFor();
        const more = (await view.log()).slice(before).map(({ method }) => method);
        assert.ok(!more.some((method) => /approve|reject|decide|recheck/.test(method)), `${more}`);
      }));

    test("a host that is away applies nothing", () =>
      inView({}, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        await page.getByText(/No updates since/).waitFor();
        await until(page, screen, false);
        await page.keyboard.press("Alt+A");
        await page.waitForTimeout(100);
        assert.deepEqual(await view.calls(APPROVE), []);
        const still = page.locator(isTimeline ? ".tl-apply-still" : ".cv-apply-still");
        assert.equal(await still.evaluate((one) => getComputedStyle(one).filter), "grayscale(1)");
      }));

    test("once it is in the folder the view says when, and nothing can be pressed again", () =>
      inView({}, async (view, page) => {
        const { files } = await detailOf(page);
        const now = await page.evaluate(() => Date.now());
        await until(page, screen, true);
        await answer(page, screen).click();
        await applied(
          view,
          files.map(({ path }) => path),
          now,
        );
        await answer(page, screen).waitFor({ state: "detached" });
        const text = await textOf(page.locator(screen.view));
        assert.match(text, /Applied to main/);
        // The commit is made here (docs/inside.md section 7): tests/ui/git/applied.test.mjs.
        assert.doesNotMatch(text, /no commit was made/i);
        const box = page.locator(screen.view).locator('[data-git="commit"]');
        await box.getByRole("button", { name: "14 files" }).waitFor();
        assert.equal(await page.getByRole("checkbox").count(), 0);
        assert.equal(await page.locator(screen.wires).count(), 4);
        await page.waitForTimeout(PAUSE);
        await page.keyboard.press("Alt+A");
        assert.equal((await view.calls(APPROVE)).length, 1);
      }));

    test("an answer that the host refuses is said, and can be given again", () => {
      const error = { error: { kind: "internal", message: "The connection broke." } };
      return inView({ answers: { [APPROVE]: error } }, async (view, page) => {
        await until(page, screen, true);
        await answer(page, screen).click();
        await request(page, screen).getByText("The connection broke.").waitFor();
        await until(page, screen, true);
        await page.waitForTimeout(PAUSE);
        await answer(page, screen).click();
        await page.waitForTimeout(100);
        const [first, second] = await view.calls(APPROVE);
        assert.deepEqual(second, first);
      });
    });

    test("Escape leads back", () =>
      inView({}, async (_, page) => {
        await page.keyboard.press("Escape");
        await page.locator(screen.view).waitFor({ state: "detached" });
      }));
  });

describe("the canvas alone", { concurrency: 2 }, () => {
  const inView = (options, run) => withApply(harness, SCREENS.canvas, options, run);

  test("a press on a file shows its lines", () =>
    inView({}, async (view, page) => {
      const code = page.locator(".cv-apply-code");
      const first = page.locator(".cv-apply-file").first();
      assert.equal(await first.getAttribute("aria-pressed"), "true");
      const name = (await first.innerText()).split("\n")[0];
      assert.ok((await code.locator("header").innerText()).includes(name));
      await page.locator(".cv-apply-file", { hasText: "store.mjs" }).click();
      await code.getByText("src/io/store.mjs").waitFor();
      await code.locator(".kit-code, .kit-line, code").first().waitFor();
      const asked = (await view.calls("changes.file")).at(-1);
      assert.deepEqual([asked.scope, asked.path], [{ run: "run-all" }, "src/io/store.mjs"]);
      assert.match(await code.innerText(), /export function readMonth/);
    }));

  test("the way back leads to the board", () =>
    inView({}, async (_, page) => {
      await page.locator(".cv-apply-back").click();
      await page.locator(".cv-apply").waitFor({ state: "detached" });
    }));
});

describe("the timeline alone", { concurrency: 2 }, () => {
  const screen = SCREENS.timeline;
  const inView = (options, run) => withApply(harness, screen, options, run);

  test("choosing begins with the boxes, and ends with all of it", () =>
    inView({}, async (_, page) => {
      assert.equal(await page.getByRole("checkbox").count(), 0);
      await button(page, screen, "Choose one by one").click();
      await page.getByRole("checkbox").first().click();
      await page.waitForFunction(
        () => document.querySelectorAll(".tl-apply-wires > path:not(.tl-apply-line)").length === 3,
      );
      await button(page, screen, "Select all").click();
      assert.equal(await page.getByRole("checkbox").count(), 0);
      assert.equal(await page.locator(screen.wires).count(), 4);
    }));

  test("an earlier moment applies nothing", () =>
    inView({}, async (view, page) => {
      await until(page, screen, true);
      await page.evaluate(async () => {
        const { useTimeline } = await window.harness.app.timeline();
        useTimeline.getState().set({ at: Date.now() - 600_000 });
      });
      await until(page, screen, false);
      await request(page, screen)
        .getByText(/You are viewing an earlier time/)
        .waitFor();
      await page.keyboard.press("Alt+A");
      await page.waitForTimeout(100);
      assert.deepEqual(await view.calls(APPROVE), []);
    }));

  test("without a plan all of it is one row, from the beginning of the work", () => {
    const change = (sample) => (sample.plans = {});
    return inView({ change }, async (_, page) => {
      const names = page.locator(`${screen.features} .ui-cut`);
      assert.deepEqual(await names.allInnerTexts(), ["0.4", "main"]);
      assert.equal(await page.locator(screen.wires).count(), 1);
      await until(page, screen, true);
    });
  });

  test("a narrow and low window keeps the request in reach", () =>
    inView({ size: { width: 480, height: 560 } }, async (_, page) => {
      const bar = page.locator(".tl-apply-bar");
      for (const top of [0, 9999]) {
        await page.locator(".tl-apply-view").evaluate((one, to) => one.scrollTo(0, to), top);
        const box = await bar.boundingBox();
        assert.ok(box.y + box.height <= 560, `${box.y + box.height}`);
      }
    }));

  test("a low window keeps the request at its lower edge", () =>
    inView({ size: { width: 1280, height: 560 } }, async (_, page) => {
      const bar = page.locator(".tl-apply-bar");
      const view = page.locator(".tl-apply-view");
      const edges = async () => {
        const [own, box] = [await bar.boundingBox(), await view.boundingBox()];
        return box.y + box.height - own.y - own.height;
      };
      assert.ok(await view.evaluate((one) => one.scrollHeight > one.clientHeight));
      assert.equal(Math.round(await edges()), 14);
      await view.evaluate((one) => one.scrollTo(0, one.scrollHeight));
      assert.equal(Math.round(await edges()), 14);
    }));
});
