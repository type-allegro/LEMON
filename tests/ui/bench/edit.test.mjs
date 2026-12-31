// Editing in the file view of the timeline (docs/inside.md section 10, `Editing a file`): the field, what
// goes to the host, what a refusal leaves, and that no press but `Discard` loses what was typed. The host
// of these tests keeps the files and writes them as the real one does (open.ts).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { LINE_END, LINE_START, TEXT_END, UNDO } from "../keys.ts";
import { measure, measureControls } from "../measure.ts";
import { storyOf } from "../story/host.ts";
import { HERE, OTHER, settled, withFiles } from "./open.ts";
import { backTo, button, clock, isKnown, QUIET, toNow, word } from "./words.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const FILE = "src/budget.mjs";
const STORE = "src/io/store.mjs";
/** A file in two copies: the folder has neither of the versions. */
const COPIED = "src/io/csv.mjs";
/** A file nobody changed: all of its lines are there. */
const SAME = "src/core/money.mjs";
const MIB = 1024 * 1024;

const inFiles = (options, run) =>
  withFiles(harness, { scene: "pro-now", language: "en", theme: "dark", ...options }, run);
const field = (page) => page.locator("textarea");
const lines = (page) => page.locator(".tl-vcode");
const head = (page) => page.locator(".tl-vsub");
const notice = (page) => page.locator(".tl-vask");
const openTab = (page, name) => page.locator(".tl-ptab-one", { hasText: name });
const shown = (page) => page.locator(".tl-viewer").getAttribute("aria-label");
const offered = (page, language = "en") => button(page, language, "time.edit").count();
/** What was sent to be written. Each save has an ID of its own, so that it counts once. */
const sent = async (view) =>
  (await view.calls("file.write")).map(({ change, ...params }) => {
    assert.match(change, /^[0-9a-f-]{36}$/);
    return params;
  });
/** Its keys are no part of the name. */
const saveButton = (page, language = "en") => button(page, language, "time.edit.save");
const question = (language, name) => word(language, "time.edit.ask").replace(/\{name[^}]*\}/, name);
const focused = (page) =>
  page.evaluate(() => {
    const { tagName, className, textContent } = document.activeElement;
    return tagName === "BUTTON" ? textContent : tagName === "TEXTAREA" ? "field" : className;
  });
/** Two decisions of a person are 0.7 s apart (ui/state/decide.ts). */
const PRESS_MS = 750;

/** Opens the field with the keys and writes at the end of the line the caret is in. */
async function write(page, text = " // mine") {
  await page.keyboard.press("Control+e");
  await field(page).waitFor();
  await page.keyboard.press(LINE_END);
  await page.keyboard.type(text);
}

