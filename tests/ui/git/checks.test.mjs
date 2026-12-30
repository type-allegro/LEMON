// The check command of a project (ui/git/ChecksField.tsx, docs/inside.md section 7), alone on a page.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SELECT_ALL } from "../keys.ts";
import { inEveryState, part, sent, settled, windows } from "./window.mjs";

const open = windows();
const field = (page, state) => part(page, state).getByRole("textbox", { name: "Check command" });
const saved = (page, state) => part(page, state).getByRole("status").getByText("Saved");
const REASON = {
  en: "Give the check command on one line, at most 2,000 characters.",
  ko: "검사 명령을 한 줄로, 2,000자 이내로 쓰세요.",
};

const EN = {
  checks: ["Check command"],
  "checks-saved": ["Check command", "Saved"],
  "checks-refused": ["Check command", REASON.en],
};
const KO = {
  checks: ["검사 명령"],
  "checks-saved": ["검사 명령", "저장했습니다"],
  "checks-refused": ["검사 명령", REASON.ko],
};
describe("every state is said and has its room", { concurrency: 4 }, () =>
  inEveryState(open, "checks", { en: EN, ko: KO }),
);

describe("the check command", { concurrency: 4 }, () => {
  for (const look of ["canvas", "timeline"])
    test(`is set with Enter and taken away with an empty field, by keys alone: ${look}`, () =>
      open(["checks"], { look }, async (view, page) => {
        const command = field(page, "checks");
        assert.equal(await command.getAttribute("placeholder"), "npm test");
        assert.match(
          await command.evaluate((one) => getComputedStyle(one).fontFamily),
          /JetBrains Mono/,
        );
        await command.focus();
        await page.keyboard.type("npm run check");
        assert.deepEqual(await sent(view, "app.checks"), []);
        await page.keyboard.press("Enter");
        await saved(page, "checks").waitFor();
        assert.equal(await command.inputValue(), "npm run check");
        // It says so for a moment only.
        await saved(page, "checks").waitFor({ state: "detached" });
        await page.keyboard.press(SELECT_ALL);
        await page.keyboard.press("Delete");
        await page.keyboard.press("Tab");
        await saved(page, "checks").waitFor();
        assert.equal(await command.inputValue(), "");
        assert.deepEqual(await sent(view, "app.checks"), [
          { project: "checks", command: "npm run check" },
          { project: "checks", command: "" },
        ]);
      }));

  test("is saved when the field is left, once, and only when it is another one", () =>
    open(["checks-set", "checks-none"], {}, async (view, page) => {
      const command = field(page, "checks-set");
      assert.equal(await command.inputValue(), "npm run lint && npm test");
      const hint = await field(page, "checks-none").getAttribute("placeholder");
      assert.equal(hint, "LEMON found none");
      await command.click();
      await field(page, "checks-none").click();
      await command.fill("npm test");
      await command.press("Enter");
      await field(page, "checks-none").click();
      await saved(page, "checks-set").waitFor();
      await command.fill("npm test ");
      await field(page, "checks-none").click();
      await command.fill("make test");
      await page.evaluate(() => window.showParts(false));
      await settled(view);
      assert.deepEqual(
        (await sent(view, "app.checks")).map(({ command }) => command),
        ["npm test", "make test"],
      );
    }));

  test("says why it was refused, and keeps what was typed", () =>
    open(["checks-refused"], {}, async (view, page) => {
      const command = field(page, "checks-refused");
      await command.fill("npm run lint; npm test");
      await command.press("Enter");
      const alert = part(page, "checks-refused").getByRole("alert");
      await alert.waitFor();
      assert.equal(await alert.innerText(), REASON.en);
      assert.equal(await command.getAttribute("aria-invalid"), "true");
      await command.blur();
      await settled(view);
      assert.equal((await sent(view, "app.checks")).length, 1);
      assert.equal(await command.inputValue(), "npm run lint; npm test");
      await command.fill("npm test");
      assert.equal(await alert.count(), 0);
      await command.press("Enter");
      await saved(page, "checks-refused").waitFor();
    }));
});
