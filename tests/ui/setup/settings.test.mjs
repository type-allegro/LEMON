// The settings (docs/desktop.md section 14.4): six pages in a dialog over the window. Every change
// counts at once.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openSettings, SETTINGS } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the settings at a page, runs the test, and expects no error and no request to the outside. */
const atPage = async (name, options, run) => {
  const answers = { ...SETTINGS.answers, ...options.answers };
  const change = (sample) => {
    SETTINGS.change(sample);
    options.change?.(sample);
  };
  const view = await harness.open({
    address: "lite:ask",
    ...SETTINGS,
    ...options,
    answers,
    change,
  });
  try {
    if (name) await openSettings(view, name);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const dialog = (page) => page.getByRole("dialog", { name: "Settings" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const choose = (page, group, name) =>
  page
    .getByRole("radiogroup", { name: group })
    .getByRole("radio", { name, exact: true })
    .check({ force: true });
const focused = (page) =>
  page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
const changes = async (view) => (await view.acts("settings")).map(({ change }) => change);

describe("the dialog", { concurrency: 4 }, () => {
  test("the focus begins at the page, the arrow keys go through the pages, and it is kept", () =>
    atPage(null, {}, async (_view, page) => {
      await button(page, "Settings").press("Enter");
      await dialog(page).getByRole("button", { name: "General" }).waitFor();
      assert.equal(await focused(page), "General");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "Computers");
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "Rules");
      await page.keyboard.press("Enter");
      await dialog(page).getByRole("region", { name: "Rules" }).waitFor();
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press("Tab");
        assert.ok(await dialog(page).evaluate((box) => box.contains(document.activeElement)));
      }
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement.ariaLabel === "Settings");
      await page.keyboard.press("Control+,");
      await dialog(page).getByRole("region", { name: "Rules" }).waitFor();
      assert.equal(await focused(page), "Rules");
    }));

  for (const mode of ["lite", "pro"])
    for (const width of [1440, 480])
      test(`${mode} ${width}: every page can be read and reached`, async () => {
        for (const [language, theme] of [
          ["en", "dark"],
          ["ko", "light"],
        ])
          await atPage(
            null,
            { address: `${mode}:ask`, size: { width, height: 700 }, language, theme },
            async (view, page) => {
              for (const name of ["general", "agents", "computers", "rules", "data", "about"]) {
                await openSettings(view, name);
                const within = "[role=dialog]";
                assert.deepEqual(await measure(page, { within }), [], name);
                assert.deepEqual(await measureControls(page, { within }), [], name);
                await page.keyboard.press("Escape");
                await page.getByRole("dialog").waitFor({ state: "detached" });
              }
            },
          );
      });
});