describe("a file is edited and saved", AT_ONCE, () => {
  for (const language of ["en", "ko"])
    test(`with the buttons, ${language}`, () =>
      inFiles({ language }, async (page, folder, view) => {
        const before = await folder.read(FILE);
        await button(page, language, "time.edit").click();
        assert.equal(await field(page).inputValue(), before);
        assert.equal(await focused(page), "field");
        const name = word(language, "time.edit.field").replace(/\{name[^}]*\}/, "budget.mjs");
        assert.equal(await page.getByRole("textbox", { name, exact: true }).count(), 1);
        const save = saveButton(page, language);
        assert.equal(await save.isDisabled(), true);

        const after = before.replace("return null;", "return 0;");
        await field(page).fill(after);
        const dot = page.getByRole("img", { name: word(language, "time.edit.unsaved") });
        assert.equal(await openTab(page, "budget.mjs").locator(dot).count(), 1);
        await save.click();
        await field(page).waitFor({ state: "detached" });
        assert.equal(await folder.read(FILE), after);
        assert.equal((await sent(view)).length, 1);
        assert.equal(await dot.count(), 0);

        // The lines are there again, with the change as one of the person.
        assert.match(await lines(page).innerText(), /return 0;/);
        assert.match(await head(page).innerText(), language === "en" ? /You, 14:31/ : /나, 14:31/);
        assert.match(await head(page).innerText(), /\+14/);
        assert.equal(await offered(page, language), 1);
      }));

  test("with the keys alone", () =>
    inFiles({}, async (page, folder, view) => {
      const before = await folder.read(FILE);
      await write(page);
      assert.equal(await focused(page), "field");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.type("x");
      // Escape leaves the field and not the editing. Tab and Ctrl E go back to it.
      await page.keyboard.press("Escape");
      assert.equal(await focused(page), "tl-vcode");
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "field");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+e");
      assert.equal(await focused(page), "field");
      await page.keyboard.type("y");

      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      const [first] = before.split("\n");
      const after = before.replace(first, `${first} // mine\n  xy`);
      assert.equal(await folder.read(FILE), after);
      const [{ was, ...params }] = await sent(view);
      assert.deepEqual(params, { project: HERE, path: FILE, text: after });
      assert.match(was, /^[0-9a-f]{64}$/);
      // The keys go on where the field was.
      assert.equal(await focused(page), "tl-vcode");
      await page.keyboard.press("Control+e");
      await field(page).waitFor();
      assert.equal(await field(page).inputValue(), after);
    }));

  test("and what Tab wrote is taken back with Ctrl Z", () =>
    inFiles({ files: { [FILE]: "a {\n\tb\n}\n" } }, async (page) => {
      await write(page, "");
      await page.keyboard.press("Tab");
      assert.equal(await field(page).inputValue(), "a {\t\n\tb\n}\n");
      await page.keyboard.press(UNDO);
      assert.equal(await field(page).inputValue(), "a {\n\tb\n}\n");
      assert.equal(await button(page, "en", "time.edit.save").count(), 1);
    }));

  test("with the line ends it has", () =>
    inFiles({ files: { [FILE]: "one\r\ntwo\nthree\r\n" } }, async (page, folder) => {
      await write(page, "!");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      assert.equal(await folder.read(FILE), "one!\r\n\r\ntwo\nthree\r\n");
    }));

  test("and nothing is sent for a text that is as it was read", () =>
    inFiles({}, async (page, folder, view) => {
      const before = await folder.read(FILE);
      await write(page, "x");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Control+s");
      assert.equal(await field(page).count(), 1);
      // The browser would open a dialog of its own for the keys.
      assert.equal(await saveButton(page).isDisabled(), true);
      assert.deepEqual(await sent(view), []);
      await button(page, "en", "time.edit.discard").click();
      await field(page).waitFor({ state: "detached" });
      assert.equal(await notice(page).count(), 0);
      assert.equal(await folder.read(FILE), before);
      assert.match(await head(page).innerText(), /Claude, 14:24/);
    }));

  test("the news of the host does not touch the field, and it tells of the save afterwards", () =>
    inFiles({}, async (page, folder, view) => {
      const before = await folder.read(FILE);
      const event = {
        ...{ kind: "edit", actor: "person", call: null, conversation: null, session: null },
        ...{ run: null, letter: null, step: null, ok: true, files: [FILE], added: 1, removed: 0 },
        ...{ text: { code: "x", args: {}, text: "x" }, source: "x", other: [], state: null },
      };
      await write(page);
      const at = await page.evaluate(() => Date.now());
      await view.happen([{ ...event, id: 90_001, at, until: at }]);
      await settled(view);
      assert.match(await field(page).inputValue(), /\/\/ mine/);
      assert.equal(await focused(page), "field");
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      const after = await folder.read(FILE);
      assert.notEqual(after, before);
      assert.match(await head(page).innerText(), /You, 14:31/);
      // What the host says of the file takes the place of what the view knew by itself.
      await view.answer("changes.file", {
        result: { path: FILE, baseText: null, headText: after, status: "added" },
      });
      await view.happen([{ ...event, id: 90_002, at, until: at }]);
      await settled(view);
      assert.match(await lines(page).innerText(), /\/\/ mine/);
    }));
});

