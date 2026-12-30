// The window around every screen: its bar, its menus, the change of the mode, the keys and what it
// says when the host is away (docs/desktop.md sections 5.8, 10, 14.1, 14.3, 15).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { builtPages } from "./build.ts";
import { openHarness } from "./harness.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the window, runs the test, and expects no error and no request to the outside. */
const inWindow = async (options, run) => {
  const view = await harness.open(options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const look = (page) => page.evaluate(() => ({ ...document.documentElement.dataset }));
const notice = (page) => page.locator(".ui-notice");
const rows = (page) => page.getByRole("menu").last().locator("[role^=menuitem]");
const project = (page) => page.getByRole("button", { name: /^Project: / });
const nameOf = (page) =>
  page.evaluate(() => document.activeElement?.ariaLabel ?? document.activeElement?.textContent);
const EXPENSES = "w-expense-cli";
const SHOP = "w-shop-web";

describe("the focus of a dialog", { concurrency: 4 }, () => {
  const wearsRing = (one) =>
    one.evaluate((element) => {
      const { outlineStyle, outlineWidth } = getComputedStyle(element);
      const isAt = element === document.activeElement;
      return isAt && outlineStyle === "solid" && parseFloat(outlineWidth) > 0;
    });
  const task = (page) => page.getByRole("dialog", { name: "New task" });
  const settings = (page) => page.getByRole("button", { name: "Settings" });
  const current = (page) => page.getByRole("dialog").locator("[aria-current]");

  test("is seen on a button it begins at, when the keys opened it", () =>
    inWindow({ address: "pro:ask" }, async (_view, page) => {
      await settings(page).focus();
      await page.keyboard.press("Enter");
      await current(page).waitFor();
      assert.equal(await wearsRing(current(page)), true);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await settings(page).click();
      await current(page).waitFor();
      assert.equal(await wearsRing(current(page)), false);
    }));

  test("goes back to the button of the menu that opened it, without a ring for the mouse", () =>
    inWindow({ address: "pro:ask" }, async (_view, page) => {
      const isBack = () => project(page).evaluate((one) => one === document.activeElement);
      await project(page).click();
      await rows(page).filter({ hasText: "New task" }).click();
      await task(page).getByRole("button", { name: "Cancel" }).click();
      await task(page).waitFor({ state: "detached" });
      await page.mouse.move(700, 600);
      await page.waitForTimeout(700);
      assert.equal(await isBack(), true);
      assert.equal(await wearsRing(project(page)), false);
      assert.equal(await page.locator(".ui-tooltip").count(), 0);

      await page.keyboard.press("Enter");
      await rows(page).filter({ hasText: "New task" }).press("Enter");
      await task(page).waitFor();
      await page.keyboard.press("Escape");
      await task(page).waitFor({ state: "detached" });
      await page.waitForTimeout(200);
      assert.equal(await isBack(), true);
      assert.equal(await wearsRing(project(page)), true);
    }));
});

describe("the focus a menu gives back", { concurrency: 4 }, () => {
  const wearsRing = (page) => project(page).evaluate((one) => one.matches(":focus-visible"));
  const words = (page) => page.locator(".ui-tooltip");
  const goneMenu = (page) => page.getByRole("menu").waitFor({ state: "detached" });

  test("has neither a ring nor words after a choice with the mouse", () =>
    inWindow({ address: "lite:ask" }, async (_view, page) => {
      await project(page).click();
      await rows(page).filter({ hasText: "shop-web" }).first().click();
      await goneMenu(page);
      await page.getByRole("button", { name: "Project: shop-web" }).waitFor();
      await page.mouse.move(700, 600);
      await page.waitForTimeout(700);
      assert.match(await nameOf(page), /^Project: shop-web/);
      assert.equal(await words(page).count(), 0);
      assert.equal(await wearsRing(page), false);
    }));

  test("has both after a choice with the keys", () =>
    inWindow({ address: "lite:ask" }, async (_view, page) => {
      await project(page).focus();
      await page.keyboard.press("Enter");
      await rows(page).first().waitFor();
      await page.keyboard.press("Escape");
      await goneMenu(page);
      await words(page).waitFor();
      assert.equal(await wearsRing(page), true);
    }));
});

describe("the start", { concurrency: 4 }, () => {
  test("the first picture has its language, its theme and its fonts, all from the package", () =>
    inWindow({ address: "pro:ask", language: "ko" }, async (_view, page) => {
      assert.deepEqual(await look(page), { mode: "pro", theme: "dark" });
      assert.equal(await page.evaluate(() => document.documentElement.lang), "ko");
      await page.addInitScript(() => {
        new MutationObserver((_changes, watch) => {
          if (!document.querySelector("#root > *")) return;
          watch.disconnect();
          window.atFirst = [...document.fonts].map(({ family, weight, status }) =>
            [family, weight, status].join(" "),
          );
        }).observe(document, { childList: true, subtree: true });
      });
      await page.reload();
      await page.locator("#root > *").waitFor();
      const fonts = await page.evaluate(() => window.atFirst);
      // Four weights of Pretendard and JetBrains Mono for the screens of today; Pretendard Variable,
      // Geist and Geist Mono for the canvas and the timeline (ui/base/fonts.css).
      assert.equal(fonts.length, 8);
      for (const font of fonts) assert.match(font, / loaded$/);
    }));

  test("the state is asked for once, then only what is new", () =>
    inWindow({ address: "lite:ask" }, async (view) => {
      assert.equal((await view.calls("app.state")).length, 1);
      await view.put({});
      await view.page.waitForFunction(
        () => window.harness.log.filter(({ method }) => method === "app.state").length === 2,
      );
      const [first, second] = await view.calls("app.state");
      assert.equal(first.after ?? null, null);
      assert.equal(second.after, 1);
    }));

  test("opening the window decides nothing", () =>
    inWindow({ address: "pro:ask" }, async (view) => {
      // What only reads. Nothing here starts, answers or changes anything.
      const reads = [
        "app.state",
        "app.events",
        "app.changes",
        "coderun.list",
        "flow.graph",
        "flow.uses",
        "journal.decisions",
        "plan.list",
        "usage.show",
      ];
      for (const one of await view.log())
        assert.ok(reads.includes(one.method) || one.action?.do === "about", JSON.stringify(one));
    }));

  test("the licences of the fonts are in the package", async () => {
    const folder = join(await builtPages(), "assets");
    const licences = readdirSync(folder).filter((name) => name.endsWith(".txt"));
    assert.ok(licences.length >= 2, String(licences));
    for (const name of licences)
      assert.match(readFileSync(join(folder, name), "utf8"), /SIL OPEN FONT LICENSE/i);
  });
});

describe("the bar", { concurrency: 4 }, () => {
  test("the projects stand with the newest call first and with what waits in them", () =>
    inWindow(
      {
        address: "lite:ask",
        change: ({ state }) => {
          const [first, second, third] = state.projects;
          Object.assign(first, { waiting: 0, called: 10 });
          Object.assign(second, { waiting: 3, called: 30, above: "work" });
          Object.assign(third, { called: 20 });
        },
      },
      async (_view, page) => {
        await project(page).click();
        const texts = await rows(page).allInnerTexts();
        assert.match(texts[0], /^shop-web\s/);
        assert.match(texts[1], /^notes-api$/);
        assert.match(texts[2], /^expense-cli$/);
        assert.equal(texts.length, 4, String(texts));
        await page
          .getByRole("menuitemcheckbox", { name: /^shop-web 3 waiting for you work$/ })
          .waitFor();
        const chosen = page.getByRole("menuitemcheckbox", { checked: true });
        assert.equal(await chosen.innerText(), "expense-cli");
      },
    ));

  test("another project is shown and kept, and the host is asked for its plan", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      await project(page).click();
      await rows(page).filter({ hasText: "shop-web" }).click();
      await page.getByRole("button", { name: "Project: shop-web" }).waitFor();
      assert.deepEqual((await view.acts("settings"))[0].change, { project: SHOP });
      assert.equal((await view.calls("app.state")).at(-1).project, SHOP);
    }));

  test("a project leaves the list with one decision, and a refusal is said in the host's words", () =>
    inWindow(
      { address: "lite:ask", answers: { "call.forget": { result: null } } },
      async (view, page) => {
        const forget = async (name) => {
          await project(page).click();
          await rows(page).filter({ hasText: "Remove from this list" }).hover();
          await page.getByRole("menu").nth(1).waitFor();
          await rows(page).filter({ hasText: name }).click();
        };
        await forget("notes-api");
        const [sent, ...more] = await view.calls("call.forget");
        assert.equal(more.length, 0);
        assert.equal(sent.project, "w-notes-api");
        assert.match(sent.change, /\S{8,}/);
        await view.answer("call.forget", { error: { message: "A conversation is still open." } });
        await page.waitForTimeout(750);
        await forget("shop-web");
        await notice(page).filter({ hasText: "A conversation is still open." }).waitFor();
        await page.getByRole("button", { name: "Hide" }).click();
        assert.equal(await notice(page).filter({ hasText: "conversation" }).count(), 0);
        const [first, second] = await view.calls("call.forget");
        assert.notEqual(first.change, second.change);
      },
    ));

  test("the name of the branch is copied, and the folder of the project is the checked one", () =>
    inWindow({ address: "pro:ask" }, async (view, page) => {
      await page.getByRole("button", { name: "Branch: main" }).click();
      const chosen = page.getByRole("menuitemcheckbox", { checked: true });
      assert.match(await chosen.innerText(), /^main\s+expense-cli$/);
      await rows(page).filter({ hasText: "Copy branch name" }).click();
      assert.deepEqual(await view.acts("copy"), [{ do: "copy", text: "main" }]);
    }));

  test("a long name ends in its place, and the pointer shows what it is of", () => {
    const name = "expense-cli-for-the-whole-family-with-receipts-and-a-report-for-every-month-2026";
    const branch = "feature/recurring-expenses-that-come-back-every-second-month-with-reminders";
    const change = ({ state }) => {
      Object.assign(state.projects[0], { name, branch, root: `/home/person/work/${name}` });
    };
    return inWindow({ address: "pro:ask", change }, async (_view, page) => {
      const pulls = [page.locator(".ui-pull").first(), page.locator(".ui-pull-branch")];
      const widths = await Promise.all(
        pulls.map((pull) => pull.locator("> .ui-cut").evaluate((one) => one.offsetWidth)),
      );
      // Where the drafts end them (section 11.2).
      assert.deepEqual(widths, [232, 168]);
      const tip = page.locator(".ui-tooltip");
      for (const [i, whole] of [`/home/person/work/${name}`, branch].entries()) {
        await page.mouse.move(700, 600);
        await tip.waitFor({ state: "detached" });
        await pulls[i].hover();
        await tip.waitFor();
        assert.ok((await tip.innerText()).includes(whole), await tip.innerText());
      }
    });
  });

  test("the buttons of the window", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      await page.getByRole("button", { name: "Minimize" }).click();
      await page.getByRole("button", { name: "Maximize" }).click();
      await view.send({ type: "window", maximized: true, focused: true });
      await page.getByRole("button", { name: "Restore" }).click();
      await page.getByRole("button", { name: "Close" }).click();
      const did = (await view.log()).flatMap(({ action }) => action?.do ?? []);
      assert.deepEqual(did, ["minimize", "maximize", "maximize", "close"]);
    }));

  test("the first setup has a name, two buttons and nothing to choose", () =>
    inWindow({ address: "setup:mode:lite" }, async (_view, page) => {
      const names = await page
        .locator(".ui-title button")
        .evaluateAll((all) => all.map((one) => one.ariaLabel));
      assert.deepEqual(names, ["Minimize", "Close"]);
      assert.match(await page.locator(".ui-title").innerText(), /LEMON/);
    }));

  test("without a project the bar has the name of the product", () =>
    inWindow({ address: "lite:start" }, async (_view, page) => {
      assert.equal(await project(page).count(), 0);
      assert.match(await page.locator(".ui-title").innerText(), /LEMON/);
    }));
});