describe("general", { concurrency: 4 }, () => {
  test("every change counts at once", () =>
    atPage("general", {}, async (view, page) => {
      await choose(page, "Mode", "Pro");
      await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
      await choose(page, "Brightness", "Light");
      await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
      await choose(page, "Brightness", "By mode");
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      await page.getByRole("checkbox", { name: "A plan is finished" }).click();
      await button(page, "Open files in: VS Code").click();
      await page.getByRole("menuitemcheckbox", { name: "System default" }).click();
      await button(page, "Open files in: System default").waitFor();
      await choose(page, "Language", "한국어");
      assert.deepEqual(await changes(view), [
        { mode: "pro" },
        { brightness: "light" },
        { brightness: "mode" },
        { notify: { requests: true, finished: false } },
        { editor: null },
        { language: "ko" },
      ]);
    }));

  test("the last part has the check command of every project, and a change goes to that one", () =>
    atPage(
      "general",
      { answers: { "app.checks": { result: { set: "npm run check", found: null } } } },
      async (view, page) => {
        const part = page.getByRole("region", { name: "Check command" });
        assert.equal(await part.locator("input").count(), 3);
        const field = part.getByRole("textbox", { name: "Check command of shop-web" });
        await field.fill("npm run check");
        await field.press("Enter");
        await part.getByText("Saved").waitFor();
        const [{ project, command }, ...more] = await view.calls("app.checks");
        assert.deepEqual([project, command, more], ["w-shop-web", "npm run check", []]);
      },
    ));

  test("only the editors that are there can be chosen", () =>
    atPage(
      "general",
      { change: ({ settings }) => (settings.editor = "zed") },
      async (view, page) => {
        await button(page, "Open files in: System default").click();
        const rows = page.getByRole("menu").locator("[role^=menuitem]");
        assert.deepEqual(await rows.allInnerTexts(), ["VS Code", "System default"]);
        await rows.first().click();
        assert.deepEqual(await changes(view), [{ editor: "code" }]);
      },
    ));

  test("Escape closes an open menu alone, and the focus goes back to its button", async () => {
    for (const [name, label] of [
      ["general", "Open files in: VS Code"],
      ["rules", "Project: expense-cli"],
    ])
      await atPage(name, {}, async (_view, page) => {
        const pull = dialog(page).getByRole("button", { name: label });
        const menu = page.getByRole("menu");
        for (const open of [() => pull.click(), () => pull.press("Enter")])
          // At once, and after the menu has settled.
          for (const wait of [0, 300]) {
            await open();
            await menu.waitFor();
            await page.waitForTimeout(wait);
            await page.keyboard.press("Escape");
            await menu.waitFor({ state: "detached" });
            await page.waitForTimeout(100);
            assert.equal(await dialog(page).count(), 1, label);
            assert.equal(await pull.evaluate((one) => one === document.activeElement), true);
          }
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "detached" });
      });
  });

  test("how long Codex waits is the host's, and a refusal puts it back with the reason", () =>
    atPage("general", {}, async (view, page) => {
      const wait = page.getByRole("radiogroup", { name: "Codex waits here for" });
      const chosen = () =>
        wait.locator(":checked").evaluate((one) => one.closest("label").textContent);
      assert.equal(await chosen(), "1 min");
      await view.answer("app.settings", { result: { codexWaitMs: 300_000 } });
      await wait.getByRole("radio", { name: "5 min" }).check({ force: true });
      assert.equal(await chosen(), "5 min");
      const [sent] = (await view.calls("app.settings")).filter((one) => "codexWaitMs" in one);
      assert.equal(sent.codexWaitMs, 300_000);
      assert.match(sent.change, /\S{8,}/);
      await view.answer("app.settings", { error: { message: "The host is busy." } });
      await wait.getByRole("radio", { name: "30 s" }).click({ force: true });
      await page.getByRole("alert").filter({ hasText: "The host is busy." }).waitFor();
      assert.equal(await chosen(), "5 min");
    }));
});