describe("the field takes the place of the lines", AT_ONCE, () => {
  const LONG = Array.from({ length: 400 }, (_, i) => `line(${i + 1});`).join("\n");

  test("where they were, in their type, with their numbers", () =>
    inFiles({ files: { [SAME]: LONG } }, async (page) => {
      await page.locator(".tl-tf", { hasText: "money.mjs" }).click();
      await lines(page).locator(".kit-cl").first().waitFor();
      const reading = await page.evaluate(() => {
        const [number, , text] = document.querySelector(".tl-vcode .kit-cl").children;
        const range = document.createRange();
        range.selectNodeContents(text);
        const { font, lineHeight, color } = getComputedStyle(text);
        const right = (one) => {
          range.selectNodeContents(one);
          return range.getBoundingClientRect().right;
        };
        const { top, left } = range.getBoundingClientRect();
        return { look: [font, lineHeight, color], top, left, right: right(number) };
      });
      await page.keyboard.press("Control+e");
      await field(page).waitFor();
      const editing = await page.evaluate(() => {
        const text = document.querySelector("textarea");
        const { font, lineHeight, color, borderWidth } = getComputedStyle(text);
        const { top, left } = text.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(".tl-edit-ns > div"));
        const { right } = range.getBoundingClientRect();
        return { look: [font, lineHeight, color], top, left, right, borderWidth };
      });
      assert.deepEqual(editing.look, reading.look);
      assert.equal(editing.borderWidth, "0px");
      for (const side of ["left", "right"])
        assert.ok(Math.abs(editing[side] - reading[side]) < 1, `${side}: ${editing[side]}`);
      // The letters stand in the middle of a line of 21 px.
      assert.ok(Math.abs(editing.top - reading.top) < 4, `top: ${editing.top}`);
    }));

  test("from the line that was at the top, and the lines go on where the field was", () =>
    inFiles({ files: { [SAME]: LONG } }, async (page, _, view) => {
      await page.locator(".tl-tf", { hasText: "money.mjs" }).click();
      await settled(view);
      const top = () => lines(page).evaluate((box) => box.scrollTop);
      await lines(page).evaluate((box) => (box.scrollTop = 6 + 99 * 21));
      await page.keyboard.press("Control+e");
      await field(page).waitFor();
      assert.equal(await top(), 6 + 99 * 21);
      await page.keyboard.type("here ");
      assert.match(await field(page).inputValue(), /\nhere line\(100\);\n/);

      // The caret stays in sight, down to the last line.
      await page.keyboard.press(TEXT_END);
      const { left, height } = await lines(page).evaluate((box) => ({
        left: box.scrollHeight - box.scrollTop - box.clientHeight,
        height: box.clientHeight,
      }));
      assert.ok(left < height / 2, `${left} px below the caret`);
      const last = page.locator(".tl-edit-ns > div").last();
      assert.match(await last.textContent(), /\n400$/);
      const [numbers, text] = await Promise.all(
        [last, field(page)].map((one) => one.evaluate((e) => e.getBoundingClientRect().bottom)),
      );
      assert.equal(numbers, text);
      await page.keyboard.press("Escape");
      await lines(page).evaluate((box) => (box.scrollTop = 6 + 199 * 21));
      await button(page, "en", "time.edit.discard").click();
      await notice(page).getByRole("button", { name: "Discard" }).click();
      await field(page).waitFor({ state: "detached" });
      assert.equal(await top(), 6 + 199 * 21);
    }));

  test("and a press below the last line is one on the field", () =>
    inFiles({ files: { [FILE]: "one\ntwo" } }, async (page) => {
      await write(page, "");
      await page.keyboard.press("Escape");
      const { x, y, width, height } = await lines(page).boundingBox();
      await page.mouse.click(x + width / 2, y + height - 20);
      assert.equal(await focused(page), "field");
      await page.keyboard.type("!");
      assert.equal(await field(page).inputValue(), "one\ntwo!");
      assert.equal(await lines(page).evaluate((one) => one.scrollHeight - one.clientHeight), 0);
    }));

  test("and a long line goes on to the right, with the caret in sight", () =>
    inFiles({ files: { [FILE]: `${"long ".repeat(80)}\nshort\n` } }, async (page) => {
      await write(page, "end");
      const box = await lines(page).evaluate((one) => ({
        left: one.scrollLeft,
        most: one.scrollWidth - one.clientWidth,
      }));
      assert.ok(box.most > 1000 && box.most - box.left < 100, JSON.stringify(box));
      await page.keyboard.press(LINE_START);
      assert.ok((await lines(page).evaluate((one) => one.scrollLeft)) <= 56);
      const inside = await field(page).evaluate((one) => [
        one.scrollWidth - one.clientWidth,
        one.scrollHeight - one.clientHeight,
      ]);
      assert.deepEqual(inside, [0, 0]);
      // The lines are seen from their beginning again.
      await page.keyboard.press(LINE_END);
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      assert.equal(await lines(page).evaluate((one) => one.scrollLeft), 0);
    }));
});