describe("the mode", { concurrency: 4 }, () => {
  test("a change keeps the project, the text and the place, and turns both looks at once", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (view, page) => {
      await page.evaluate(() => {
        window.looks = [];
        new MutationObserver(() => {
          const { mode, theme } = document.documentElement.dataset;
          window.looks.push(`${mode} ${theme} ${document.querySelector("output")?.textContent}`);
        }).observe(document.documentElement, { attributes: true });
      });
      await page.getByRole("textbox", { name: "Answer" }).fill("only for this month");
      await page.getByRole("radio", { name: "Pro" }).check({ force: true });
      await page.locator("output").filter({ hasText: /^pro/ }).waitFor();
      assert.equal(
        await page.getByRole("textbox", { name: "Answer" }).inputValue(),
        "only for this month",
      );
      assert.equal(await project(page).innerText(), "expense-cli");
      const looks = await page.evaluate(() => window.looks);
      // The mode and the theme are two writes of one moment: nobody sees one without the other.
      assert.equal(looks.length, 1, String(looks));
      assert.match(looks[0], /^pro dark/);
      assert.deepEqual((await view.acts("settings"))[0].change, { mode: "pro" });
      assert.equal((await view.calls("app.state")).length, 1, "nothing is loaded again");
    }));

  test("the switch stands at the same place in both, at every width", async () => {
    for (const width of [1440, 1000, 700, 480])
      await inWindow({ address: "lite:ask", size: { width, height: 640 } }, async (_view, page) => {
        const place = () => page.locator(".ui-title .ui-segmented").boundingBox();
        const lite = await place();
        await page.getByRole("radio", { name: "Pro" }).check({ force: true });
        await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
        assert.deepEqual(await place(), lite, `${width}`);
      });
  });

  test("the settings stand over the screen, and Escape gives the focus back", () =>
    inWindow({ address: "pro:ask", part: "window" }, async (_view, page) => {
      const gear = page.getByRole("button", { name: "Settings" });
      await gear.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("checkbox", { name: "A setting" }).waitFor();
      assert.equal(await page.getByRole("textbox", { name: "Answer" }).count(), 0);
      const behind = page.getByRole("textbox", { name: "Answer", includeHidden: true });
      assert.ok(await behind.evaluate((field) => field.closest("[inert]") !== null));
      await page.keyboard.press("Escape");
      await page.getByRole("checkbox", { name: "A setting" }).waitFor({ state: "detached" });
      assert.ok(await behind.evaluate((field) => field.closest("[inert]") === null));
      assert.equal(await nameOf(page), "Settings");
    }));

  test("Ctrl , opens the settings and closes them, and a text that is written keeps the focus", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (_view, page) => {
      const dialog = page.getByRole("dialog", { name: "Settings" });
      const field = page.getByRole("textbox", { name: "Answer" });
      await field.fill("only for");
      await page.keyboard.press("Control+,");
      await dialog.waitFor();
      assert.ok(await dialog.evaluate((box) => box.contains(document.activeElement)));
      await page.keyboard.press("Control+,");
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.matches("textarea"));
      await page.keyboard.type(" this month");
      assert.equal(await field.inputValue(), "only for this month");
    }));
});