describe("how long Codex waits", { concurrency: 4 }, () => {
  const DAY = 86_400_000;
  const UNTIL = "Until I answer";
  const ASKS = "Codex then asks once in its terminal whether to trust the changed hook.";
  const RENEWED = { do: "connect", agents: ["codex"] };
  const wait = (page) => page.getByRole("radiogroup", { name: "Codex waits here for" });
  const radio = (page, name) => wait(page).getByRole("radio", { name, exact: true });
  const chosen = (page) =>
    wait(page)
      .locator(":checked")
      .evaluate((one) => one.closest("label").textContent);
  const question = (page) => page.getByRole("group", { name: ASKS, exact: true });
  const row = (page) => page.locator(".setting").filter({ has: wait(page) });
  const has = (codexWaitMs) => ({ "app.settings": { result: { codexWaitMs } } });
  /** The values that were sent, without the questions for the one the host has. */
  const sent = async (view) =>
    (await view.calls("app.settings")).flatMap(({ codexWaitMs }) => codexWaitMs ?? []);
  const codex =
    (connected) =>
    ({ agents }) => {
      agents.find(({ agent }) => agent === "codex").connected = connected;
    };
  const connected = async (page, failed = []) => ({
    result: { agents: await page.evaluate(() => window.harness.sample.agents), failed },
  });
  /** Chooses `Until I answer` and says yes. */
  const use = async (view, page) => {
    await radio(page, UNTIL)
      .check({ force: true, noWaitAfter: true })
      .catch(() => {});
    await question(page).waitFor();
    await view.answer("app.settings", { result: { codexWaitMs: DAY } });
    await button(page, "Use it").click();
  };

  test("the row has the five times and Until I answer, and a time asks nothing", () =>
    atPage("general", {}, async (view, page) => {
      const texts = await wait(page).locator("label").allInnerTexts();
      assert.deepEqual(texts, ["30 s", "1 min", "2 min", "5 min", "9 min", UNTIL]);
      const TIMES = { "2 min": 120_000, "5 min": 300_000, "9 min": 540_000, "30 s": 30_000 };
      for (const [name, codexWaitMs] of Object.entries(TIMES)) {
        await view.answer("app.settings", { result: { codexWaitMs } });
        await radio(page, name).check({ force: true });
        assert.equal(await chosen(page), name);
        assert.equal(await question(page).count(), 0);
        assert.match(await row(page).innerText(), /After that Codex asks itself\./);
      }
      assert.deepEqual(await sent(view), Object.values(TIMES));
      assert.deepEqual(await view.acts("connect"), []);
    }));

  test("Until I answer says first what Codex asks, and Cancel leaves everything as it was", () =>
    atPage("general", {}, async (view, page) => {
      await radio(page, UNTIL).click({ force: true });
      await question(page).waitFor();
      assert.ok(await question(page).evaluate((one) => one === document.activeElement));
      assert.equal(await chosen(page), "1 min");
      await button(page, "Cancel").click();
      assert.equal(await question(page).count(), 0);
      assert.equal(await chosen(page), "1 min");
      assert.ok(await radio(page, "1 min").evaluate((one) => one === document.activeElement));
      assert.deepEqual(await sent(view), []);
      assert.deepEqual(await view.acts("connect"), []);
    }));

  test("Use it sets it and then has Codex connected again, in this order", () =>
    atPage("general", {}, async (view, page) => {
      await view.answer("connect", await connected(page));
      await use(view, page);
      assert.equal(await question(page).count(), 0);
      assert.equal(await chosen(page), UNTIL);
      assert.ok(await radio(page, UNTIL).evaluate((one) => one === document.activeElement));
      await page.waitForFunction(() =>
        window.harness.log.some(({ action }) => action?.do === "connect"),
      );
      assert.deepEqual(await sent(view), [DAY]);
      assert.deepEqual(await view.acts("connect"), [RENEWED]);
      const order = (await view.log()).flatMap((one) =>
        one.kind === "act" && one.action.do === "connect"
          ? "connect"
          : one.kind === "call" && one.method === "app.settings" && one.params.codexWaitMs
            ? "value"
            : [],
      );
      assert.deepEqual(order, ["value", "connect"]);
      assert.match(await row(page).innerText(), /The request stays here until you answer it\./);
      assert.equal(await page.getByRole("alert").filter({ hasText: /\S/ }).count(), 0);
    }));

  test("with the keys: the question gets the focus, then Use it and Cancel", () =>
    atPage("general", { answers: has(540_000) }, async (view, page) => {
      await radio(page, "9 min").focus();
      await page.keyboard.press("ArrowRight");
      await question(page).waitFor();
      assert.deepEqual(await sent(view), []);
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Use it");
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Cancel");
      await page.keyboard.press("Enter");
      assert.ok(await radio(page, "9 min").evaluate((one) => one === document.activeElement));
    }));

  test("a time that is chosen while it asks is the answer", () =>
    atPage("general", {}, async (view, page) => {
      await radio(page, UNTIL).click({ force: true });
      await question(page).waitFor();
      await view.answer("app.settings", { result: { codexWaitMs: 120_000 } });
      await radio(page, "2 min").check({ force: true });
      assert.equal(await question(page).count(), 0);
      assert.deepEqual(await sent(view), [120_000]);
      assert.deepEqual(await view.acts("connect"), []);
    }));

  test("leaving it asks nothing and has Codex connected again", () =>
    atPage("general", { answers: has(DAY) }, async (view, page) => {
      await page.waitForFunction(() => document.querySelector("[role=radiogroup] :checked"));
      assert.equal(await chosen(page), UNTIL);
      await view.answer("connect", await connected(page));
      await view.answer("app.settings", { result: { codexWaitMs: 300_000 } });
      await radio(page, "5 min").check({ force: true });
      await page.waitForFunction(() =>
        window.harness.log.some(({ action }) => action?.do === "connect"),
      );
      assert.equal(await question(page).count(), 0);
      assert.deepEqual(await sent(view), [300_000]);
      assert.deepEqual(await view.acts("connect"), [RENEWED]);
      assert.equal(await chosen(page), "5 min");
    }));

  test("a host that does not take it says why, the row has the earlier value, and nothing is connected", () =>
    atPage("general", {}, async (view, page) => {
      await radio(page, UNTIL).click({ force: true });
      await view.answer("app.settings", { error: { message: "The host is busy." } });
      await button(page, "Use it").click();
      await page.getByRole("alert").filter({ hasText: "The host is busy." }).waitFor();
      assert.equal(await chosen(page), "1 min");
      assert.deepEqual(await view.acts("connect"), []);
    }));

  test("when Codex cannot be connected again the row says why and has what the host has", () =>
    atPage("general", {}, async (view, page) => {
      await view.answer("connect", { error: { message: "Codex is being updated." } });
      await use(view, page);
      await page.getByRole("alert").filter({ hasText: "Codex is being updated." }).waitFor();
      assert.equal(await chosen(page), UNTIL);
    }));

  test("a file that cannot be written stands there with its reason", () =>
    atPage("general", {}, async (view, page) => {
      const file = { agent: "codex", path: "~/.codex/hooks.json", reason: "It is read-only." };
      await view.answer("connect", await connected(page, [file]));
      await use(view, page);
      await page
        .getByRole("alert")
        .filter({ hasText: "~/.codex/hooks.json: It is read-only." })
        .waitFor();
      assert.equal(await chosen(page), UNTIL);
    }));

  test("while Codex is not connected Until I answer is off and says why", () =>
    atPage("general", { change: codex("no") }, async (view, page) => {
      const why = "To wait until you answer, connect Codex on the page Agents.";
      assert.ok(await radio(page, UNTIL).isDisabled());
      assert.equal(await radio(page, UNTIL).getAttribute("aria-description"), why);
      assert.ok((await row(page).innerText()).includes(why));
      const looks = await wait(page)
        .locator("label")
        .evaluateAll((all) => all.map((one) => getComputedStyle(one).opacity));
      assert.deepEqual(looks, ["1", "1", "1", "1", "1", "0.45"]);
      await radio(page, "9 min").check({ force: true });
      assert.deepEqual(await sent(view), [540_000]);
    }));

  test("leaving it while Codex is not connected connects nothing", () =>
    atPage("general", { answers: has(DAY), change: codex("no") }, async (view, page) => {
      await view.answer("app.settings", { result: { codexWaitMs: 60_000 } });
      await radio(page, "1 min").check({ force: true });
      await page.waitForTimeout(200);
      assert.deepEqual(await sent(view), [60_000]);
      assert.deepEqual(await view.acts("connect"), []);
    }));

  test("with a part of its files Codex counts as connected", () =>
    atPage("general", { change: codex("part") }, async (_view, page) =>
      assert.ok(await radio(page, UNTIL).isEnabled()),
    ));

  for (const mode of ["lite", "pro"])
    for (const [width, height] of [
      [1440, 900],
      [480, 640],
    ])
      for (const language of ["en", "ko"])
        for (const theme of ["light", "dark"])
          test(`nothing of the question is cut (${mode}, ${width} px, ${language}, ${theme})`, () =>
            atPage(
              "general",
              { address: `${mode}:ask`, size: { width, height }, language, theme },
              async (_view, page) => {
                await page.locator(".setting input[type=radio]").last().click({ force: true });
                const name = page
                  .locator(".setting", { has: page.locator(".wait-ask") })
                  .locator("b");
                await page.locator(".wait-ask").waitFor();
                await page.locator(".wait-ask button").last().scrollIntoViewIfNeeded();
                const lines = await name.evaluate(
                  (one) =>
                    one.getBoundingClientRect().height /
                    parseFloat(getComputedStyle(one).lineHeight),
                );
                assert.ok(lines < 1.5, `the name of the row has ${lines} lines`);
                const within = "[role=dialog]";
                assert.deepEqual(await measure(page, { within }), []);
                assert.deepEqual(await measureControls(page, { within }), []);
                const wide = await page
                  .locator(".settings-page")
                  .evaluate((one) => one.scrollWidth - one.clientWidth);
                assert.ok(wide <= 0, `the page is ${wide} px too wide`);
              },
            ));
});