describe("the host refuses", AT_ONCE, () => {
  test("a file that changed meanwhile, and Reload asks before the text goes", () =>
    inFiles({}, async (page, folder, view) => {
      await write(page);
      const mine = await field(page).inputValue();
      await folder.put(FILE, "theirs\n");
      await page.keyboard.press("Control+s");
      await notice(page).getByRole("alert").waitFor();
      assert.equal(await notice(page).getByRole("alert").innerText(), OTHER.en);
      assert.equal(await field(page).inputValue(), mine);
      assert.equal(await folder.read(FILE), "theirs\n");

      const reload = button(page, "en", "time.edit.reload");
      await reload.click();
      assert.match(await notice(page).innerText(), /Discard the changes to budget\.mjs\?/);
      assert.equal(await focused(page), "Keep editing");
      await page.keyboard.press("Enter");
      assert.equal(await field(page).inputValue(), mine);
      assert.equal(await focused(page), "field");
      // The reason is still there, and so is the way on.
      await reload.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Shift+Tab");
      assert.equal(await focused(page), "Discard");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("textarea").value === "theirs\n");
      assert.equal(await notice(page).count(), 0);
      assert.equal(await focused(page), "field");

      await page.waitForTimeout(PRESS_MS);
      await page.keyboard.press(TEXT_END);
      await page.keyboard.type("mine");
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      assert.equal(await folder.read(FILE), "theirs\nmine");
      const [first, second] = await sent(view);
      assert.notEqual(first.was, second.was);
    }));

  test("for another reason, which stands above the field with the text still in it", () =>
    inFiles({}, async (page, folder, view) => {
      const before = await folder.read(FILE);
      const message = "There is no room left on the disk.";
      await view.answer("file.write", { error: { kind: "io", message } });
      await write(page);
      await page.keyboard.press("Control+s");
      await notice(page).waitFor();
      assert.equal(await notice(page).innerText(), message);
      assert.equal(await button(page, "en", "time.edit.reload").count(), 0);
      const above = await notice(page).evaluate(
        (one) =>
          one.getBoundingClientRect().bottom <=
          document.querySelector(".tl-vcode").getBoundingClientRect().top,
      );
      assert.ok(above);
      assert.match(await field(page).inputValue(), /\/\/ mine/);
      assert.equal(await folder.read(FILE), before);
      assert.equal(await focused(page), "field");
    }));

  test("while the host is away nothing can be saved, and the text stays", () =>
    inFiles({}, async (page, folder, view) => {
      await write(page);
      await view.send({ type: "host", host: { state: "away" } });
      const save = saveButton(page);
      await page.waitForFunction(() => document.querySelector(".tl-vsub .kit-btn-dark").disabled);
      await page.keyboard.press("Control+s");
      assert.deepEqual(await sent(view), []);
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await save.click();
      await field(page).waitFor({ state: "detached" });
      assert.match(await folder.read(FILE), /\/\/ mine/);
    }));
});

