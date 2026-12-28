// The keys on another system (docs/ui.md): what is written with Ctrl is pressed with Cmd on macOS, and
// the window says Cmd there wherever it says a key. Alt stays Alt.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { all, readTree } from "./tree.ts";
import { openShot, WINDOWS } from "./windows.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** A window that Chromium says is on such a system. */
async function inWindow(platform, options, run) {
  const view = await harness.open(options);
  const { page } = view;
  try {
    await page.addInitScript((platform) => {
      Object.defineProperty(Navigator.prototype, "platform", { get: () => platform });
    }, platform);
    await page.reload();
    await page.locator(".app-screen > *").first().waitFor({ state: "attached" });
    await run(page, view);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const isOnScreen = (locator) => locator.waitFor({ timeout: 3_000 });
const modeIs = (page, mode) =>
  isOnScreen(page.getByRole("banner").getByRole("radio", { name: mode, checked: true }));
const SMALL = { width: 480, height: 640 };

for (const [system, platform, held, other, shown, spoken] of [
  ["macOS", "MacIntel", "Meta", "Control", "Cmd", "Meta"],
  ["Windows", "Win32", "Control", "Meta", "Ctrl", "Control"],
])
  describe(`the keys on ${system}`, { concurrency: 4 }, () => {
    test("go to Pro and back", () =>
      inWindow(platform, { address: "lite:ask" }, async (page) => {
        await modeIs(page, "Lite");
        await page.keyboard.press(`${other}+Shift+m`);
        await modeIs(page, "Lite");
        await page.keyboard.press(`${held}+Shift+m`);
        await modeIs(page, "Pro");
        await page.keyboard.press(`${held}+Shift+m`);
        await modeIs(page, "Lite");
      }));

    for (const [where, size] of [
      ["the workbench", {}],
      ["the small window", { size: SMALL }],
    ])
      test(`go to the tabs of ${where}`, () =>
        inWindow(platform, { address: "pro:ask", ...size }, async (page) => {
          for (const [key, name] of [
            ["2", /^Changes/],
            ["3", /^Decisions/],
            ["1", /^Map/],
          ]) {
            const tab = page.getByRole("tab", { name });
            await page.keyboard.press(`${other}+${key}`);
            assert.equal(await tab.getAttribute("aria-selected"), "false");
            await page.keyboard.press(`${held}+${key}`);
            await isOnScreen(page.getByRole("tab", { name, selected: true }));
          }
        }));

    test("open and close the panels, the finder and a new task", () =>
      inWindow(platform, { address: "pro:ask" }, async (page) => {
        const files = page.getByRole("tree", { name: "Files" });
        await files.waitFor();
        await page.keyboard.press(`${held}+b`);
        await files.waitFor({ state: "detached" });
        await page.keyboard.press(`${other}+k`);
        assert.equal(await page.getByRole("dialog").count(), 0);
        for (const key of ["k", "n"]) {
          await page.keyboard.press(`${held}+${key}`);
          await isOnScreen(page.getByRole("dialog"));
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "detached" });
        }
      }));

    test("make everything larger and give it its size back", () =>
      inWindow(platform, { address: "lite:ask" }, async (page, view) => {
        const zooms = async () =>
          (await view.acts("settings")).flatMap(({ change }) => change?.zoom ?? []);
        await page.keyboard.press(`${other}+=`);
        await page.keyboard.press(`${held}+=`);
        await page.keyboard.press(`${held}+0`);
        const until = Date.now() + 3_000;
        while ((await zooms()).at(-1) !== 1 && Date.now() < until) await page.waitForTimeout(50);
        assert.equal((await zooms()).at(-1), 1);
      }));

    test("allow a request with Alt", () =>
      inWindow(platform, { address: "pro:ask" }, async (page, view) => {
        await view.answer("approval.decide", { result: { ok: true } });
        await page.waitForTimeout(800);
        // Option with a letter gives another sign on macOS.
        await page.evaluate(() =>
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              ...{ key: "å", code: "KeyA", altKey: true, bubbles: true, cancelable: true },
            }),
          ),
        );
        await page.waitForTimeout(100);
        assert.equal((await view.calls("approval.decide")).length, 1);
      }));

    test("are said with the name they have there", () =>
      inWindow(platform, { address: "pro:ask" }, async (page) => {
        const isRight = async () => {
          const texts = await page.locator("kbd").allTextContents();
          const entries = all(await readTree(page));
          const read = entries.flatMap(({ states }) => states.keyshortcuts ?? []);
          const wrong = shown === "Cmd" ? /Ctrl|Control/ : /Cmd|Meta/;
          assert.deepEqual(
            [...texts, ...read].filter((one) => wrong.test(one)),
            [],
          );
          return { texts, read };
        };
        const { texts, read } = await isRight();
        assert.ok(texts.includes(`${shown} K`), texts.join());
        for (const keys of ["B", "J", "Alt+B", "1", "2", "3", "Shift+M"])
          assert.ok(read.includes(`${spoken}+${keys}`), `${spoken}+${keys} in ${read.join()}`);

        await page.getByRole("button", { name: /^Project: / }).click();
        await isOnScreen(page.getByRole("menuitem").filter({ hasText: `${shown} O` }));
        await isRight();
        await page.keyboard.press("Escape");

        await page
          .getByRole("button", { name: /Files$/ })
          .first()
          .focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        const tip = page.locator(".ui-tooltip kbd");
        await isOnScreen(tip);
        assert.equal(await tip.innerText(), `${shown} B`);

        await page.keyboard.press(`${held}+k`);
        await page.keyboard.type("panel");
        await isOnScreen(page.locator(".start-find-row kbd").filter({ hasText: shown }).first());
        await isRight();
        await page.keyboard.press("Escape");

        await page.keyboard.press(`${held}+n`);
        await isOnScreen(page.getByRole("dialog"));
        await isRight();
      }));

    test("start a new task from its text", () =>
      inWindow(platform, { address: "pro:ask" }, async (page, view) => {
        await page.keyboard.press(`${held}+n`);
        const text = page.getByRole("dialog").getByRole("textbox").first();
        await view.answer("coderun.start", { result: { id: "run-new" } });
        await text.fill("Sort the list by date");
        await text.press(`${other}+Enter`);
        await page.waitForTimeout(200);
        assert.equal((await view.calls("coderun.start")).length, 0);
        await text.press(`${held}+Enter`);
        const until = Date.now() + 3_000;
        while (!(await view.calls("coderun.start")).length && Date.now() < until)
          await page.waitForTimeout(50);
        assert.equal((await view.calls("coderun.start")).length, 1);
      }));
  });

