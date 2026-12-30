// The line of a newer version under the title bar (docs/desktop.md section 14.12). The bridge of the
// tests tells of it and answers: nothing here asks the network or installs anything.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { NEWER, onUpdate } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens a window without another line, runs the test, and expects no error and no request outside. */
const inWindow = async (options, run) => {
  const view = await harness.open({ address: "lite:run", ...options });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const LINE = ".app-main > .ui-notice";
const line = (page) => page.locator(LINE);
const button = (page, name) => line(page).getByRole("button", { name, exact: true });
const tell = (view, update) => view.send({ type: "update", update });
const asked = async (view) => (await view.acts("update")).map(({ what }) => what);
/** The names of all buttons of the line, and which of them are off. */
const buttons = (page) =>
  line(page)
    .getByRole("button")
    .evaluateAll((all) =>
      all.map((one) => `${one.ariaLabel ?? one.innerText}${one.disabled ? " (off)" : ""}`),
    );
/** Keeps every sentence a screen reader gets. */
const listen = (page) =>
  page.evaluate(() => {
    window.said = [];
    const live = document.querySelector(".window > [aria-live]");
    new MutationObserver(() => live.textContent && window.said.push(live.textContent)).observe(
      live,
      { childList: true, characterData: true, subtree: true },
    );
  });
/** Goes on with Tab until the control with this name has the focus. */
const tabTo = async (page, name) => {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(
      () => document.activeElement.ariaLabel ?? document.activeElement.innerText,
    );
    if (at === name) return;
  }
  assert.fail(`${name} is not reached with Tab`);
};

/** What each state shows, in both languages: its words and its buttons. */
const STATES = {
  found: {
    en: ["LEMON 0.2.0 is here", "Update and restart", "Release notes", "Hide"],
    ko: ["LEMON 0.2.0 버전이 나왔습니다", "업데이트하고 다시 시작", "릴리스 노트", "숨기기"],
  },
  "found-elsewhere": {
    en: ["LEMON 0.2.0 is here", "Download", "Hide"],
    ko: ["LEMON 0.2.0 버전이 나왔습니다", "다운로드", "숨기기"],
  },
  getting: {
    en: ["Downloading LEMON 0.2.0 31 MB of 84 MB"],
    ko: ["LEMON 0.2.0 버전 다운로드 중 84 MB 중 31 MB"],
  },
  "getting-unsized": {
    en: ["Downloading LEMON 0.2.0"],
    ko: ["LEMON 0.2.0 버전 다운로드 중"],
  },
  checking: { en: ["Checking LEMON 0.2.0"], ko: ["LEMON 0.2.0 버전 확인 중"] },
  installing: { en: ["Installing LEMON 0.2.0"], ko: ["LEMON 0.2.0 버전 설치 중"] },
  failed: {
    en: [
      "The package could not be downloaded. Check the network connection and try again.",
      ...["Try again", "Download", "Hide"],
    ],
    ko: [
      "패키지를 다운로드하지 못했습니다. 네트워크 연결을 확인하고 다시 시도하세요.",
      ...["다시 시도", "다운로드", "숨기기"],
    ],
  },
  "failed-elsewhere": {
    en: [
      "The package could not be downloaded. Check the network connection and try again.",
      ...["Download", "Hide"],
    ],
    ko: [
      "패키지를 다운로드하지 못했습니다. 네트워크 연결을 확인하고 다시 시도하세요.",
      ...["다운로드", "숨기기"],
    ],
  },
};

