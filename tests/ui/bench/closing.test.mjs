// The window that closes over text that is not saved (docs/desktop.md section 10.3): what the page says
// to the main process, the question in its three cases, with the keys and with what a screen reader is
// told, and why an update and a removal are not begun. A picture of each case in each language and
// theme is written to out/shots/.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { LINE_END } from "../keys.ts";
import { measure, measureControls } from "../measure.ts";
import { NEWER, openSettings, REMOVAL, SETTINGS } from "../setup/table.ts";
import { settled, withFiles } from "./open.ts";
import { button } from "./words.ts";

const SHOTS = join(import.meta.dirname, "..", "..", "..", "out", "shots");

let harness;
before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  harness = await openHarness();
});
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const FILE = "src/budget.mjs";
const STORE = "src/io/store.mjs";

const TEXTS = {
  en: {
    note: "Closing the window loses the text that is not saved.",
    refused: "Save or discard the text that is not saved in the file view first.",
    work: {
      name: "2 tasks you started here still run",
      says: ["They go on without this window, and you find them here when you open LEMON again."],
      buttons: ["Stop them and close", "Close"],
    },
    text: {
      name: "One file has text that is not saved",
      buttons: ["Close without saving", "Keep editing"],
    },
    both: ["Stop them and close", "Close without saving", "Keep editing"],
  },
  ko: {
    note: "창을 닫으면 저장하지 않은 내용이 사라집니다.",
    refused: "파일 화면에서 저장하지 않은 내용을 먼저 저장하거나 버리세요.",
    work: {
      name: "여기서 시작한 작업 2개가 진행 중입니다",
      says: ["창을 닫아도 계속되고, LEMON을 다시 열면 여기서 볼 수 있습니다."],
      buttons: ["중지하고 닫기", "닫기"],
    },
    text: {
      name: "파일 1개에 저장하지 않은 내용이 있습니다",
      buttons: ["저장하지 않고 닫기", "계속 편집"],
    },
    both: ["중지하고 닫기", "저장하지 않고 닫기", "계속 편집"],
  },
};

const inFiles = (options, run) =>
  withFiles(harness, { scene: "pro-now", language: "en", theme: "dark", ...options }, run);
const field = (page) => page.locator("textarea");
const dialog = (page) => page.getByRole("dialog");
const closing = (running, unsaved) => ({ type: "closing", running, unsaved });
/** Each number the page told the main process, from the first to the last. */
const told = async (view) => (await view.acts("unsaved")).map(({ files }) => files);
/** How often the page told the main process that the person stays. */
const stayed = async (view) => (await view.acts("stay")).length;
/** The ways out of the question that keep the window: a key, or a press beside the question. */
const KEPT = {
  Enter: (page) => page.keyboard.press("Enter"),
  Escape: (page) => page.keyboard.press("Escape"),
  "a press beside it": (page) => page.mouse.click(5, 450),
};
const focused = (page) => page.evaluate(() => document.activeElement.textContent);
const buttonsOf = (page) => dialog(page).getByRole("button").allTextContents();
/** What a screen reader reads when the question comes: its name, and what is said with it. */
const readOf = (page) =>
  dialog(page).evaluate((box) => {
    const at = (attribute) => document.getElementById(box.getAttribute(attribute));
    const says = [...at("aria-describedby").querySelectorAll("p")].map((one) => one.textContent);
    return { name: at("aria-labelledby").textContent, says };
  });

/** Opens the field of the file on screen and writes at the end of the line the caret is in. */
async function write(page, text = " // mine") {
  await page.keyboard.press("Control+e");
  await field(page).waitFor();
  await page.keyboard.press(LINE_END);
  await page.keyboard.type(text);
}