describe("the key between Lite and Pro is there wherever the switch is", { concurrency: 4 }, () => {
  test("also where the versions do not fit", async () => {
    const shot = WINDOWS.find(({ name }) => name === "lite-versions");
    const view = await openShot(harness, shot);
    try {
      await modeIs(view.page, "Lite");
      await view.page.keyboard.press("Control+Shift+m");
      await modeIs(view.page, "Pro");
    } finally {
      await view.close();
    }
  });

  test("also over the settings, which stay open", async () => {
    const view = await harness.open({ address: "pro:ask" });
    try {
      const { page } = view;
      await page.keyboard.press("Control+,");
      const settings = page.getByRole("dialog");
      await isOnScreen(settings.getByRole("button", { name: "Rules" }));
      // They have the same choice, and it follows.
      for (const name of ["Lite", "Pro"]) {
        await page.keyboard.press("Control+Shift+m");
        await isOnScreen(settings.getByRole("radio", { name, checked: true }));
      }
      // Every other key of the window waits until they are closed.
      await page.keyboard.press("Control+k");
      await page.keyboard.press("Control+b");
      assert.equal(await settings.count(), 1);
      await page.keyboard.press("Escape");
      await isOnScreen(page.getByRole("tree", { name: "Files" }));
    } finally {
      await view.close();
    }
  });

  test("and not under a dialog that asks for something", async () => {
    const view = await harness.open({ address: "pro:ask" });
    try {
      const { page } = view;
      await page.keyboard.press("Control+n");
      await isOnScreen(page.getByRole("dialog"));
      await page.keyboard.press("Control+Shift+m");
      await page.waitForTimeout(200);
      await isOnScreen(page.getByRole("dialog"));
      await page.keyboard.press("Escape");
      await modeIs(page, "Pro");
    } finally {
      await view.close();
    }
  });

  test("and not in the first setup", async () => {
    const view = await harness.open({ address: "setup:mode:lite" });
    try {
      await view.page.keyboard.press("Control+Shift+m");
      await view.page.waitForTimeout(200);
      assert.deepEqual(
        (await view.acts("settings")).filter(({ change }) => change?.mode),
        [],
      );
    } finally {
      await view.close();
    }
  });
});