describe("agents", { concurrency: 4 }, () => {
  const connectedNow = (page, agent, connected) =>
    page.evaluate(
      ([name, now]) =>
        window.harness.sample.agents.map((one) =>
          one.agent === name ? { ...one, connected: now } : one,
        ),
      [agent, connected],
    );

  test("Disconnect asks nothing, and Connect stands in its place with the focus", () =>
    atPage("agents", {}, async (view, page) => {
      const answer = async (connected) => ({
        result: { agents: await connectedNow(page, "claude-code", connected), failed: [] },
      });
      await view.answer("disconnect", await answer("no"));
      await view.answer("connect", await answer("yes"));
      await button(page, "Disconnect: Claude Code").press("Enter");
      await button(page, "Connect: Claude Code").waitFor();
      assert.equal(await focused(page), "Connect: Claude Code");
      await page.keyboard.press("Enter");
      await button(page, "Disconnect: Claude Code").waitFor();
      assert.deepEqual(await view.acts("disconnect"), [
        { do: "disconnect", agents: ["claude-code"] },
      ]);
      assert.deepEqual(await view.acts("connect"), [{ do: "connect", agents: ["claude-code"] }]);
    }));

  test("nothing else is begun while files are written", () =>
    atPage("agents", { answers: { disconnect: { never: true } } }, async (view, page) => {
      const first = button(page, "Disconnect: Claude Code");
      await first.click();
      await first.click({ force: true });
      assert.equal(await first.getAttribute("aria-busy"), "true");
      assert.ok(await button(page, "Disconnect: Codex").isDisabled());
      assert.equal((await view.acts("disconnect")).length, 1);
    }));

  test("the hook that is not trusted names its command, and Cursor's own rules are told", () =>
    atPage("agents", {}, async (view, page) => {
      const codex = page.getByRole("region", { name: "Codex" });
      const line = codex.getByText("LEMON’s hook is not trusted yet.");
      await line.waitFor();
      assert.match(await line.innerText(), /Type \/hooks in Codex and trust the hook\.$/);
      // The trust is given in Codex, and no button copies words for it (docs/inside.md 1, rule 1).
      assert.equal(await codex.getByRole("button", { name: /Copy/ }).count(), 0);
      const cursor = page.getByRole("region", { name: "Cursor" });
      assert.match(await cursor.innerText(), /LEMON can only deny a command/);
      await cursor.getByRole("button", { name: "Sign in: Cursor" }).click();
      assert.deepEqual(await view.acts("signIn"), [{ do: "signIn", agent: "cursor" }]);
    }));

  test("every settings folder has its files, and what is wrong with one is seen without unfolding", () => {
    const file = (path, change) => ({
      ...{ path, adds: ["hooks"], state: "connected", problem: null },
      ...change,
    });
    const change = ({ agents: [claude, codex, cursor] }) => {
      claude.connected = "part";
      claude.folders = [
        { path: "~/.claude", files: [file("~/.claude/settings.json", { state: "older" })] },
        { path: "~/.claude-b", files: [file("~/.claude-b/settings.json", { state: "absent" })] },
      ];
      codex.folders = [
        { path: "~/.codex", files: [file("~/.codex/hooks.json", { problem: "Not valid JSON." })] },
      ];
      Object.assign(cursor, { signedIn: "yes", connected: "yes", trust: "needed" });
      cursor.folders.push({
        path: "~/shop",
        files: [file("~/shop/.cursor/rules/lemonade.mdc", { adds: ["rule"], state: "kept" })],
      });
    };
    return atPage("agents", { change }, async (_view, page) => {
      const claude = page.getByRole("region", { name: "Claude Code" });
      assert.match(await claude.innerText(), /partly connected/);
      assert.match(await claude.innerText(), /~\/\.claude-b is not connected yet/);
      assert.match(await claude.innerText(), /written by an older LEMON/);
      const codex = page.getByRole("region", { name: "Codex" });
      assert.equal(await codex.getByRole("term").count(), 0);
      assert.match(await codex.innerText(), /~\/\.codex\/hooks\.json\s+Not valid JSON\./);
      const cursor = page.getByRole("region", { name: "Cursor" });
      assert.match(await cursor.innerText(), /Reload a Cursor window that was open before/);
      await cursor.getByRole("button", { name: /settings files/ }).click();
      const last = cursor.getByRole("definition").last();
      assert.match(await last.innerText(), /not written by LEMON, so it stays as it is/);
    });
  });

  test("they are looked at when the page opens and when the person comes back", () =>
    atPage("agents", {}, async (view, page) => {
      assert.equal((await view.acts("agents")).length, 1);
      const agents = await connectedNow(page, "codex", "no");
      await view.answer("agents", { result: agents });
      await view.send({ type: "window", maximized: false, focused: false });
      await view.send({ type: "window", maximized: false, focused: true });
      await button(page, "Connect: Codex").waitFor();
      assert.equal((await view.acts("agents")).length, 2);
    }));
});