describe("the page tells how many files have text that is not saved", AT_ONCE, () => {
  test("whenever the number changes, and only then", () =>
    inFiles({}, async (page, folder, view) => {
      assert.deepEqual(await told(view), []);
      await write(page, "ab");
      assert.deepEqual(await told(view), [1]);
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      assert.deepEqual(await told(view), [1, 0]);
      await page.keyboard.type("x");
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      assert.deepEqual(await told(view), [1, 0, 1, 0]);
    }));

  test("for each file, also while no field shows it", () =>
    inFiles({}, async (page, folder, view) => {
      await write(page);
      const wide = page.viewportSize();
      // A narrow window has no file view, and what was typed stays.
      await page.setViewportSize({ width: 480, height: 900 });
      await field(page).waitFor({ state: "detached" });
      assert.deepEqual(await told(view), [1]);
      await page.evaluate(async (file) => {
        const { useTimeline } = await window.harness.app.timeline();
        useTimeline.getState().set({ file });
      }, STORE);
      await page.setViewportSize(wide);
      await page.locator(`.tl-viewer[aria-label="${STORE}"]`).waitFor();
      await settled(view);
      await write(page);
      assert.deepEqual(await told(view), [1, 2]);
      await button(page, "en", "time.edit.discard").click();
      await page.locator(".tl-vask").getByRole("button", { name: "Discard" }).click();
      await field(page).waitFor({ state: "detached" });
      assert.deepEqual(await told(view), [1, 2, 1]);
    }));

  test("and 0 when the page goes", () =>
    inFiles({}, async (page, folder, view) => {
      await write(page);
      await page.evaluate(() => dispatchEvent(new Event("pagehide")));
      assert.deepEqual(await told(view), [1, 0]);
    }));
});

describe("the question before the window closes", AT_ONCE, () => {
  for (const language of ["en", "ko"]) {
    const { note, work, text, both } = TEXTS[language];

    test(`for work alone is as it was, and Escape lets it ask again, ${language}`, () =>
      inFiles({ language }, async (page, folder, view) => {
        await view.send(closing(2, 0));
        await dialog(page).waitFor();
        assert.deepEqual(await readOf(page), { name: work.name, says: work.says });
        assert.deepEqual(await buttonsOf(page), work.buttons);
        assert.equal(await focused(page), work.buttons[1]);
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "detached" });
        assert.equal(await stayed(view), 1);
        await view.send(closing(2, 0));
        await dialog(page).waitFor();
        await page.keyboard.press("Enter");
        assert.deepEqual(await view.acts("close"), [{ do: "close" }]);
        assert.equal(await stayed(view), 1);
      }));

    for (const [name, ways, buttons, numbers] of [
      ["text alone", ["Enter", "Escape", "a press beside it"], text.buttons, [0, 1]],
      ["both", ["Enter", "Escape", "a press beside it"], both, [2, 1]],
    ])
      test(`for ${name} keeps the window, and tells that the person stays, ${language}`, () =>
        inFiles({ language }, async (page, folder, view) => {
          await write(page);
          const mine = await field(page).inputValue();
          const said = numbers[0] > 0 ? [...work.says, note] : [note];
          const title = numbers[0] > 0 ? work.name : text.name;
          for (const [time, way] of ways.entries()) {
            await view.send(closing(...numbers));
            await dialog(page).waitFor();
            assert.deepEqual(await readOf(page), { name: title, says: said });
            assert.deepEqual(await buttonsOf(page), buttons);
            // Keep editing, which is the only button that keeps everything.
            assert.equal(await focused(page), buttons.at(-1));
            await KEPT[way](page);
            await dialog(page).waitFor({ state: "detached" });
            assert.equal(await stayed(view), time + 1);
            // The view is as it was, with the keys in the field.
            await page.waitForFunction(() => document.activeElement.matches("textarea"));
            assert.equal(await field(page).inputValue(), mine);
          }
          assert.deepEqual(await view.acts("close"), []);
        }));

    for (const [name, numbers, buttons] of [
      ["text alone", [0, 1], text.buttons],
      ["both", [2, 1], both],
    ])
      test(`for ${name} closes without saving, ${language}`, () =>
        inFiles({ language }, async (page, folder, view) => {
          const before = await folder.read(FILE);
          await write(page);
          await view.send(closing(...numbers));
          await dialog(page).waitFor();
          await page.keyboard.press("Shift+Tab");
          assert.equal(await focused(page), buttons.at(-2));
          await page.keyboard.press("Enter");
          assert.deepEqual(await view.acts("close"), [{ do: "close" }]);
          const keep = dialog(page).getByRole("button", { name: buttons.at(-1), exact: true });
          assert.equal(await keep.isDisabled(), true);
          assert.equal(await stayed(view), 0);
          assert.deepEqual(await view.calls("file.write"), []);
          assert.equal(await folder.read(FILE), before);
        }));

    test(`for both stops the work and closes from its button, ${language}`, () =>
      inFiles({ language }, async (page, folder, view) => {
        await write(page);
        await view.send(closing(2, 1));
        await dialog(page).getByRole("button", { name: both[0], exact: true }).click();
        assert.deepEqual(await view.acts("close"), [{ do: "close", stop: true }]);
        assert.equal(await stayed(view), 0);
      }));
  }

  test("stands over the view's own question, and Escape answers one at a time", () =>
    inFiles({}, async (page) => {
      await write(page);
      await button(page, "en", "time.edit.discard").click();
      const asked = page.locator(".tl-vask");
      await asked.waitFor();
      await page.evaluate((sent) => window.harness.send(sent), closing(0, 1));
      await dialog(page).waitFor();
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      assert.equal(await asked.count(), 1);
      await page.keyboard.press("Escape");
      await asked.waitFor({ state: "detached" });
      assert.match(await field(page).inputValue(), /\/\/ mine/);
    }));
});

