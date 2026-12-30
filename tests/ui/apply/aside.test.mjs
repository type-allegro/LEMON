// A folder stands where the result writes a file (docs/inside.md section 10): the approval is refused, and
// beside the reason stands the button that moves the folders aside and applies the same result. The page
// of the result that was applied says where each folder went.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { storyOf } from "../story/host.ts";
import {
  answer,
  applied,
  APPROVE,
  detailOf,
  PAUSE,
  PREVIEW,
  previewsOf,
  SCREENS,
  until,
  withApply,
} from "./open.ts";
import { approvedWith, buttonsOf, cardOf, inPlace, REST, textOf, withRest } from "./rest.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const ASIDE = "Move the folders aside and apply";
const sent = async (view) =>
  (await view.calls(APPROVE)).map(({ command, ...params }) => {
    assert.match(String(command), /^[0-9a-f-]{36}$/);
    return params;
  });
const isOnCard = (page) => page.evaluate(() => document.activeElement?.matches("article"));

for (const [name, screen] of Object.entries(SCREENS))
  describe(`the ${name}`, { concurrency: 2 }, () => {
    const aside = (page) => cardOf(page, screen).getByRole("button", { name: ASIDE, exact: true });
    const inView = (run, options = {}) =>
      withApply(harness, screen, options, (view, page) => run(view, page, cardOf(page, screen)));
    /** Presses the answer, and the host finds folders in the way. */
    const refuse = async (view, page, ...paths) => {
      await until(page, screen, true);
      await view.answer(APPROVE, inPlace(...paths));
      await answer(page, screen).focus();
      await page.keyboard.press("Enter");
      await aside(page).waitFor();
      await page.waitForTimeout(PAUSE);
    };
    /** The host takes the next approval, and says where the folders went. */
    const takes = async (view, page, moved, more = {}) => {
      const now = await page.evaluate(() => Date.now());
      const { result } = approvedWith({ scene: screen.scene, stage: "asked", now }, moved);
      await view.answer(APPROVE, { result: { ...result, ...more } });
      return now;
    };

    test("the refusal stands with its reason and the button, and nothing else was asked", () =>
      inView(async (view, page, card) => {
        assert.equal(await aside(page).count(), 0);
        await refuse(view, page, "build");
        const alert = await textOf(card.getByRole("alert"));
        assert.equal(
          alert,
          "A folder stands where this task writes a file: build/. Move or remove it, then apply the task again. Nothing was written.",
        );
        // One yellow button at most, and the new one is plain.
        assert.equal(await card.locator(".ui-button-answer").count(), 1);
        assert.equal(await aside(page).evaluate((one) => one.matches(".ui-button-plain")), true);
        assert.deepEqual(await sent(view), [{ run: "run-all", digest: "d-1" }]);
      }));

    test("a folder that the preview names leaves the approval on, and its refusal has the button", () => {
      // The real host names it in `changed`, with a slash at its end (shared/coderun.ts), from the
      // first look at the folder on.
      const { requests } = storyOf(screen.scene, screen.language).sample.state;
      const { files: result } = requests.find(({ detail }) => detail.kind === "apply").detail;
      const files = result.map((file) => ({ ...file, status: "modified" }));
      const named = { result: { files, digest: "d-1", changed: ["build/"] } };
      return inView(
        async (view, page) => {
          await until(page, screen, true);
          assert.doesNotMatch(await textOf(page.locator(screen.view)), /other changes/);
          await refuse(view, page, "build");
          // The preview is asked for again after the refusal and names the folder still.
          assert.equal(await aside(page).isEnabled(), true);
          const paths = files.map(({ path }) => path);
          await takes(view, page, [["build", "build.moved"]], { files: paths, rest: [] });
          await aside(page).click();
          await page.waitForTimeout(150);
          assert.deepEqual(await sent(view), [
            { run: "run-all", digest: "d-1" },
            { run: "run-all", digest: "d-1", aside: true },
          ]);
        },
        { answers: { [PREVIEW]: named } },
      );
    });

    for (const [what, moved, says] of [
      ["one folder", [["build", "build.moved"]], /1 folder stood in the way\. It has a new name:/],
      [
        "several folders",
        [
          ["build", "build.moved"],
          ["dist/reports", "dist/reports.moved-2"],
        ],
        /2 folders stood in the way\. They have new names:/,
      ],
    ])
      test(`the same approval goes out again with aside, and the page says where ${what} went`, () =>
        inView(async (view, page, card) => {
          await refuse(view, page, ...moved.map(([from]) => from));
          const files = (await detailOf(page)).files.map(({ path }) => path);
          const now = await takes(view, page, moved, { files, rest: [] });
          // By keys alone, and twice: the second press counts for nothing.
          await aside(page).focus();
          await page.keyboard.press("Enter");
          await page.keyboard.press("Enter");
          await page.waitForTimeout(150);
          assert.deepEqual(await sent(view), [
            { run: "run-all", digest: "d-1" },
            { run: "run-all", digest: "d-1", aside: true },
          ]);
          await applied(view, files, now);
          await card.getByRole("heading", { name: "Applied to main" }).waitFor();
          assert.match(await textOf(card), says);
          const names = card.locator(".ap-moved code");
          assert.deepEqual(await names.allInnerTexts(), moved.flat());
          assert.match(
            await names.first().evaluate((one) => getComputedStyle(one).fontFamily),
            /Mono/,
          );
          // Heard as a sentence, not as an arrow.
          assert.match(await card.locator(".ap-moved li").first().ariaSnapshot(), /is now/);
          await page.waitForTimeout(150);
          assert.ok(await isOnCard(page), "the focus is on what was applied");
          // It stands until the person leaves the page.
          await page.keyboard.press("Escape");
          await page.locator(screen.view).waitFor({ state: "detached" });
        }));

    test("the button stays under the hands while its approval is out", () =>
      inView(async (view, page) => {
        await refuse(view, page, "build");
        await view.answer(APPROVE, { never: true });
        await aside(page).focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(200);
        assert.equal(await aside(page).getAttribute("aria-busy"), "true");
        assert.ok(await aside(page).evaluate((one) => one === document.activeElement));
      }));

    test("a part goes out again as the part it was", () =>
      inView(async (view, page) => {
        const parts = await previewsOf(view);
        const { files } = await detailOf(page);
        const taken = files.map(({ path }) => path).filter((path) => path !== "README.md");
        await until(page, screen, true);
        // The whole result has a preview of its own, which is asked for again after the refusal.
        await view.answer(`${PREVIEW} ${JSON.stringify({ run: "run-all" })}`, parts(null));
        await view.answer(PREVIEW, parts(taken));
        if (name === "timeline")
          await page.getByRole("button", { name: "Choose one by one" }).click();
        await page.getByRole("checkbox").nth(1).click();
        await refuse(view, page, "src");
        await takes(view, page, [["src", "src.moved"]]);
        await aside(page).click();
        await page.waitForTimeout(100);
        const [first, second] = await sent(view);
        // The two made-up previews name the files in another order.
        const sorted = (one) => ({ ...one, files: [...one.files].sort() });
        assert.deepEqual(sorted(second), { ...sorted(first), aside: true });
        assert.deepEqual(sorted(second).files, taken.sort());
        assert.equal(second.digest, "d-13");
      }));

    test("another refusal stands as its sentence, without the button", () =>
      inView(async (view, page, card) => {
        await refuse(view, page, "build");
        await view.answer(APPROVE, {
          error: { kind: "stale", code: null, message: "The folder build could not be moved." },
        });
        await aside(page).click();
        await card.getByText("The folder build could not be moved.").waitFor();
        assert.equal(await aside(page).count(), 0);
        await page.waitForTimeout(150);
        assert.ok(
          await page.evaluate(() => document.activeElement?.closest("article") !== null),
          "the focus stays in the request",
        );
      }));

    test("a rest offers it too", () =>
      withRest(harness, screen, { left: 2 }, async (view, page) => {
        await refuse(view, page, "build");
        await takes(view, page, [["build", "build.moved"]]);
        await aside(page).click();
        await page.waitForTimeout(100);
        assert.deepEqual((await sent(view)).at(-1), {
          ...{ run: REST, digest: "d-rest", aside: true },
        });
        assert.ok((await buttonsOf(cardOf(page, screen))).length > 0);
      }));

    test("an approval without a folder in the way says nothing of folders", () =>
      inView(async (view, page, card) => {
        await until(page, screen, true);
        const files = (await detailOf(page)).files.map(({ path }) => path);
        const now = await takes(view, page, [], { files, rest: [] });
        await answer(page, screen).click();
        await applied(view, files, now);
        await card.getByRole("heading", { name: "Applied to main" }).waitFor();
        assert.equal(await card.locator(".ap-moved").count(), 0);
        assert.doesNotMatch(await textOf(card), /folder/);
      }));
  });