describe("the question", AT_ONCE, () => {
  /** Each way out of the field, and what is on screen after it. */
  const WAYS = {
    "another file": [
      (page) => openTab(page, "store.mjs").click(),
      async (page) => (await shown(page)) === STORE,
    ],
    "a file of the tree": [
      (page) => page.locator(".tl-tf", { hasText: "add.mjs" }).click(),
      async (page) => (await shown(page)) === "src/commands/add.mjs",
    ],
    "another tab of the window": [
      (page, language) => button(page, language, "time.tab.flow").click(),
      async (page) => (await page.locator(".tl-viewer").count()) === 0,
    ],
    "the other mode": [
      (page) => page.getByRole("radio", { name: "Lite" }).click(),
      async (page) => (await page.locator(".tl-viewer").count()) === 0,
    ],
    "an earlier moment": [
      (page, language) => button(page, language, "time.move.before").click(),
      async (page) => (await clock(page)) !== "14:31",
    ],
  };
  for (const language of ["en", "ko"])
    for (const [name, [go, isThere]] of Object.entries(WAYS))
      test(`before ${name}, ${language}`, () =>
        inFiles({ language }, async (page, folder, view) => {
          const before = await folder.read(FILE);
          await write(page);
          const mine = await field(page).inputValue();
          await go(page, language);
          const asked = page.getByRole("group", { name: question(language, "budget.mjs") });
          await asked.waitFor();
          assert.equal(await page.getByRole("dialog").count(), 0);
          await page.waitForFunction(() => document.activeElement?.closest(".tl-vask"));
          assert.equal(await focused(page), word(language, "time.edit.keep"));
          // There is one button of this name.
          assert.equal(await button(page, language, "time.edit.discard").count(), 1);
          await page.keyboard.press("Escape");
          assert.equal(await field(page).inputValue(), mine);
          assert.equal(await focused(page), "field");
          assert.equal(await asked.count(), 0);

          await go(page, language);
          await asked.getByRole("button", { name: word(language, "time.edit.discard") }).click();
          await settled(view);
          assert.equal(await field(page).count(), 0);
          assert.ok(await isThere(page));
          assert.equal(await folder.read(FILE), before);
          assert.deepEqual(await sent(view), []);
        }));

  test("comes before another project, from its menu", () =>
    inFiles({}, async (page) => {
      await write(page);
      await page.getByRole("button", { name: /expense-cli/ }).click();
      await page.getByRole("menu").getByText("shop-web", { exact: true }).click();
      await notice(page).waitFor();
      await page.waitForFunction(() => document.activeElement?.closest(".tl-vask"));
      await page.waitForTimeout(300);
      assert.equal(await focused(page), "Keep editing");
      await page.keyboard.press("Enter");
      assert.match(await field(page).inputValue(), /\/\/ mine/);
    }));

  test("comes with Discard, and the text can be saved in place of an answer", () =>
    inFiles({}, async (page, folder) => {
      await write(page);
      await button(page, "en", "time.edit.discard").click();
      assert.match(await notice(page).innerText(), /Discard the changes to budget\.mjs\?/);
      await button(page, "en", "time.edit.keep").click();
      await openTab(page, "store.mjs").click();
      await notice(page).waitFor();
      await page.keyboard.press("Control+s");
      // It goes where the person wanted, for nothing is lost by it.
      await page.waitForFunction(
        () => document.querySelector(".tl-viewer").ariaLabel === "src/io/store.mjs",
      );
      assert.match(await folder.read(FILE), /\/\/ mine/);
    }));

  test("does not come where nothing was typed", () =>
    inFiles({}, async (page) => {
      await write(page, "");
      await openTab(page, "store.mjs").click();
      assert.equal(await shown(page), STORE);
      assert.equal(await notice(page).count(), 0);
      await openTab(page, "budget.mjs").click();
      assert.equal(await field(page).count(), 0);
    }));
});

