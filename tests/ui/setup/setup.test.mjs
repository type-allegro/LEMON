// The first setup (docs/desktop.md chapter 13): the two steps, what is connected and what is told.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const inWindow = async (options, run) => {
  const view = await harness.open(options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const box = (page, name) => page.getByRole("checkbox", { name, exact: true });
const heading = (page) => page.getByRole("heading", { level: 1 });
const look = (page) => page.evaluate(() => ({ ...document.documentElement.dataset }));
const focused = (page) =>
  page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.textContent);
const toAgents = async (page) => {
  await button(page, "Next").click();
  await page.getByRole("heading", { name: "Which agents should LEMON connect?" }).waitFor();
};
const agentsOf = (page) => page.evaluate(() => structuredClone(window.harness.sample.agents));

describe("the mode", { concurrency: 4 }, () => {
  test("the window has the look of the chosen mode at once, and a second press undoes the first", () =>
    inWindow({ address: "setup:mode:lite" }, async (view, page) => {
      const place = () =>
        Promise.all(
          [heading(page), button(page, "Next"), page.getByRole("radio", { name: /^Pro/ })].map(
            (one) => one.boundingBox(),
          ),
        );
      const lite = await place();
      assert.deepEqual(await look(page), { mode: "lite", theme: "light" });
      await page.getByRole("radio", { name: /^Pro/ }).click();
      await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
      assert.deepEqual(await look(page), { mode: "pro", theme: "dark" });
      assert.deepEqual(await place(), lite);
      assert.deepEqual((await view.acts("settings"))[0].change, { mode: "pro" });
      await page.getByRole("radio", { name: /^Lite/ }).click();
      await page.waitForFunction(() => document.documentElement.dataset.mode === "lite");
      assert.deepEqual(await look(page), { mode: "lite", theme: "light" });
    }));

  test("each card has the look of its own mode until the brightness is set by hand", () =>
    inWindow({ address: "setup:mode:lite" }, async (view, page) => {
      await page.locator(".setup-card").first().waitFor();
      const cards = () =>
        page.locator(".setup-card").evaluateAll((all) => all.map((one) => one.dataset.theme));
      const brightness = page.getByRole("radiogroup", { name: "Brightness" });
      const chosen = () =>
        brightness.locator(":checked").evaluate((one) => one.closest("label").textContent);
      assert.deepEqual(await cards(), ["light", "dark"]);
      assert.equal(await chosen(), "Light");
      await brightness.getByRole("radio", { name: "Dark" }).check({ force: true });
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      assert.deepEqual(await cards(), ["dark", "dark"]);
      assert.deepEqual((await view.acts("settings"))[0].change, { brightness: "dark" });
    }));

  test("the keyboard goes from the mode to the next step and back, and the heading is read", () =>
    inWindow({ address: "setup:mode:lite" }, async (_view, page) => {
      await page.getByRole("radio", { name: /^Lite/ }).focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Next");
      await page.keyboard.press("Enter");
      await page.getByRole("checkbox").first().waitFor();
      assert.equal(await focused(page), "Which agents should LEMON connect?");
      await button(page, "Back").press("Enter");
      await page.getByRole("radio").first().waitFor();
      assert.equal(await focused(page), "How much do you want to see?");
      assert.ok(await page.getByRole("radio", { name: /^Pro/ }).isChecked());
    }));

  test("nothing in the small pictures is read or reached", () =>
    inWindow({ address: "setup:mode:pro" }, async (_view, page) => {
      await page.locator(".setup-cards").waitFor();
      assert.equal(await page.getByText("Install date-fns?").count(), 2);
      const main = await page.getByRole("main").ariaSnapshot();
      assert.doesNotMatch(main, /date-fns|expense-cli/);
    }));
});