describe("the line of a newer version", { concurrency: 5 }, () => {
  test("nothing stands there before the main process tells of one, and after it is gone", () =>
    inWindow({}, async (view, page) => {
      await page.waitForTimeout(100);
      assert.equal(await line(page).count(), 0);
      await tell(view, NEWER.found);
      await line(page).waitFor();
      await tell(view, { state: "none" });
      await line(page).waitFor({ state: "detached" });
    }));

  for (const language of ["en", "ko"])
    test(`${language}: every state has its words and its buttons, in one row`, () =>
      inWindow({ language }, async (view, page) => {
        for (const [name, words] of Object.entries(STATES)) {
          const [said, ...names] = words[language];
          await tell(view, NEWER[name]);
          await page.waitForFunction(
            ([selector, said]) => {
              const texts = [...document.querySelectorAll(`${selector} > :is(b, p)`)];
              return texts.map((one) => one.textContent).join(" ") === said;
            },
            [LINE, said],
          );
          assert.deepEqual(await buttons(page), names, name);
          assert.equal((await line(page).boundingBox()).height, 36, name);
        }
      }));

  for (const width of [1440, 480])
    test(`${width}: every state can be read and reached`, async () => {
      for (const [language, theme] of [
        ["en", "light"],
        ["ko", "dark"],
      ])
        await inWindow({ language, theme, size: { width, height: 640 } }, async (view, page) => {
          for (const running of [0, 1]) {
            await view.put({ running });
            for (const [name, update] of Object.entries(NEWER)) {
              // Work that runs changes only a line with the button that waits for it.
              if (running && !update.self) continue;
              await tell(view, update);
              await line(page).waitFor();
              await page.waitForTimeout(50);
              const about = `${name} ${language} ${running}`;
              assert.deepEqual(
                await measure(page, { within: LINE, quiet: ":disabled" }),
                [],
                about,
              );
              assert.deepEqual(await measureControls(page, { within: LINE }), [], about);
            }
          }
        });
    });

  test("the press updates, and what is new opens in the browser", () =>
    inWindow({}, async (view, page) => {
      await onUpdate(view, "apply", { update: NEWER.getting });
      await tell(view, NEWER.found);
      await button(page, "Release notes").click();
      assert.deepEqual(await asked(view), ["page"]);
      await button(page, "Update and restart").click();
      await line(page).filter({ hasText: "Downloading LEMON 0.2.0" }).waitFor();
      assert.deepEqual(await asked(view), ["page", "apply"]);
    }));

  test("it is off while work runs, with the reason, and on by itself after it", () =>
    inWindow({}, async (view, page) => {
      const why = line(page).filter({ hasText: "Work you started here is still running" });
      await view.put({ running: 1 });
      await tell(view, NEWER.found);
      await why.waitFor();
      assert.deepEqual(await buttons(page), ["Update and restart (off)", "Release notes", "Hide"]);
      assert.equal(
        await button(page, "Update and restart").getAttribute("aria-description"),
        "Work you started here is still running",
      );
      await view.put({ running: 0 });
      await why.waitFor({ state: "detached" });
      assert.deepEqual(await buttons(page), ["Update and restart", "Release notes", "Hide"]);
      await tell(view, NEWER.failed);
      await view.put({ running: 2 });
      await why.waitFor();
      assert.deepEqual(await buttons(page), ["Try again (off)", "Download", "Hide"]);
      assert.deepEqual(await asked(view), []);
    }));

  test("a refusal in the moment work began stands in the line until that work is over", () =>
    inWindow({}, async (view, page) => {
      const code = {
        code: "update.refused.works",
        args: {},
        text: "Work started in LEMON still runs.",
      };
      await onUpdate(view, "apply", { error: { message: code.text, code } });
      await tell(view, NEWER.found);
      await button(page, "Update and restart").click();
      const refused = line(page).locator(".ui-notice-why");
      await refused.waitFor();
      assert.match(await refused.innerText(), /still run/);
      assert.equal(await button(page, "Update and restart").isEnabled(), true);
      await view.put({ running: 1 });
      await refused.filter({ hasText: "Work you started here is still running" }).waitFor();
      await view.put({ running: 0 });
      await refused.waitFor({ state: "detached" });
    }));

  test("a second press before the answer counts for nothing", () =>
    inWindow({}, async (view, page) => {
      await onUpdate(view, "apply", { never: true });
      await tell(view, NEWER.found);
      const apply = button(page, "Update and restart");
      await apply.click();
      await page.locator(`${LINE} [aria-busy=true]`).waitFor();
      await apply.click({ force: true });
      await apply.press("Enter");
      assert.deepEqual(await asked(view), ["apply"]);
    }));

  test("a failure leaves both ways on", () =>
    inWindow({}, async (view, page) => {
      await onUpdate(view, "apply", { update: NEWER.getting });
      await tell(view, NEWER.failed);
      await button(page, "Download").click();
      await button(page, "Try again").click();
      await line(page).filter({ hasText: "Downloading" }).waitFor();
      assert.deepEqual(await asked(view), ["page", "apply"]);
    }));

  test("the cross closes it for this version, in both modes, and not for a newer one", () =>
    inWindow({}, async (view, page) => {
      await tell(view, NEWER.found);
      await button(page, "Hide").click();
      await line(page).waitFor({ state: "detached" });
      await tell(view, NEWER.found);
      await page.getByRole("radio", { name: "Pro" }).check({ force: true });
      await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
      await page.waitForTimeout(100);
      assert.equal(await line(page).count(), 0);
      await tell(view, { ...NEWER.found, version: "0.2.1" });
      await line(page).filter({ hasText: "LEMON 0.2.1 is here" }).waitFor();
    }));

  test("every other line comes before it", () =>
    inWindow({ address: "lite:ended" }, async (view, page) => {
      await line(page).filter({ hasText: "conversation has ended" }).waitFor();
      await tell(view, NEWER.found);
      await page.waitForTimeout(100);
      assert.equal(await line(page).count(), 1);
      await line(page).filter({ hasText: "conversation has ended" }).waitFor();
      await button(page, "Hide").click();
      await line(page).filter({ hasText: "LEMON 0.2.0 is here" }).waitFor();
      await view.send({ type: "host", host: { state: "away" } });
      await line(page).filter({ hasText: "Reconnecting…" }).waitFor();
      assert.equal(await line(page).count(), 1);
    }));

  test("the keyboard alone updates, reads what is new and closes the line", () =>
    inWindow({}, async (view, page) => {
      await onUpdate(view, "apply", { update: NEWER.getting });
      await tell(view, NEWER.found);
      await line(page).waitFor();
      await tabTo(page, "Release notes");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Space");
      await line(page).filter({ hasText: "Downloading" }).waitFor();
      assert.deepEqual(await asked(view), ["page", "apply"]);
      const isHere = () =>
        page.evaluate((selector) => !!document.activeElement.closest(selector), LINE);
      await page.waitForTimeout(100);
      assert.ok(await isHere(), "the focus stays in the line whose buttons went");
      await tell(view, NEWER.failed);
      await tabTo(page, "Hide");
      await page.keyboard.press("Enter");
      await line(page).waitFor({ state: "detached" });
    }));

  test("the text that is written keeps the focus when a button of the line is pressed", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (view, page) => {
      const field = page.getByRole("textbox").first();
      await field.fill("half");
      await tell(view, NEWER.found);
      await button(page, "Release notes").click();
      await page.keyboard.type(" written");
      assert.equal(await field.inputValue(), "half written");
    }));

  test("a screen reader hears each step once, and not how much is here", () =>
    inWindow({}, async (view, page) => {
      await listen(page);
      const getting = (got) => tell(view, { ...NEWER.getting, got });
      for (let got = 0; got <= 80; got += 4) await getting(got * 1_000_000);
      await line(page).filter({ hasText: "80 MB of 84 MB" }).waitFor();
      await tell(view, NEWER.checking);
      await tell(view, NEWER.installing);
      await page.waitForFunction(() => window.said.length >= 3);
      await page.waitForTimeout(1300);
      assert.deepEqual(await page.evaluate(() => window.said), [
        "Downloading LEMON 0.2.0",
        "Checking LEMON 0.2.0",
        "Installing LEMON 0.2.0",
      ]);
      assert.equal(await line(page).locator("[aria-live], [role=status], [role=alert]").count(), 0);
    }));
});