describe("Edit is offered for the file as the folder has it now", AT_ONCE, () => {
  test("and not at an earlier moment", () =>
    inFiles({}, async (page, _, view) => {
      assert.equal(await offered(page), 1);
      await backTo(page, "en", "14:28");
      await settled(view);
      await openTab(page, "budget.mjs").click();
      await settled(view);
      assert.equal(await offered(page), 0);
      await page.keyboard.press("Control+e");
      assert.equal(await field(page).count(), 0);
      await toNow(page, "en");
      await button(page, "en", "time.edit").waitFor();
    }));

  test("and not for the version of a copy", () =>
    inFiles({}, async (page, _, view) => {
      await openTab(page, "csv.mjs").click();
      await settled(view);
      assert.equal(await shown(page), COPIED);
      for (const version of await page.locator(".tl-seg button[aria-pressed]").all()) {
        if (!(await version.evaluate((one) => one.closest(".tl-vsub") !== null))) continue;
        await version.click();
        await settled(view);
        assert.equal(await offered(page), 0);
      }
      await page.keyboard.press("Control+e");
      assert.equal((await field(page).count()) + (await notice(page).count()), 0);
    }));

  test("and for the folder's own version beside those of copies, in a head of one line", () =>
    inFiles({}, async (page, folder, view) => {
      // The folder has a change of the file as well: the one the story has of another file.
      const { host } = storyOf("pro-now", "en");
      const [list] = (await view.calls("changes.list")).filter(({ scope }) => "since" in scope);
      const { result } = host.answer("changes.list", list);
      const own = { ...result.files.find(({ path }) => path === STORE), path: COPIED };
      const text = await folder.read(COPIED);
      const detail = { ...list, path: COPIED };
      await view.answer(`changes.list ${JSON.stringify(list)}`, {
        result: { ...result, files: [...result.files, own] },
      });
      await view.answer(`changes.file ${JSON.stringify(detail)}`, {
        result: { path: COPIED, status: "modified", baseText: `// old\n${text}`, headText: text },
      });
      await view.send({ type: "host", host: { state: "away" } });
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await settled(view);
      await openTab(page, "csv.mjs").click();
      await settled(view);
      for (const width of [1440, 1180, 1024, 800, 720]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(100);
        for (const version of ["Claude", "Folder", "Codex A"]) {
          await head(page).getByRole("button", { name: version, exact: true }).click();
          await settled(view);
          assert.equal(await offered(page), version === "Folder" ? 1 : 0, `${width} ${version}`);
          const gaps = await head(page).evaluate((one) => {
            const parts = [...one.children].map((part) => part.getBoundingClientRect());
            const { right } = one.getBoundingClientRect();
            return parts.map((part, i) => (parts[i + 1]?.left ?? right) - part.right);
          });
          assert.ok(Math.min(...gaps) >= 0, `${width} ${version}: ${gaps}`);
        }
      }
      await head(page).getByRole("button", { name: "Folder", exact: true }).click();
      await write(page, " // folder");
      assert.equal(await page.locator(".tl-vsub .tl-seg").count(), 0);
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      assert.match(await folder.read(COPIED), / \/\/ folder\n/);
    }));

  for (const language of ["en", "ko"])
    test(`and not above 1 MB, which it says when it is asked, ${language}`, () =>
      inFiles(
        { language, files: { [FILE]: { text: "a\n", size: MIB + 1 } } },
        async (page, _, view) => {
          assert.equal(await offered(page, language), 0);
          await page.keyboard.press("Control+e");
          const said = notice(page).getByRole("status");
          assert.equal(await said.innerText(), word(language, "time.edit.large"));
          assert.equal(await field(page).count(), 0);
          // It goes with the file.
          await openTab(page, "store.mjs").click();
          await settled(view);
          assert.equal(await notice(page).count(), 0);
          assert.equal(await offered(page, language), 1);
        },
      ));

  test("and not for what is no text or is gone", () =>
    inFiles({ files: { [FILE]: { text: null, size: 9 } } }, async (page, _, view) => {
      assert.equal(await offered(page), 0);
      await view.answer(`journal.file ${JSON.stringify({ workspace: HERE, path: STORE })}`, {
        error: { kind: "notFound", message: "It is gone." },
      });
      await openTab(page, "store.mjs").click();
      await settled(view);
      assert.equal(await offered(page), 0);
      await page.keyboard.press("Control+e");
      assert.equal((await field(page).count()) + (await notice(page).count()), 0);
    }));
});