describe("the keys", { concurrency: 4 }, () => {
  test("Ctrl + and − go through the sizes to 200% and 80%, Ctrl 0 goes back", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      const press = async (keys, times) => {
        for (let i = 0; i < times; i++) await page.keyboard.press(keys);
        return (await view.acts("settings")).at(-1).change;
      };
      assert.deepEqual(await press("Control+=", 1), { zoom: 1.1 });
      assert.deepEqual(await press("Control+=", 9), { zoom: 2 });
      assert.deepEqual(await press("Control+-", 12), { zoom: 0.8 });
      assert.deepEqual(await press("Control+0", 1), { zoom: 1 });
      await page
        .locator("[aria-live]")
        .filter({ hasText: "Size 100%" })
        .waitFor({ state: "attached" });
      assert.equal(await page.evaluate(() => document.documentElement.style.zoom), "");
    }));

  test("F6 goes from region to region and back", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (_view, page) => {
      const region = () =>
        page.evaluate(() => document.activeElement.closest("[data-region]")?.ariaLabel);
      const seen = [];
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("F6");
        seen.push(await region());
      }
      assert.deepEqual(seen, ["Title bar", "Answer", "Decision", "Title bar"]);
      await page.keyboard.press("Shift+F6");
      assert.equal(await region(), "Decision");
    }));

  test("a command runs by its keys and from the bar, and a panel has its keys", () =>
    inWindow({ address: "pro:ask", part: "window" }, async (view, page) => {
      const ran = (name) => page.locator("output").filter({ hasText: name }).waitFor();
      await page.keyboard.press("Control+k");
      await ran("find");
      await page.keyboard.press("Alt+a");
      await ran("allow");
      await project(page).click();
      await rows(page).filter({ hasText: "New task…" }).click();
      await ran("newTask");
      const files = page.getByRole("button", { name: "Files", exact: true });
      assert.equal(await files.getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Control+b");
      assert.equal(await files.getAttribute("aria-pressed"), "false");
      await page.waitForFunction(() =>
        window.harness.log.some(({ action }) => action?.change?.panels),
      );
      assert.deepEqual((await view.acts("settings"))[0].change, { panels: { files: false } });
    }));
});

