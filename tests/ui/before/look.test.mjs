// What both screens before a call show below the call: the line that begins here instead (docs/desktop.md
// section 11.9). Everything can be read, reached and named, in both languages and both themes.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { button, connect, COPY, FOLDER, SCREENS, TASK, windows } from "./open.mjs";

const inWindow = windows();
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 424, height: 800 };

const LINE = {
  en: { begin: "You can also start here, without a chat.", folder: FOLDER, task: TASK },
  ko: { begin: "대화 없이 여기서 시작할 수도 있습니다.", folder: "폴더 열기…", task: "새 작업…" },
};
const NEEDS = {
  en: "To start a task, connect Claude Code or Codex.",
  ko: "새 작업을 시작하려면 Claude Code나 Codex를 연결해야 합니다.",
};
/** The sentence and the names of the buttons, without the keys they show. */
const lineOf = (page) =>
  page.locator(".tl-begin").evaluate((line) => ({
    says: line.querySelector("p").textContent,
    has: [...line.querySelectorAll("button")].map(({ firstChild }) => firstChild.textContent),
  }));
const darks = (page, within) => page.locator(`${within} .kit-btn-dark`).allInnerTexts();

for (const [screen, { within }] of Object.entries(SCREENS))
  describe(screen, { concurrency: 4 }, () => {
    const readable = async (page) => {
      assert.deepEqual(await measure(page, { within }), []);
      assert.deepEqual(await measureControls(page, { within }), []);
    };

    for (const language of ["ko", "en"])
      for (const theme of ["light", "dark"])
        test(`the line below the call: ${language}, ${theme}`, async () => {
          const { begin, folder, task } = LINE[language];
          for (const [project, size, has] of [
            [false, WIDE, [folder, task]],
            // The folder of an open project is chosen.
            [true, WIDE, [task]],
            [false, NARROW, [folder, task]],
          ])
            await inWindow({ screen, project, language, theme, size }, async (_view, page) => {
              assert.deepEqual(await lineOf(page), { says: begin, has });
              // The call comes first, and nothing here is as loud as it.
              assert.equal(await page.locator(`${within} li`).count(), 2);
              assert.deepEqual(await darks(page, within), []);
              await readable(page);
            });
        });

    for (const [language, theme] of [
      ["ko", "light"],
      ["en", "dark"],
    ])
      test(`without a connected agent the line says why no task starts: ${language}, ${theme}`, async () => {
        for (const project of [false, true])
          await inWindow(
            { screen, project, language, theme, change: connect() },
            async (_view, page) => {
              const { folder } = LINE[language];
              assert.deepEqual(await lineOf(page), { says: NEEDS[language], has: [folder] });
              assert.equal((await darks(page, within)).length, 1, "the way to the settings alone");
              await readable(page);
            },
          );
      });

    test("Cursor alone does no task here, and Codex alone does", async () => {
      await inWindow({ screen, change: connect("cursor") }, async (_view, page) => {
        assert.deepEqual(await lineOf(page), { says: NEEDS.en, has: [FOLDER] });
        await readable(page);
      });
      await inWindow({ screen, change: connect("codex") }, async (_view, page) =>
        assert.deepEqual(await lineOf(page), { says: LINE.en.begin, has: [TASK] }),
      );
    });

    test("Tab reaches the buttons in the order they stand, and each has a name and its keys", () =>
      inWindow({ screen, project: false }, async (_view, page) => {
        const names = [...COPY, FOLDER, TASK];
        await button(page, names[0]).focus();
        for (const [at, name] of names.entries()) {
          if (at > 0) await page.keyboard.press("Tab");
          const own = button(page, name);
          assert.ok(await own.evaluate((one) => one === document.activeElement), name);
        }
        for (const [name, keys] of [
          [FOLDER, "Control+O"],
          [TASK, "Control+N"],
        ])
          assert.equal(await button(page, name).getAttribute("aria-keyshortcuts"), keys);
      }));

    test("in a low window the line is scrolled to", () =>
      inWindow(
        { screen, project: false, size: { width: 720, height: 320 } },
        async (_view, page) => {
          const own = button(page, TASK);
          await own.scrollIntoViewIfNeeded();
          const { y, height } = await own.boundingBox();
          // The browser scrolls by whole pixels.
          assert.ok(y > 44 && y + height < 321, `${y} ${height}`);
        },
      ));

    test("the name in the title bar of a window without a project stays a name", () =>
      inWindow({ screen, project: false }, async (_view, page) => {
        assert.match(await page.locator(".ui-title").innerText(), /LEMON/);
        assert.equal(await page.locator(".ui-title [aria-haspopup=menu]").count(), 0);
      }));
  });

test("the canvas of a conversation that called and has no plan yet has no such line", () =>
  inWindow({ screen: "canvas" }, async (view, page) => {
    const now = await page.evaluate(() => Date.now());
    const call = {
      ...{ id: "codex/new", project: "w-expense-cli", origin: "called", run: null, agent: "codex" },
      ...{ conversation: "new", session: 1, title: "New", state: "working", called: now },
      ...{ ended: null, resume: null, reading: null },
      reach: { by: "hooks", send: "tool", why: null, hold: null },
    };
    await view.put({ calls: [call] });
    await page.getByText("The plan appears here once it arrives").waitFor();
    assert.equal(await page.locator(".tl-begin").count(), 0);
  }));