describe("a small window", AT_ONCE, () => {
  const SMALL = { width: 720, height: 800 };
  const PHONE = { width: 360, height: 780 };

  test("of 360 px has no file view, and keeps what was typed until there is one again", () =>
    inFiles({}, async (page) => {
      await write(page);
      const mine = await field(page).inputValue();
      await page.keyboard.press(LINE_START);
      await page.keyboard.press("ArrowDown");
      await page.setViewportSize(PHONE);
      await field(page).waitFor({ state: "detached" });
      // Nothing is asked where the text stays.
      await button(page, "en", "time.tab.changes").click();
      await button(page, "en", "time.tab.time").click();
      assert.equal(await notice(page).count(), 0);
      await page.setViewportSize({ width: 1440, height: 900 });
      await field(page).waitFor();
      assert.equal(await field(page).inputValue(), mine);
      assert.equal(await openTab(page, "budget.mjs").locator(".tl-dot-own").count(), 1);
      // The caret is where it was.
      await page.keyboard.press("Control+e");
      await page.keyboard.type("x");
      assert.equal((await field(page).inputValue()).split("\n")[1][0], "x");
      // The field that came back is asked about as the first one.
      await openTab(page, "store.mjs").click();
      await notice(page).waitFor();
      assert.equal(await shown(page), FILE);
    }));

  for (const language of ["en", "ko"])
    test(`has the tree in a drawer, and the question comes from there, ${language}`, () =>
      inFiles({ language, size: SMALL }, async (page, _, view) => {
        await write(page);
        await button(page, language, "time.files.list").click();
        const name = page.locator(".tl-tree .tl-tf", { hasText: "store.mjs" });
        await name.click();
        await notice(page).waitFor();
        await page.waitForFunction(() => document.activeElement?.closest(".tl-vask"));
        await page.waitForTimeout(300);
        assert.equal(await focused(page), word(language, "time.edit.keep"));
        assert.equal(await page.locator(".tl-tree").count(), 0);
        await button(page, language, "time.edit.discard").click();
        await settled(view);
        assert.equal(await shown(page), STORE);
      }));
});

describe("each state is seen whole", AT_ONCE, () => {
  const STATES = {
    reading: async () => {},
    editing: (page) => write(page),
    refused: async (page, folder) => {
      await write(page);
      await folder.put(FILE, "theirs\n");
      await page.keyboard.press("Control+s");
      await notice(page).waitFor();
    },
    asked: async (page) => {
      await write(page);
      await openTab(page, "store.mjs").click();
      await notice(page).waitFor();
    },
  };
  const SIZES = [
    { width: 1440, height: 900 },
    { width: 1024, height: 800 },
    { width: 720, height: 800 },
  ];
  const LOOKS = [
    ["en", "light"],
    ["en", "dark"],
    ["ko", "light"],
    ["ko", "dark"],
  ];
  for (const [state, bring] of Object.entries(STATES))
    for (const [language, theme] of LOOKS)
      test(`${state}, ${language}, ${theme}`, () =>
        inFiles({ language, theme }, async (page, folder) => {
          await bring(page, folder);
          for (const size of SIZES) {
            await page.setViewportSize(size);
            await page.waitForTimeout(100);
            const found = await measure(page, { within: ".tl-viewer", quiet: QUIET });
            const wrong = found.filter((one) => !isKnown(one, theme));
            assert.deepEqual(wrong, [], `${size.width} px`);
            // The head keeps its one line, and no button of it leaves the view.
            const { height, over } = await head(page).evaluate((one) => ({
              height: one.getBoundingClientRect().height,
              over: one.scrollWidth - one.clientWidth,
            }));
            assert.deepEqual([height, over], [40, 0], `${size.width} px`);
          }
        }));

  for (const state of ["editing", "refused", "asked"])
    test(`${state}: each control has a name and shows the focus`, () =>
      inFiles({}, async (page, folder) => {
        await STATES[state](page, folder);
        const found = await measureControls(page, { within: ".tl-viewer" });
        // A field shows the focus by its caret alone, for it has no frame of its own.
        assert.deepEqual(
          found.filter(({ kind, what }) => !(kind === "focus" && what.startsWith("textarea."))),
          [],
        );
      }));
});