describe("when the host is not there", { concurrency: 6 }, () => {
  const away = { type: "host", host: { state: "away" } };
  const ready = { type: "host", host: { state: "ready", version: "1.0.0" } };

  test("the last state stays, nothing can be decided, and five seconds later it can be started", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (view, page) => {
      const before = await page.locator("output").innerText();
      await view.send(away);
      await notice(page).filter({ hasText: "Reconnecting…" }).waitFor();
      assert.equal(await page.locator("output").innerText(), before);
      assert.ok(await page.getByRole("button", { name: "Decide" }).isDisabled());
      await page.keyboard.press("Alt+a");
      assert.equal(await page.locator("output").innerText(), before);
      await project(page).click();
      const remove = rows(page).filter({ hasText: "Remove from this list" });
      assert.equal(await remove.getAttribute("aria-disabled"), "true");
      await page.keyboard.press("Escape");
      await notice(page).filter({ hasText: "LEMON’s background program stopped" }).waitFor();
      await page.getByRole("button", { name: "Start again" }).click();
      assert.equal((await view.acts("start")).length, 1);
      const asked = (await view.calls("app.state")).length;
      await view.send(ready);
      await notice(page).waitFor({ state: "detached" });
      await page.waitForFunction(
        (many) => window.harness.log.filter(({ method }) => method === "app.state").length > many,
        asked,
      );
      assert.ok(await page.getByRole("button", { name: "Decide" }).isEnabled());
    }));

  for (const [reason, sentence] of [
    ["missing", /background program is missing\. Install LEMON again\./],
    ["install", /could not put its background program into its data folder/],
    ["silent", /does not answer/],
  ])
    test(`why it did not start: ${reason}`, () =>
      inWindow({ address: "lite:start", host: { state: "failed", reason } }, async (view, page) => {
        assert.match(await page.getByRole("main").innerText(), sentence);
        assert.equal(await page.locator(".window").getAttribute("data-host"), "failed");
        await page.getByRole("button", { name: "Start again" }).click();
        assert.equal((await view.acts("start")).length, 1);
      }));

  for (const width of [1440, 480])
    test(`the host's own words say why it does not start, at ${width}`, () => {
      const why = {
        code: "start.failed.readOnly",
        args: { folder: "/home/person/.local/share/lemonade" },
        text: "LEMON cannot write in its data folder: /home/person/.local/share/lemonade",
      };
      return inWindow(
        {
          address: "lite:start",
          language: "ko",
          size: { width, height: 640 },
          host: { state: "failed", reason: "silent", why },
        },
        async (_view, page) => {
          const said = page.getByRole("main").getByText("데이터 폴더에 쓸 수 없습니다");
          await said.waitFor();
          assert.match(await said.innerText(), /\/home\/person\/\.local\/share\/lemonade/);
          const all = await page.getByRole("main").innerText();
          assert.match(all, /시작되지 않았습니다/);
          // Its own sentence is the answer: nothing says beside it that there was none.
          assert.doesNotMatch(all, /응답하지 않습니다|불러오는 중/);
        },
      );
    });

  // Another version has a card in the place of the content, which says it alone (section 14.3).
  for (const [reason, sentence, starts] of [
    ["newerHost", /Install the newer LEMON[\s\S]+cannot read them/, 0],
    ["olderHost", /An older LEMON is still at work[\s\S]+goes on when that work is over/, 1],
  ])
    test(`why it did not start: ${reason}`, () =>
      inWindow(
        { address: "lite:start", host: { state: "failed", reason, version: "9.8.7" } },
        async (view, page) => {
          const card = page.getByRole("main").getByRole("region");
          assert.match(await card.innerText(), sentence);
          assert.match(await card.innerText(), /9\.8\.7/);
          assert.equal(await notice(page).count(), 0);
          assert.equal(await page.locator(".window").getAttribute("data-host"), "failed");
          const again = page.getByRole("button", { name: "Start again" });
          assert.equal(await again.count(), starts);
          if (starts > 0) await again.click();
          assert.equal((await view.acts("start")).length, starts);
        },
      ));

  test("while it starts a line says so, and a state that does not come can be asked for again", () =>
    inWindow({ address: "lite:ask", host: { state: "starting" } }, async (view, page) => {
      await notice(page).filter({ hasText: "Starting LEMON…" }).waitFor();
      await view.answer("app.state", { error: { message: "The list cannot be read." } });
      await view.send(ready);
      await notice(page).filter({ hasText: "The list cannot be read." }).waitFor();
      await view.answer("app.state", {
        result: await page.evaluate(() => ({ ...window.harness.sample.state, plan: null })),
      });
      await page.getByRole("button", { name: "Try again" }).click();
      await project(page).waitFor();
      assert.equal(await notice(page).filter({ hasText: "cannot be read" }).count(), 0);
    }));
});