describe("the agents", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`${mode}: they are connected once, and the window opens`, () =>
      inWindow(
        { address: `setup:agents:${mode}`, answers: { connect: { never: true } } },
        async (view, page) => {
          await toAgents(page);
          for (const name of ["Connect Claude Code", "Connect Codex", "Connect Cursor"])
            assert.ok(await box(page, name).isChecked(), name);
          await page.getByRole("checkbox", { name: "Connect Cursor" }).click();
          await button(page, "Connect and open").click();
          const busy = button(page, "Connecting…");
          await busy.waitFor();
          assert.equal(await busy.getAttribute("aria-busy"), "true");
          await busy.click({ force: true });
          await busy.press("Enter");
          assert.deepEqual(await view.acts("connect"), [
            { do: "connect", agents: ["claude-code", "codex"] },
          ]);
          assert.ok(await button(page, "Later").isDisabled());
          assert.ok(!(await view.acts("settings")).some(({ change }) => "setup" in change));
        },
      ));

  test("when all is written the setup is over and the screen of the mode is there", () =>
    inWindow({ address: "setup:agents:lite" }, async (view, page) => {
      const agents = await agentsOf(page);
      await view.answer("connect", { result: { agents, failed: [] } });
      await toAgents(page);
      await button(page, "Connect and open").click();
      await button(page, "Settings").waitFor();
      assert.deepEqual((await view.acts("settings")).at(-1).change, { setup: true });
      await page.locator(".setup").waitFor({ state: "detached" });
    }));

  test("a screen that was read is there at once: in no frame is the window empty", () =>
    inWindow({ address: "setup:agents:lite" }, async (_view, page) => {
      await toAgents(page);
      await page.evaluate(() => {
        window.empty = 0;
        // What waits for a file is hidden and not taken out.
        const isEmpty = () =>
          ![...document.querySelectorAll(".app-screen > *")].some((one) => one.checkVisibility());
        const look = () => {
          if (isEmpty()) window.empty++;
          requestAnimationFrame(look);
        };
        look();
      });
      await button(page, "Later").click();
      await page.locator(".lite").waitFor();
      await page.getByRole("radio", { name: "Pro", exact: true }).click();
      await page.locator(".pro-centre").waitFor();
      assert.equal(await page.evaluate(() => window.empty), 0);
    }));

  test("Later opens the window and connects nobody", () =>
    inWindow({ address: "setup:agents:pro" }, async (view, page) => {
      await toAgents(page);
      await button(page, "Later").click();
      await button(page, "Settings").waitFor();
      assert.deepEqual((await view.acts("settings")).at(-1).change, { setup: true });
      assert.deepEqual(await view.acts("connect"), []);
    }));

  test("a call that arrives during the setup is on the screen after it", () =>
    inWindow({ address: "setup:agents:lite" }, async (view, page) => {
      await toAgents(page);
      const project = {
        ...{ id: "w-late", name: "late-call", above: null, root: "/work/late-call" },
        ...{ branch: "main", git: true, called: 5, opened: null, waiting: 0, joins: true },
        checks: { set: null, found: null },
      };
      await view.put({ projects: [project] }, { "w-late": null });
      await view.send({ type: "show", project: "w-late", call: null, request: null });
      assert.equal(await heading(page).innerText(), "Which agents should LEMON connect?");
      await button(page, "Later").click();
      await button(page, "Project: late-call").waitFor();
    }));

  for (const mode of ["lite", "pro"])
    test(`${mode}: one that is missing or signed out is not connected and has its button`, () =>
      inWindow({ address: `setup:agents:${mode}:mixed` }, async (view, page) => {
        await toAgents(page);
        assert.ok(await box(page, "Connect Claude Code").isChecked());
        for (const name of ["Connect Codex", "Connect Cursor"]) {
          assert.ok(!(await box(page, name).isChecked()), name);
          assert.ok(await box(page, name).isDisabled(), name);
        }
        await button(page, "Sign in: Codex").click();
        await button(page, "How to install: Cursor").click();
        assert.deepEqual(await view.acts("signIn"), [{ do: "signIn", agent: "codex" }]);
        assert.deepEqual(await view.acts("install"), [{ do: "install", agent: "cursor" }]);
      }));

  test("back from the sign-in the agents are looked at, and the one that is signed in is on", () =>
    inWindow({ address: "setup:agents:lite:mixed" }, async (view, page) => {
      await toAgents(page);
      const before = (await view.acts("agents")).length;
      const agents = (await agentsOf(page)).map((one) =>
        one.agent === "codex" ? { ...one, signedIn: "yes" } : one,
      );
      await view.answer("agents", { result: agents });
      await view.send({ type: "window", maximized: false, focused: false });
      await view.send({ type: "window", maximized: false, focused: true });
      await page.waitForFunction(() => document.querySelectorAll(":checked").length === 2);
      assert.equal((await view.acts("agents")).length, before + 1);
      assert.ok(await box(page, "Connect Codex").isChecked());
      await button(page, "Check again").click();
      assert.equal((await view.acts("agents")).length, before + 2);
    }));

  test("the files that change are named, those in the project too", () =>
    inWindow({ address: "setup:agents:lite" }, async (_view, page) => {
      await toAgents(page);
      const cursor = page.getByRole("listitem").filter({ hasText: "Cursor" });
      await cursor.getByRole("button", { name: "5 settings files" }).click();
      const files = cursor.getByRole("definition");
      assert.deepEqual(await cursor.getByRole("term").allInnerTexts(), [
        "~/.cursor/hooks.json",
        "~/.cursor/mcp.json",
        "~/.cursor/cli-config.json",
        ".cursor/rules/lemonade.mdc",
        ".git/info/exclude",
      ]);
      assert.match(await files.nth(3).innerText(), /how to report to LEMON\s*in the project/);
    }));

  test("a file that could not be written has its reason, and the person goes on or tries again", () =>
    inWindow({ address: "setup:agents:lite" }, async (view, page) => {
      const agents = (await agentsOf(page)).map((one) => ({ ...one, connected: "part" }));
      const failed = [{ agent: "codex", path: "~/.codex/config.toml", reason: "It is read-only." }];
      await view.answer("connect", { result: { agents, failed } });
      await toAgents(page);
      await button(page, "Connect and open").click();
      const alert = page.getByRole("alert").filter({ hasText: "It is read-only." });
      await alert.waitFor();
      assert.match(await alert.innerText(), /could not write one file\. The others stay connected/);
      assert.match(await alert.innerText(), /~\/\.codex\/config\.toml/);
      assert.ok(!(await view.acts("settings")).some(({ change }) => "setup" in change));
      await button(page, "Try again").click();
      await alert.waitFor();
      assert.equal((await view.acts("connect")).length, 2);
      await button(page, "Open LEMON").click();
      await button(page, "Settings").waitFor();
      assert.deepEqual((await view.acts("settings")).at(-1).change, { setup: true });
    }));

  test("the files that could not be written stand above the buttons, and no row is cut", async () => {
    for (const mode of ["lite", "pro"])
      await inWindow({ address: `setup:agents:${mode}` }, async (view, page) => {
        const agents = (await agentsOf(page)).map((one) => ({ ...one, connected: "part" }));
        const failed = ["config.toml", "hooks.json", "skills/lemon/SKILL.md"].map((name) => ({
          ...{ agent: "codex", path: `~/.codex/${name}`, reason: `It is read-only: ${name}` },
        }));
        await view.answer("connect", { result: { agents, failed } });
        await toAgents(page);
        await button(page, "Connect and open").click();
        const last = page.getByText("It is read-only: skills/lemon/SKILL.md");
        await last.waitFor();
        const [line, foot] = [
          await last.boundingBox(),
          await page.locator(".setup-box > footer").boundingBox(),
        ];
        assert.ok(line.y + line.height <= foot.y, JSON.stringify({ line, foot }));
        // The first agent stands whole below the heads of the columns.
        assert.equal(await page.locator(".setup-body").evaluate((one) => one.scrollTop), 0);
      });
  });

  test("the heads of the columns stay while the files go by below them", () =>
    inWindow({ address: "setup:agents:pro" }, async (view, page) => {
      const agents = (await agentsOf(page)).map((one) => ({ ...one, connected: "part" }));
      const failed = ["config.toml", "hooks.json", "skills/lemon/SKILL.md"].map((name) => ({
        ...{ agent: "codex", path: `~/.codex/${name}`, reason: "It is read-only." },
      }));
      await view.answer("connect", { result: { agents, failed } });
      await toAgents(page);
      await button(page, "Connect and open").click();
      await page.getByText("It is read-only.").last().waitFor();
      const body = page.locator(".setup-body");
      await body.hover();
      await page.mouse.wheel(0, 60);
      await page.waitForFunction(() => document.querySelector(".setup-body").scrollTop > 22);
      const [head, box] = [
        await page.locator(".setup-row-head").boundingBox(),
        await body.boundingBox(),
      ];
      assert.equal(Math.round(head.y), Math.round(box.y));
    }));

  test("in a narrow window what an agent lacks stands beside its name, and its button below", () =>
    inWindow(
      { address: "setup:agents:pro:mixed", size: { width: 700, height: 700 } },
      async (_view, page) => {
        await toAgents(page);
        const rows = await page.locator(".setup-row:not(.setup-row-head)").evaluateAll((all) =>
          all.map((row) => {
            const side = (one) => one.getBoundingClientRect();
            const words = [...row.querySelectorAll(":scope > span")].filter(
              (one) => side(one).width,
            );
            const button = row.querySelector(".ui-button");
            return {
              beside: side(words[0]).left - side(row.querySelector("b")).right,
              below: button && side(button).top - side(words.at(-1)).bottom,
            };
          }),
        );
        assert.equal(rows.length, 3);
        for (const { beside, below } of rows) {
          assert.ok(beside >= 8 && beside <= 16, JSON.stringify(rows));
          assert.ok(below === null || below >= 6, JSON.stringify(rows));
        }
      },
    ));

  test("why nothing was connected is said, and the setup stays", () =>
    inWindow(
      { address: "setup:agents:pro", answers: { connect: { error: { message: "No room." } } } },
      async (_view, page) => {
        await toAgents(page);
        await button(page, "Connect and open").click();
        await page.getByRole("alert").filter({ hasText: "No room." }).waitFor();
        assert.ok(await button(page, "Connect and open").isEnabled());
      },
    ));

  test("nothing can be connected while nobody is chosen", () =>
    inWindow({ address: "setup:agents:lite:mixed" }, async (_view, page) => {
      await toAgents(page);
      await box(page, "Connect Claude Code").click();
      assert.ok(await button(page, "Connect and open").isDisabled());
    }));
});