describe("rules", { concurrency: 4 }, () => {
  test("each kind is said in words, and one is removed once", () =>
    atPage("rules", {}, async (view, page) => {
      const rows = page.getByRole("dialog").getByRole("row");
      const texts = (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
      assert.deepEqual(texts, [
        "npm test … command Remove",
        "npm install … command Remove",
        "test/ edits in this folder Remove",
      ]);
      await view.answer("approval.removeRule", { result: { removed: true } });
      await button(page, "Remove npm install …").dblclick();
      await page.waitForFunction(() => document.querySelectorAll("[role=dialog] tr").length === 2);
      const [sent, ...more] = await view.calls("approval.removeRule");
      assert.equal(sent.rule, "r2");
      assert.equal(more.length, 0);
      assert.ok(await dialog(page).evaluate((box) => box.contains(document.activeElement)));
    }));

  test("another project has its own, and without rules it says how one is made", () =>
    atPage("rules", {}, async (view, page) => {
      await view.answer("approval.rules", { result: { rules: [] } });
      await button(page, "Project: expense-cli").last().click();
      await page.getByRole("menuitemcheckbox", { name: "shop-web" }).click();
      await page.getByText("Nothing is always allowed in this project.").waitFor();
      await page.getByText("Always in a request makes a rule.").waitFor();
      assert.deepEqual(
        (await view.calls("approval.rules")).map(({ workspace }) => workspace),
        ["w-expense-cli", "w-shop-web"],
      );
      assert.ok(!(await changes(view)).some((change) => "project" in change));
    }));

  test("a rule that stays says why", () =>
    atPage(
      "rules",
      { answers: { "approval.removeRule": { error: { message: "It is in use." } } } },
      async (_view, page) => {
        await button(page, "Remove npm test …").click();
        await page.getByRole("alert").filter({ hasText: "It is in use." }).waitFor();
        assert.equal(await page.getByRole("dialog").getByRole("row").count(), 3);
      },
    ));
});

describe("records", { concurrency: 4 }, () => {
  const question = (page, name) => page.getByRole("dialog", { name });
  const emptied = async (view) => (await view.calls("app.empty")).map(({ project }) => project);

  test("the folder is shown, and one project is emptied after one question", () =>
    atPage("data", {}, async (view, page) => {
      await page.getByText("~/.local/share/lemonade").waitFor();
      await button(page, "Show: Folder").click();
      assert.equal((await view.acts("data")).length, 1);
      await view.answer("app.empty", { result: { bytes: 0, projects: [] } });

      await button(page, "Empty shop-web").press("Enter");
      const asked = question(page, "Empty the records of shop-web?");
      await asked.waitFor();
      assert.equal(await focused(page), "Cancel");
      await page.keyboard.press("Escape");
      await asked.waitFor({ state: "detached" });
      assert.ok(await dialog(page).isVisible(), "only the question is closed");
      await page.waitForFunction(() => document.activeElement.ariaLabel === "Empty shop-web");
      assert.deepEqual(await emptied(view), []);

      await page.keyboard.press("Enter");
      const asks = (await view.calls("app.storage")).length;
      await asked.getByRole("button", { name: "Empty" }).click();
      await asked.waitFor({ state: "detached" });
      assert.deepEqual(await emptied(view), ["w-shop-web"]);
      await page.waitForFunction(
        (many) => window.harness.log.filter(({ method }) => method === "app.storage").length > many,
        asks,
      );
      assert.ok(await dialog(page).evaluate((box) => box.contains(document.activeElement)));
    }));

  test("Escape closes the question alone, also in the moment it appears", () =>
    atPage("data", {}, async (_view, page) => {
      await button(page, "Empty shop-web").waitFor();
      const left = await page.evaluate(async () => {
        const boxes = () => document.querySelectorAll("[role=dialog]");
        const pause = () => new Promise((go) => setTimeout(go, 0));
        const all = [];
        for (let i = 0; i < 5; i++) {
          document.querySelector("[aria-label='Empty shop-web']").click();
          while (boxes().length < 2) await pause();
          const init = { key: "Escape", bubbles: true, cancelable: true };
          document.activeElement.dispatchEvent(new KeyboardEvent("keydown", init));
          await new Promise((go) => setTimeout(go, 100));
          all.push(boxes().length);
          if (boxes().length !== 1) break;
        }
        return all;
      });
      assert.deepEqual(left, [1, 1, 1, 1, 1]);
    }));

  test("all are emptied one after the other, and what the host refuses is said in its words", () =>
    atPage("data", {}, async (view, page) => {
      await view.answer("app.empty", { result: { bytes: 0, projects: [] } });
      await page.evaluate(() => {
        const real = window.lemonade.call;
        window.lemonade.call = async (method, params) => {
          const reply = await real(method, params);
          return method === "app.empty" && params.project === "w-shop-web"
            ? { ok: false, error: { kind: "refused", message: "Work still runs.", code: null } }
            : reply;
        };
      });
      await button(page, "Empty all").click();
      const asked = question(page, "Empty the records of every project?");
      await asked.getByRole("button", { name: "Empty" }).click();
      const refused = page.getByRole("alert").filter({ hasText: "Work still runs." });
      await refused.waitFor();
      assert.match(await refused.innerText(), /^shop-web\s+Work still runs\.$/);
      assert.deepEqual(await emptied(view), ["w-expense-cli", "w-shop-web", "w-notes-api"]);
    }));

  test("projects that left the list have one row of their own", () =>
    atPage(
      "data",
      {
        answers: {
          "app.storage": {
            result: {
              bytes: 30_000_000,
              projects: [
                { id: "w-expense-cli", bytes: 10_000_000 },
                { id: "gone", bytes: 20_000_000 },
              ],
            },
          },
        },
      },
      async (view, page) => {
        await view.answer("app.empty", { result: { bytes: 0, projects: [] } });
        const rows = await page.getByRole("dialog").getByRole("row").allInnerTexts();
        assert.match(rows[1], /Projects that are not in the list\s+20 MB/);
        await button(page, "Empty Projects that are not in the list").click();
        await page.getByRole("dialog").last().getByRole("button", { name: "Empty" }).click();
        await page.waitForFunction(() =>
          window.harness.log.some(({ method }) => method === "app.empty"),
        );
        assert.deepEqual(await emptied(view), ["gone"]);
      },
    ));
});

describe("about", { concurrency: 4 }, () => {
  const entry = (name, license, text) =>
    `${"=".repeat(78)}\n[npm] ${name}\nLicense: ${license}\n\n--- LICENSE ---\n${text}\n`;
  const licenses = Array.from({ length: 400 }, (_, i) =>
    entry(`package-${i} 1.0.${i}`, i === 7 ? "ISC" : "MIT", `Text ${i} <b>as it is</b>`),
  ).join("\n");
  const about = (change) => ({
    answers: { about: { result: { ...SETTINGS.answers.about.result, ...change } } },
  });

  test("the versions of both parts, the maker, and nothing of a sandbox that is on", () =>
    atPage("about", {}, async (_view, page) => {
      const text = await page.getByRole("region", { name: "About" }).innerText();
      assert.match(text, /LEMON 0\.1\.0\s+by TYPE-ALLEGRO\s+Background program\s+0\.1\.0/);
      assert.doesNotMatch(text, /sandbox/);
    }));

  test("a sandbox that is off is told", () =>
    atPage("about", about({ sandbox: false }), (_view, page) =>
      page.getByText("Chromium’s sandbox is off. This system does not allow it.").waitFor(),
    ));

  test("the licenses are searched and read with the keyboard, and only the rows on screen are drawn", () =>
    atPage("about", about({ licenses }), async (_view, page) => {
      await button(page, "Show: Licenses").press("Enter");
      const list = page.getByRole("listbox", { name: "Licenses" });
      await list.waitFor();
      await page.getByText("404 programs").waitFor();
      assert.ok((await list.getByRole("option").count()) < 60);
      assert.equal(await focused(page), "Find a program or a license");
      await page.keyboard.type("package isc");
      await page.getByText("1 program", { exact: true }).waitFor();
      await list.focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const text = page.locator("pre");
      await text.waitFor();
      assert.match(await text.innerText(), /Text 7 <b>as it is<\/b>/);
      assert.equal(await focused(page), "package-7 1.0.7");
      await button(page, "All licenses").press("Enter");
      await list.waitFor();
      assert.equal(await focused(page), "Licenses");
      await button(page, "Back").press("Enter");
      await button(page, "Show: Licenses").waitFor();
      assert.equal(await focused(page), "Show: Licenses");
    }));

  test("the fonts are among them with their texts", () =>
    atPage("about", {}, async (_view, page) => {
      await button(page, "Show: Licenses").click();
      await page.keyboard.type("Pretendard");
      await page.getByRole("option", { name: /Pretendard/ }).click();
      assert.match(await page.locator("pre").innerText(), /SIL OPEN FONT LICENSE/i);
    }));
});
