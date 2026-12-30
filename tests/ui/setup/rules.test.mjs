// The page of the rules (docs/inside.md section 6): those of the project and of all projects, how
// often each was used, and a rule by hand. The bridge of the tests answers in the place of the host.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { LONG_WORDS, ruleOf, rulesAt } from "../sample.ts";
import { SETTINGS } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const own = (now) => rulesAt(now).filter(({ workspace }) => workspace !== "*");
const everywhere = (now) => rulesAt(now).filter(({ workspace }) => workspace === "*");
const none = () => [];
const withoutProject = (sample) => (sample.state.projects = []);

/** Opens the page with these rules, runs the test, and expects no error and no request outside. */
const atRules = async ({ rules = rulesAt, answers, change, ...options }, run) => {
  let now = 0;
  const view = await harness.open({
    ...{ address: "lite:ask", ...SETTINGS, ...options },
    answers: { ...SETTINGS.answers, ...answers },
    change: (sample) => {
      SETTINGS.change(sample);
      if (options.theme) sample.settings.brightness = options.theme;
      change?.(sample);
      now = sample.now;
    },
  });
  try {
    await view.answer("approval.rules", { result: { rules: rules(now) } });
    const { page } = view;
    await page.getByRole("button", { name: /^(Settings|설정)$/ }).click();
    await dialog(page)
      .getByRole("button", { name: /^(Rules|규칙)$/ })
      .click();
    await page.waitForFunction(() =>
      window.harness.log.some(({ method }) => method === "approval.rules"),
    );
    await dialog(page)
      .locator("table, .settings-list .ui-none, .settings-project .ui-none")
      .first()
      .waitFor();
    await run(view, page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const dialog = (page) => page.getByRole("dialog");
const button = (page, name) => dialog(page).getByRole("button", { name, exact: true });
const table = (page, name) => dialog(page).getByRole("table", { name, exact: true });
const rows = async (page, name) =>
  (await table(page, name).getByRole("row").allInnerTexts()).map((text) =>
    text.replace(/\s+/g, " ").trim(),
  );
const form = (page) => dialog(page).getByRole("group", { name: "Add a rule", exact: true });
const field = (page) => form(page).getByRole("textbox");
const choose = (page, name) =>
  form(page).getByRole("radio", { name, exact: true }).check({ force: true });
const add = (page) => form(page).getByRole("button", { name: "Add", exact: true });
const hasFocus = (locator) =>
  locator.evaluate(
    (one) =>
      new Promise((resolve) => {
        const look = (left) =>
          one === document.activeElement || left === 0
            ? resolve(one === document.activeElement)
            : setTimeout(look, 20, left - 1);
        look(50);
      }),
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
/** What was asked for, each without its change, which every one has and none has twice. */
const asked = async (view) => {
  const calls = await view.calls("rule.add");
  for (const { change } of calls) assert.match(change, /^[0-9a-f-]{36}$/);
  assert.equal(new Set(calls.map(({ change }) => change)).size, calls.length);
  return calls.map(({ change: _, ...params }) => params);
};
const MADE = ruleOf("made", {
  match: { commandPrefix: ["npm", "run", "build"] },
  used: 0,
  last: null,
});
const taken = (...rules) => ({ "rule.add": { result: { rules } } });
const WHOLE = LONG_WORDS.join(" ");
/** Waits for a tip, and expects this text and no more. */
const hasTip = async (page, text) => {
  await page.locator(".ui-tooltip").waitFor();
  assert.equal(await page.locator(".ui-tooltip").textContent(), text);
};
/** Longer than a tip takes to come. */
const TIP_MS = 900;
/** Two presses of a person who means both. */
const PAUSE = 750;

describe("the list", { concurrency: 4 }, () => {
  test("the rules of the project and those of all projects, each with how often it was used", () =>
    atRules({}, async (view, page) => {
      assert.deepEqual(await rows(page, "expense-cli"), [
        "npm test … command Used 12 times, last today 14:02 Remove",
        "npm install … command Used once, yesterday Remove",
        "test/ edits in this folder Not used yet Remove",
        `${LONG_WORDS.join(" ")} … command ${(await rows(page, "expense-cli"))[3].match(/Used 3 times, last on \w{3} \d+/)[0]} Remove`,
      ]);
      assert.deepEqual(await rows(page, "All projects"), [
        "git status … command Used 208 times, last today 13:48 Remove",
        "git log … command Used 2 times, last yesterday Remove",
        "docs/ edits in this folder, Claude Code only Not used yet Remove",
      ]);
      await dialog(page).getByRole("heading", { name: "All projects" }).waitFor();
      assert.deepEqual(await view.calls("approval.rules"), [{ workspace: "w-expense-cli" }]);
    }));

  test("a host that does not say how often leaves nothing there", () =>
    atRules(
      { rules: () => [ruleOf("p"), ruleOf("a", { workspace: "*", used: undefined })] },
      async (_view, page) => {
        assert.deepEqual(await rows(page, "expense-cli"), ["npm test … command Remove"]);
        assert.deepEqual(await rows(page, "All projects"), ["npm test … command Remove"]);
      },
    ));

  test("one of the groups is empty, or both are", async () => {
    await atRules({ rules: own }, async (_view, page) => {
      assert.equal((await rows(page, "expense-cli")).length, 4);
      assert.equal(await dialog(page).getByText("All projects").count(), 0);
    });
    await atRules({ rules: everywhere }, async (_view, page) => {
      await dialog(page).getByText("No rule counts for this project alone.").waitFor();
      assert.equal(await dialog(page).getByText("Nothing is always allowed").count(), 0);
      assert.equal((await rows(page, "All projects")).length, 3);
    });
    await atRules({ rules: none }, async (_view, page) => {
      await dialog(page).getByText("Nothing is always allowed in this project.").waitFor();
      assert.equal(await dialog(page).getByRole("table").count(), 0);
      assert.ok(await button(page, "Add a rule").isEnabled());
    });
  });

  test("without a project there are the rules of all projects alone", () =>
    atRules({ rules: everywhere, change: withoutProject }, async (view, page) => {
      await dialog(page).getByText("No project has called LEMON yet.").waitFor();
      assert.equal(await dialog(page).getByRole("table").count(), 1);
      assert.equal((await rows(page, "All projects")).length, 3);
      assert.deepEqual(await view.calls("approval.rules"), [{ workspace: "*" }]);
    }));

  for (const [group, name, id, left] of [
    ["expense-cli", "npm install …", "p-install", 3],
    ["All projects", "git log …", "a-log", 2],
  ])
    test(`a rule is removed once, and the focus stays in the list (${group})`, () =>
      atRules(
        { answers: { "approval.removeRule": { result: { removed: true } } } },
        async (view, page) => {
          await button(page, `Remove ${name}`).press("Enter");
          await table(page, group).getByText(name).waitFor({ state: "detached" });
          assert.equal((await rows(page, group)).length, left);
          const calls = await view.calls("approval.removeRule");
          assert.deepEqual(
            calls.map(({ rule }) => rule),
            [id],
          );
          assert.ok(await hasFocus(dialog(page).getByRole("group", { name: "Rules" })));
        },
      ));

  test("a long command ends with an ellipsis, and the pointer and the keys bring the whole of it", () =>
    atRules({}, async (_view, page) => {
      const row = table(page, "expense-cli").getByRole("row").nth(3);
      const cut = row.locator("td [data-tip-cut]");
      assert.ok(await cut.evaluate((one) => one.scrollWidth > one.clientWidth));
      assert.equal(await cut.evaluate((one) => getComputedStyle(one).textOverflow), "ellipsis");
      await cut.hover();
      await hasTip(page, `${WHOLE} …`);
      await page.mouse.move(0, 0);
      await page.locator(".ui-tooltip").waitFor({ state: "detached" });
      await button(page, "Remove npm install …").focus();
      await page.keyboard.press("Tab");
      await page.waitForTimeout(TIP_MS);
      assert.equal(await page.locator(".ui-tooltip").count(), 0, "a short one has no tip");
      await page.keyboard.press("Tab");
      await hasTip(page, `${WHOLE} …`);
    }));
});

describe("a rule by hand", { concurrency: 4 }, () => {
  test("a command for this project goes to the host as it was typed", () =>
    atRules({ answers: { "rule.add": { never: true } } }, async (view, page) => {
      await button(page, "Add a rule").click();
      assert.ok(await hasFocus(field(page)));
      assert.equal(await field(page).getAttribute("placeholder"), "npm test");
      assert.ok(await form(page).getByRole("radio", { name: "A command" }).isChecked());
      assert.ok(
        await form(page)
          .getByRole("radio", { name: /^In this project/ })
          .isChecked(),
      );
      assert.ok((await form(page).innerText()).includes("expense-cli"));
      await field(page).fill("  npm  run build ");
      await add(page).dblclick();
      assert.deepEqual(await asked(view), [
        { project: "w-expense-cli", what: { command: "  npm  run build " } },
      ]);
    }));

  test("a path for all projects has no project", () =>
    atRules({ answers: { "rule.add": { never: true } } }, async (view, page) => {
      await button(page, "Add a rule").click();
      await choose(page, "A file or folder");
      assert.equal(await field(page).getAttribute("placeholder"), "src/");
      assert.equal(await field(page).getAttribute("aria-label"), "A file or folder");
      await field(page).fill("docs/");
      await choose(page, "In all projects");
      await add(page).click();
      assert.deepEqual(await asked(view), [{ project: null, what: { path: "docs/" } }]);
    }));

  test("while it waits everything is off, the button says so, and Escape closes nothing", () =>
    atRules({ answers: { "rule.add": { never: true } } }, async (view, page) => {
      await button(page, "Add a rule").click();
      await field(page).fill("npm run build");
      await page.keyboard.press("Enter");
      const adding = form(page).getByRole("button", { name: "Adding…", exact: true });
      await adding.waitFor();
      assert.ok(await field(page).isDisabled());
      for (const radio of await form(page).getByRole("radio").all())
        assert.ok(await radio.isDisabled());
      assert.ok(await button(page, "Cancel").isDisabled());
      assert.ok(await hasFocus(adding), "the focus is not lost");
      await page.waitForTimeout(PAUSE);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      assert.equal((await asked(view)).length, 1);
      assert.equal(await form(page).count(), 1);
      assert.equal(await dialog(page).count(), 1);
    }));

  for (const [kind, text, scope, why] of [
    ["A command", "npm test && npm run build", "In all projects", "One command alone has a rule."],
    ["A command", "rm -rf /", null, "This command is asked about each time."],
    ["A file or folder", "../other/", null, "This path is not in the project."],
  ])
    test(`a refusal stands below the field, which keeps the text: ${text}`, () =>
      atRules({ answers: { "rule.add": { error: { message: why } } } }, async (view, page) => {
        await button(page, "Add a rule").click();
        await choose(page, kind);
        if (scope) await choose(page, scope);
        await field(page).fill(text);
        await page.keyboard.press("Enter");
        const alert = form(page).getByRole("alert");
        await alert.waitFor();
        assert.equal(await alert.innerText(), why);
        const [below, above] = await Promise.all([alert.boundingBox(), field(page).boundingBox()]);
        assert.ok(below.y >= above.y + above.height);
        assert.equal(await field(page).inputValue(), text);
        assert.equal(await field(page).getAttribute("aria-invalid"), "true");
        assert.ok(await hasFocus(field(page)));
        assert.equal((await rows(page, "expense-cli")).length, 4);
        // It can be put right and sent again.
        await view.answer("rule.add", { result: { rules: [MADE] } });
        await page.waitForTimeout(PAUSE);
        await field(page).fill("npm run build");
        await page.keyboard.press("Enter");
        await form(page).waitFor({ state: "detached" });
        assert.equal((await asked(view)).length, 2);
      }));

  test("a refusal is about what was asked, and not about the other kind or the next rule", () =>
    atRules(
      { answers: { "rule.add": { error: { message: "Not this one." } } } },
      async (_v, page) => {
        await button(page, "Add a rule").click();
        await field(page).fill("npm");
        await add(page).click();
        await form(page).getByRole("alert").waitFor();
        await choose(page, "A file or folder");
        assert.equal(await form(page).getByRole("alert").count(), 0);
        await button(page, "Cancel").click();
        await button(page, "Add a rule").click();
        assert.equal(await form(page).getByRole("alert").count(), 0);
        assert.equal(await field(page).inputValue(), "");
      },
    ));

  for (const isKnown of [false, true])
    test(`what it made is in the list and has the focus, ${isKnown ? "also" : "before"} the host lists it`, () =>
      atRules({ answers: taken(MADE) }, async (view, page) => {
        await listen(page);
        await button(page, "Add a rule").click();
        await field(page).fill("npm run build");
        if (isKnown) await view.answer("approval.rules", { result: { rules: [...own(0), MADE] } });
        await page.keyboard.press("Enter");
        await form(page).waitFor({ state: "detached" });
        const row = table(page, "expense-cli").getByRole("row", { name: /^npm run build …/ });
        assert.ok(await hasFocus(row));
        assert.equal(
          await row.getAttribute("aria-label"),
          "npm run build …, command, Not used yet",
        );
        await page.waitForFunction(() => window.said.includes("Rule added"));
        await page.waitForTimeout(100);
        assert.equal(await row.count(), 1);
        assert.equal((await view.calls("approval.rules")).length, 2);
        assert.ok(await button(page, "Add a rule").isEnabled());
        assert.ok(await hasFocus(row), "the next answer of the host takes no focus");
      }));

  test("one for each agent with a tool of its own, for all projects, the first with the focus", () => {
    const one = (id, agent, toolName) =>
      ruleOf(id, {
        ...{ workspace: "*", agent, toolName, match: { pathGlob: "docs/**" } },
        ...{ used: 0, last: null },
      });
    const made = [one("m1", "claude-code", "Edit"), one("m2", "codex", "apply_patch")];
    return atRules({ rules: own, answers: taken(...made) }, async (_view, page) => {
      await button(page, "Add a rule").click();
      await choose(page, "A file or folder");
      await choose(page, "In all projects");
      await field(page).fill("docs/");
      await add(page).click();
      await table(page, "All projects").waitFor();
      assert.deepEqual(await rows(page, "All projects"), [
        "docs/ edits in this folder, Claude Code only Not used yet Remove",
        "docs/ edits in this folder, Codex only Not used yet Remove",
      ]);
      assert.ok(await hasFocus(table(page, "All projects").getByRole("row").first()));
    });
  });

  test("Escape and Cancel close this part alone, and the focus is on its button again", () =>
    atRules({}, async (view, page) => {
      for (const leave of ["Escape", "Cancel"]) {
        await button(page, "Add a rule").press("Enter");
        await field(page).fill("npm");
        if (leave === "Escape") await page.keyboard.press("Escape");
        else await button(page, "Cancel").press("Enter");
        await form(page).waitFor({ state: "detached" });
        assert.equal(await dialog(page).count(), 1, "the settings stay");
        assert.ok(await hasFocus(button(page, "Add a rule")));
      }
      assert.equal((await asked(view)).length, 0);
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
    }));

  test("an empty field asks for nothing", () =>
    atRules({}, async (view, page) => {
      await button(page, "Add a rule").click();
      await page.keyboard.press("Enter");
      await add(page).click();
      assert.ok(await hasFocus(field(page)));
      assert.equal((await asked(view)).length, 0);
    }));

  test("Tab goes through it in the order it is read", () =>
    atRules({}, async (_view, page) => {
      await button(page, "Add a rule").click();
      const names = [];
      await page.keyboard.press("Shift+Tab");
      for (let i = 0; i < 5; i++) {
        names.push(
          await page.evaluate(() => {
            const at = document.activeElement;
            return at.ariaLabel ?? at.closest("label")?.innerText.split("\n")[0] ?? at.innerText;
          }),
        );
        await page.keyboard.press("Tab");
      }
      assert.deepEqual(names, ["A command", "A command", "In this project", "Add", "Cancel"]);
    }));

  test("without a project it is for all projects alone", () =>
    atRules(
      { rules: none, change: withoutProject, answers: { "rule.add": { never: true } } },
      async (view, page) => {
        await button(page, "Add a rule").click();
        assert.equal(await form(page).getByText("In this project").count(), 0);
        await form(page).getByText("In all projects").waitFor();
        await field(page).fill("git status");
        await page.keyboard.press("Enter");
        assert.deepEqual(await asked(view), [{ project: null, what: { command: "git status" } }]);
      },
    ));
});

const WORDS = {
  en: ["Add a rule", "Add", "A file or folder"],
  ko: ["규칙 추가", "추가", "파일 또는 폴더"],
};
const opened = async (page, language, text) => {
  const [open, put] = WORDS[language];
  await button(page, open).click();
  const box = dialog(page).getByRole("group", { name: open, exact: true });
  if (text === undefined) return;
  await box.getByRole("textbox").fill(text);
  await button(page, put).click();
};
const STATES = {
  "both groups": [{}],
  "the group of all projects alone": [{ rules: everywhere }],
  "no rule": [{ rules: none }],
  "no project": [{ rules: everywhere, change: withoutProject }],
  "the part for a new rule": [{}, (page, language) => opened(page, language)],
  "a rule that is on its way": [
    { answers: { "rule.add": { never: true } } },
    async (page, language) => {
      await opened(page, language, LONG_WORDS.join(" "));
      await dialog(page).locator("[aria-busy=true], [aria-disabled=true]").first().waitFor();
    },
  ],
  "a refusal": [
    { answers: { "rule.add": { error: { message: `Not this one: ${LONG_WORDS.join(" ")}` } } } },
    async (page, language) => {
      await opened(page, language, "npm");
      await dialog(page).locator(".settings-rule").getByRole("alert").waitFor();
    },
  ],
};
for (const [language, theme] of [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
])
  describe(`measured (${language}, ${theme})`, { concurrency: 4 }, () => {
    for (const [name, [options, then]] of Object.entries(STATES))
      for (const size of [
        { width: 1440, height: 900 },
        { width: 480, height: 640 },
      ])
        test(`${name} (${size.width} px)`, () =>
          atRules({ ...options, language, theme, size }, async (_view, page) => {
            await then?.(page, language);
            await page.mouse.move(0, 0);
            const within = "[role=dialog]";
            // What is off is dimmed on purpose.
            const quiet = ":disabled, [aria-disabled=true], label:has(:disabled)";
            assert.deepEqual(await measure(page, { within, quiet }), []);
            assert.deepEqual(await measureControls(page, { within }), []);
            const box = dialog(page);
            assert.ok(await box.evaluate((one) => one.scrollWidth <= one.clientWidth));
          }));
  });