describe("an update and a removal are not begun over text that is not saved", AT_ONCE, () => {
  /** The action is refused with the code of the sentence, as the main process answers it. */
  const refuse = (page, action) =>
    page.evaluate((action) => {
      const real = window.lemonade.act;
      window.lemonade.act = async (sent) => {
        const reply = await real(sent);
        if (sent.do !== action) return reply;
        const code = "closing.unsaved.refused";
        return { ok: false, error: { kind: "conflict", message: "", code, args: {} } };
      };
    }, action);

  for (const language of ["en", "ko"]) {
    const { refused } = TEXTS[language];

    test(`the line of a newer version says why, ${language}`, async () => {
      const view = await harness.open({ address: "lite:ask", language });
      try {
        await refuse(view.page, "update");
        await view.send({ type: "update", update: NEWER.found });
        const name = language === "en" ? "Update and restart" : "업데이트하고 다시 시작";
        await view.page.getByRole("button", { name, exact: true }).click();
        await view.page.getByText(refused).waitFor();
        assert.deepEqual(await view.acts("update"), [{ do: "update", what: "apply" }]);
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });

    test(`the question of a removal says why, ${language}`, async () => {
      const answers = { ...SETTINGS.answers, removal: { result: REMOVAL } };
      const view = await harness.open({ address: "lite:ask", ...SETTINGS, language, answers });
      try {
        await openSettings(view, "about");
        await refuse(view.page, "remove");
        const name = language === "en" ? "Remove LEMON" : "LEMON 제거";
        await view.page.getByRole("button", { name: `${name}…` }).click();
        await view.page.getByRole("group").getByRole("button", { name, exact: true }).click();
        await view.page.getByRole("alert").filter({ hasText: refused }).waitFor();
        assert.equal((await view.acts("remove")).length, 1);
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });
  }
});

describe("all of the question can be read", AT_ONCE, () => {
  const CASES = { work: [2, 0], text: [0, 1], both: [2, 1] };
  for (const [name, [running, unsaved]] of Object.entries(CASES))
    for (const language of ["en", "ko"])
      for (const theme of ["light", "dark"])
        test(`${name}, ${language}, ${theme}`, () =>
          inFiles({ language, theme }, async (page, folder, view) => {
            if (unsaved > 0) await write(page);
            await view.send(closing(running, unsaved));
            await dialog(page).waitFor();
            const within = "[role=dialog]";
            assert.deepEqual(await measure(page, { within }), []);
            assert.deepEqual(await measureControls(page, { within }), []);
            const tops = await dialog(page)
              .locator("footer button")
              .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().top));
            assert.equal(new Set(tops).size, 1, "the buttons stand in one row");
            await page.screenshot({
              path: join(SHOTS, `closing-${name}-${language}-${theme}.png`),
            });
          }));

  for (const language of ["en", "ko"])
    test(`with many files, in the least width, ${language}`, async () => {
      for (const running of [0, 12]) {
        const size = { width: 480, height: 640 };
        const view = await harness.open({ address: "pro:ask", size, language });
        try {
          await view.send(closing(running, 12));
          await dialog(view.page).waitFor();
          const within = "[role=dialog]";
          assert.deepEqual(await measure(view.page, { within }), []);
          assert.deepEqual(await measureControls(view.page, { within }), []);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      }
    });
});