describe("what a person can see", { concurrency: 4 }, () => {
  test("the way on is in sight in every width from 600, and a picture is as wide as its card", async () => {
    const widths = [600, 700, 759, 760, 1000, 1120];
    for (const [i, width] of [...widths, ...widths].entries()) {
      // Each mode at every width, and each language with both.
      const [mode, language] = [i < widths.length ? "pro" : "lite", i % 2 ? "ko" : "en"];
      await inWindow(
        { address: `setup:mode:${mode}`, language, size: { width, height: 700 } },
        async (_view, page) => {
          await page.locator(".setup-cards").waitFor();
          const next = await button(page, { en: "Next", ko: "다음" }[language]).boundingBox();
          const end = next.y + next.height;
          assert.ok(end <= 700, `${mode}, ${language}, ${width}: Next ends at ${end}`);
          const [card, picture] = await Promise.all(
            [".setup-picture", ".picture"].map((one) => page.locator(one).first().boundingBox()),
          );
          assert.ok(Math.abs(card.width - picture.width) <= 1.5, `${width}: ${picture.width}`);
        },
      );
    }
  });

  const SIZES = [
    { width: 1120, height: 700 },
    { width: 700, height: 700 },
    { width: 480, height: 640 },
  ];
  for (const mode of ["lite", "pro"])
    for (const size of SIZES)
      test(`${mode} ${size.width}: both steps, in both languages`, async () => {
        for (const [language, theme] of [
          ["en", "light"],
          ["ko", "dark"],
        ])
          await inWindow(
            { address: `setup:agents:${mode}:mixed`, size, language, theme },
            async (_view, page) => {
              const within = ".app-main";
              await page.locator(".setup-cards").waitFor();
              assert.deepEqual(await measure(page, { within }), []);
              assert.deepEqual(await measureControls(page, { within }), []);
              await page.getByRole("button", { name: /^(Next|다음)$/ }).click();
              await page.getByRole("checkbox").first().waitFor();
              assert.deepEqual(await measure(page, { within }), []);
              assert.deepEqual(await measureControls(page, { within }), []);
            },
          );
      });
});
