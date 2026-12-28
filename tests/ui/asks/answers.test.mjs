// What each button of a card sends (docs/desktop.md sections 7.3 to 7.9 and 12.8), read from the log
// of the made-up host, and what the card does while the answer is on its way and when it is refused.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { openAsks } from "./page.ts";
import {
  asideBoth,
  asideChoices,
  asideWords,
  codexSecret,
  codexWaits,
  dangerous,
  oneQuestion,
  resultBlocked,
  resultFirst,
  resultToo,
  withCode,
} from "./states.ts";
import { inCursor, planAsText, PREVIEW, questions } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const TAKEN = { result: {} };
const ALL = {
  ...PREVIEW,
  "approval.decide": TAKEN,
  "question.answer": TAKEN,
  "coderun.approve": TAKEN,
  "coderun.recheck": TAKEN,
  "coderun.resolve": TAKEN,
};
/** The second press of a double click counts for nothing: a person who means it is slower. */
const PAUSE = 750;

const withAsks = async (options, run) => {
  const view = await openAsks(harness, { answers: ALL, ...options });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const button = (page, name) => page.locator(".asks").getByRole("button", { name, exact: true });
/** The one call of a method, without the change it goes under, which every call has. */
const sent = async (view, method, change = "change") => {
  const calls = await view.calls(method);
  assert.equal(calls.length, 1, `${method} was sent ${calls.length} times`);
  const { [change]: id, ...params } = calls[0];
  assert.match(id, /^[0-9a-f-]{36}$/);
  return params;
};
const more = (change) => (sample) => {
  sample.state.requests.forEach(change);
};

const CODE = { tool: ["npm test"], question: ["report", "--json", "git log"], versions: ["05/03"] };
for (const mode of ["lite", "pro"])
  for (const [kind, parts] of Object.entries(CODE))
    test(`what an agent marked as code is drawn as code: ${kind} in ${mode}`, () =>
      withAsks({ address: `${mode}:ask`, change: withCode[kind] }, async (_view, page) => {
        const list = page.locator(".asks");
        const code = await list.locator("code").allInnerTexts();
        for (const part of parts) assert.ok(code.includes(part), `${part} in ${code}`);
        const text = await list.innerText();
        assert.ok(!/[`*]/.test(text), text);
        if (kind === "question") await button(page, "Choose Use --json").waitFor();
      }));

for (const mode of ["lite", "pro"])
  describe(`a tool in ${mode}`, { concurrency: 4 }, () => {
    const address = `${mode}:ask`;
    test("Allow once, with the mouse", () =>
      withAsks({ address }, async (view, page) => {
        await page.locator(".asks-foot button").first().click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-install",
          decision: "allow",
        });
      }));

    test("Allow once with Alt A, once however often it is pressed", () =>
      withAsks({ address }, async (view, page) => {
        await page.keyboard.press("Alt+a");
        await page.keyboard.press("Alt+a");
        await page.waitForTimeout(PAUSE);
        await page.keyboard.press("Alt+a");
        assert.equal((await sent(view, "approval.decide")).decision, "allow");
      }));

    test("Always sends the rule of the offer as it is", () =>
      withAsks({ address }, async (view, page) => {
        await button(page, "Always").click();
        await page.getByRole("menuitem", { name: "npm install …" }).click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-install",
          decision: "allowAlways",
          rule: {
            match: { commandPrefix: ["npm", "install"] },
            agent: "*",
            session: null,
            risk: ["dependencies"],
          },
        });
      }));

    test("Deny opens a field and sends nothing yet; Enter sends the reason", () =>
      withAsks({ address }, async (view, page) => {
        await page.keyboard.press("Alt+d");
        const field = page.getByRole("textbox", { name: "What should it do instead?" });
        assert.ok(await field.evaluate((one) => one === document.activeElement));
        assert.equal((await view.calls("approval.decide")).length, 0);
        await field.fill("  Without a new package.\nThe language has it. ");
        await field.press("Enter");
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-install",
          decision: "deny",
          reason: "Without a new package.\nThe language has it.",
        });
      }));

    test("Deny without a reason sends none", () =>
      withAsks({ address }, async (view, page) => {
        await page.keyboard.press("Alt+d");
        await page.locator(".asks-foot button").first().click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-install",
          decision: "deny",
        });
      }));

    test("Escape and Back close the field, the words stay, and the focus is on Deny", () =>
      withAsks({ address }, async (view, page) => {
        await page.keyboard.press("Alt+d");
        await page.keyboard.type("Not now");
        await page.keyboard.press("Escape");
        assert.equal(await page.getByRole("textbox").count(), 0);
        assert.match(await page.evaluate(() => document.activeElement.textContent), /^Deny/);
        await page.keyboard.press("Enter");
        assert.equal(await page.getByRole("textbox").inputValue(), "Not now");
        await button(page, "Back").click();
        assert.match(await page.evaluate(() => document.activeElement.textContent), /^Deny/);
        assert.equal((await view.calls("approval.decide")).length, 0);
      }));

    test("Enter that ends a Korean syllable does not send", () =>
      withAsks({ address }, async (view, page) => {
        await page.keyboard.press("Alt+d");
        await page.getByRole("textbox").evaluate((one) => {
          const init = { key: "Enter", bubbles: true, cancelable: true, isComposing: true };
          one.dispatchEvent(new KeyboardEvent("keydown", init));
        });
        assert.equal((await view.calls("approval.decide")).length, 0);
      }));
  });

describe("the other ways out of a tool", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    test(`a dangerous command says why in a row, and looks like any other (${mode})`, () =>
      withAsks({ address: `${mode}:ask`, change: dangerous }, async (_view, page) => {
        const card = page.locator(".asks-card");
        assert.match(await card.innerText(), /Risk\s+Overwrites what others pushed/);
        assert.deepEqual(await page.locator(".asks-foot button").allTextContents(), [
          "Allow onceAlt A",
          "Always",
          "DenyAlt D",
        ]);
        assert.equal(await card.getByRole("alert").count(), 0);
      }));

  test("Answer in the agent itself, where the host offers it", () =>
    withAsks(
      { change: more((one) => one.kind === "tool" && one.can.push("terminal")) },
      async (view, page) => {
        await button(page, "Answer in Claude Code").click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-install",
          decision: "terminal",
        });
      },
    ));

  test("without it there is no such button, and without an offer no Always", () =>
    withAsks({ change: more((one) => (one.offers = [])) }, async (_view, page) => {
      assert.deepEqual(await page.locator(".asks-foot button").allInnerTexts(), [
        "Allow once",
        "Deny",
      ]);
    }));

  for (const mode of ["lite", "pro"])
    test(`Cursor asks for permission itself (${mode})`, () =>
      withAsks({ address: `${mode}:cursor`, change: inCursor }, async (view, page) => {
        assert.ok(await page.getByText("Cursor asks for permission itself.").isVisible());
        assert.equal(await page.getByText("None matches").count(), 0);
        await button(page, "Go on in Cursor").click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-cursor",
          decision: "terminal",
        });
      }));
});

describe("a question", { concurrency: 4 }, () => {
  test("Choose answers a question of LEMON's own tool with its option", () =>
    withAsks({ address: "lite:pick", change: oneQuestion }, async (view, page) => {
      await page.locator("button.asks-row").click();
      await button(page, "Choose 4 March").click();
      const params = await sent(view, "question.answer");
      assert.deepEqual(Object.keys(params).sort(), ["option", "question"]);
      assert.equal(params.question, "r-date");
    }));

  test("own words answer it with a text", () =>
    withAsks({ address: "pro:two", change: oneQuestion }, async (view, page) => {
      await page.locator("button.asks-row").click();
      await page.getByRole("textbox").fill("Ask the bank.");
      await page.getByRole("textbox").press("Enter");
      assert.deepEqual(await sent(view, "question.answer"), {
        question: "r-date",
        answer: "Ask the bank.",
      });
    }));

  test("several questions go together, a text or the labels of the choices", () =>
    withAsks({ address: "pro:question", change: questions }, async (view, page) => {
      const card = page.locator(".asks");
      await card.getByRole("radio", { name: /In a file of its own/ }).check();
      await button(page, "Next").click();
      assert.ok(await page.getByText("2 of 3").isVisible());
      await page.getByRole("textbox").fill("Only what I bought");
      await page.getByRole("textbox").press("Enter");
      await card.getByRole("checkbox", { name: /This month/ }).check();
      await card.getByRole("checkbox", { name: /All earlier/ }).check();
      await button(page, "Back").click();
      assert.equal(await page.getByRole("textbox").inputValue(), "Only what I bought");
      await button(page, "Next").click();
      assert.equal((await view.calls("approval.decide")).length, 0);
      await button(page, "Send answers").click();
      const { answers, ...rest } = await sent(view, "approval.decide");
      assert.deepEqual(rest, { approval: "r-limit", decision: "allow" });
      assert.deepEqual(Object.values(answers), [
        "In a file of its own",
        "Only what I bought",
        ["This month", "All earlier months"],
      ]);
    }));

  test("a question without an answer is shown, and nothing is sent", () =>
    withAsks({ address: "lite:question", change: questions }, async (view, page) => {
      await button(page, "Next").click();
      await button(page, "Next").click();
      await button(page, "Send answers").click();
      assert.ok(await page.getByText("1 of 3").isVisible());
      assert.equal(await page.getByRole("alert").innerText(), "Answer every question first.");
      assert.equal((await view.calls("approval.decide")).length, 0);
      await page.locator(".asks").getByRole("radio").first().check();
      assert.equal(await page.getByRole("alert").count(), 0);
    }));
});

describe("a question Codex goes on without", { concurrency: 4 }, () => {
  const COLOR = "Which color should the marks of a month over its limit have?";
  const NAME = "What should the report of all months together be called?";
  const OVER = (change) => async (view) => {
    const [first, ...others] = await view.page.evaluate(() => window.harness.sample.state.requests);
    await view.put({ requests: [change(first), ...others] });
  };
  const isFocused = (page, selector) =>
    page.waitForFunction((which) => document.activeElement?.matches(which), selector);

  for (const [mode, language] of [
    ["lite", "en"],
    ["pro", "en"],
    ["lite", "ko"],
    ["pro", "ko"],
  ])
    test(`without choices it is the field alone, and Enter sends the words (${mode}, ${language})`, () =>
      withAsks({ address: `${mode}:ask`, language, change: asideWords }, async (view, page) => {
        const card = page.locator(".asks-card");
        assert.equal(await card.getAttribute("data-request"), "r-aside");
        assert.equal(await card.locator(".asks-choose, .asks-options").count(), 0);
        assert.equal(await card.getByRole("textbox").count(), 1);
        const field = card.getByRole("textbox");
        const label = language === "en" ? "Answer in your own words" : "답을 직접 쓰기";
        assert.equal(await field.getAttribute("aria-label"), label);
        // It came by itself: the focus stays where the person is.
        assert.equal(await field.evaluate((one) => one === document.activeElement), false);
        await field.fill("lemon tree");
        await field.press("Enter");
        assert.deepEqual(await sent(view, "question.answer"), {
          question: "r-aside",
          answer: "lemon tree",
        });
        await OVER((first) => ({ ...first, state: "ended", can: [] }))(view);
        await isFocused(page, '.asks-card[data-request="r-install"]');
      }));

  test("with choices a press on one is the answer", () =>
    withAsks({ address: "pro:ask", change: asideChoices }, async (view, page) => {
      await button(page, "Choose Orange").click();
      assert.deepEqual(await sent(view, "question.answer"), { question: "r-aside", option: 1 });
    }));

  for (const mode of ["lite", "pro"])
    test(`all questions of a call are answered together, by their words (${mode})`, () =>
      withAsks({ address: `${mode}:ask`, change: asideBoth }, async (view, page) => {
        await page.locator(".asks").getByRole("radio", { name: "Red" }).check();
        await button(page, "Next").click();
        await page.getByRole("textbox").fill("lemon tree");
        await button(page, "Send answers").click();
        assert.deepEqual(await sent(view, "question.answer"), {
          question: "r-aside",
          answers: { [COLOR]: "Red", [NAME]: "lemon tree" },
        });
      }));

  test("one that the terminal answered leaves the other with what was typed for it", () =>
    withAsks({ address: "pro:ask", change: asideBoth }, async (view, page) => {
      await button(page, "Next").click();
      await page.getByRole("textbox").fill("lemon tree");
      await OVER((first) => ({
        ...first,
        detail: { ...first.detail, questions: first.detail.questions.slice(1) },
      }))(view);
      await page.locator(".asks-place").waitFor({ state: "detached" });
      const field = page.locator(".asks-card").getByRole("textbox");
      assert.equal(await field.inputValue(), "lemon tree");
      await field.press("Enter");
      assert.deepEqual(await sent(view, "question.answer"), {
        question: "r-aside",
        answer: "lemon tree",
      });
    }));

  test("an answer the daemon refused says why, and the words stay", () => {
    const refused = { error: { message: "Codex answered with an error: Not logged in" } };
    const answers = { ...ALL, "question.answer": refused };
    return withAsks({ address: "lite:ask", change: asideWords, answers }, async (_view, page) => {
      const field = page.locator(".asks-card").getByRole("textbox");
      await field.fill("lemon tree");
      await field.press("Enter");
      assert.match(await page.getByRole("alert").innerText(), /Not logged in/);
      assert.equal(await field.inputValue(), "lemon tree");
    });
  });
});

describe("a question Codex waits for", { concurrency: 4 }, () => {
  const COLOR = "Which color should the marks of a month over its limit have?";
  const KEY = "Which key may the report be sent with?";
  for (const mode of ["lite", "pro"])
    test(`all of a request go together, and a secret shows no letters (${mode})`, () =>
      withAsks({ address: `${mode}:ask`, change: codexWaits }, async (view, page) => {
        const card = page.locator(".asks-card");
        await card.getByRole("radio", { name: "Orange" }).check();
        await button(page, "Next").click();
        const field = card.getByLabel("Answer in your own words");
        assert.equal(await field.getAttribute("type"), "password");
        assert.equal(await card.getByRole("button", { name: "Send", exact: true }).count(), 0);
        await field.fill("synthetic-key");
        await field.press("Enter");
        assert.deepEqual(await sent(view, "question.answer"), {
          question: "r-aside",
          answers: { [COLOR]: "Orange", [KEY]: "synthetic-key" },
        });
      }));

  for (const way of ["Enter", "the button"])
    test(`a secret alone is sent with ${way}, never empty`, () =>
      withAsks({ address: "lite:ask", change: codexSecret }, async (view, page) => {
        const card = page.locator(".asks-card");
        const field = card.getByLabel("Answer in your own words");
        const send = () =>
          way === "Enter"
            ? field.press("Enter")
            : card.getByRole("button", { name: "Send", exact: true }).click();
        await send();
        assert.equal((await view.calls("question.answer")).length, 0);
        await field.fill("synthetic-key");
        await send();
        assert.deepEqual(await sent(view, "question.answer"), {
          question: "r-aside",
          answer: "synthetic-key",
        });
      }));
});

describe("two versions of a file", { concurrency: 4 }, () => {
  const FILE = { run: "run-csv", path: "src/io/csv.mjs" };
  for (const mode of ["lite", "pro"])
    test(`Choose takes the version of that agent (${mode})`, () =>
      withAsks({ address: `${mode}:ask` }, async (view, page) => {
        await page.locator("button.asks-row").click();
        await button(page, "Choose 4 March").click();
        assert.deepEqual(await sent(view, "coderun.resolve", "command"), {
          ...FILE,
          choice: { agent: "b" },
        });
      }));

  test("own words go with both versions to an agent; without words nothing goes", () =>
    withAsks({ address: "lite:pick" }, async (view, page) => {
      await page.locator("button.asks-row").click();
      const field = page.getByRole("textbox", { name: "Or answer in your own words" });
      await field.fill("  ");
      await field.press("Enter");
      assert.equal((await view.calls("coderun.resolve")).length, 0);
      await field.fill(" The day first, but only for this bank. ");
      await field.press("Enter");
      assert.deepEqual(await sent(view, "coderun.resolve", "command"), {
        ...FILE,
        choice: "agent-merge",
        words: "The day first, but only for this bank.",
      });
    }));

  test("Pro says what follows, and has them combined", () =>
    withAsks({ address: "pro:two" }, async (view, page) => {
      await page.locator("button.asks-row").click();
      const card = page.locator(".asks-card");
      assert.match(await card.innerText(), /Then\s+Merges, then runs 53 checks again/);
      assert.match(await card.locator(".asks-who").innerText(), /Codex, Claude Code/);
      await button(page, "Have them combined").click();
      assert.deepEqual(await sent(view, "coderun.resolve", "command"), {
        ...FILE,
        choice: "agent-merge",
      });
    }));

  test("a version without an answer to show has the name of its agent", () =>
    withAsks(
      {
        address: "lite:pick",
        change: more((one) => {
          if (one.kind !== "conflict") return;
          for (const side of one.detail.sides) Object.assign(side, { answer: null, says: null });
        }),
      },
      async (_view, page) => {
        await page.locator("button.asks-row").click();
        assert.deepEqual(await page.locator(".asks-versions strong").allInnerTexts(), [
          "Codex",
          "Claude Code",
        ]);
        assert.ok(await button(page, "Choose Codex").isVisible());
      },
    ));
});

describe("a plan", { concurrency: 4 }, () => {
  test("Start", () =>
    withAsks({ address: "lite:plan" }, async (view, page) => {
      await button(page, "Start").click();
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-plan",
        decision: "allow",
      });
    }));

  for (const mode of ["lite", "pro"])
    test(`Ask for changes needs words (${mode})`, () =>
      withAsks({ address: `${mode}:text`, change: planAsText(mode) }, async (view, page) => {
        await button(page, "Ask for changes").click();
        await button(page, "Ask for changes").click();
        await page.waitForTimeout(100);
        assert.equal((await view.calls("approval.decide")).length, 0);
        const field = page.getByRole("textbox", { name: "What should change?" });
        assert.ok(await field.evaluate((one) => one === document.activeElement));
        await field.fill("First the import.");
        await field.press("Enter");
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-text",
          decision: "deny",
          reason: "First the import.",
        });
      }));

  test("its text is elements, never markup", () => {
    const evil = "# <b>Head</b>\n\n1. <img src=x onerror=alert(1)>\n2. `code` and **strong**";
    const change = (sample) => {
      planAsText("lite")(sample);
      sample.state.requests[0].detail.text = evil;
    };
    return withAsks({ address: "lite:text", change }, async (_view, page) => {
      const text = page.locator(".asks-text");
      assert.equal(await text.locator("h3").innerText(), "<b>Head</b>");
      assert.equal(await text.locator("img, b").count(), 0);
      assert.deepEqual(await text.locator("li").allInnerTexts(), [
        "<img src=x onerror=alert(1)>",
        "code and strong",
      ]);
      assert.equal(await text.locator("li > code").innerText(), "code");
    });
  });
});

describe("a result", { concurrency: 4 }, () => {
  const address = "lite:apply";
  test("Apply sends the digest of the preview the card shows", () =>
    withAsks({ address }, async (view, page) => {
      await button(page, "Apply 3 files").click();
      assert.deepEqual(await view.calls("coderun.preview"), [{ run: "run-csv" }]);
      assert.deepEqual(await sent(view, "coderun.approve", "command"), {
        run: "run-csv",
        digest: "d-1",
      });
    }));

  test("Later sends nothing, and the request stands below as a row that opens again", () =>
    withAsks({ address }, async (view, page) => {
      await button(page, "Later").click();
      const row = page.locator("button.asks-row");
      await row.waitFor();
      assert.equal(await page.locator(".asks-card").count(), 0);
      const asked = (await view.log()).filter(
        ({ kind, method }) => kind === "call" && !/^app\.|preview$/.test(method),
      );
      assert.deepEqual(asked, []);
      await page.waitForFunction(() => document.activeElement?.matches(".asks-row"));
      await row.press("Enter");
      assert.ok(await button(page, "Apply 3 files").isVisible());
    }));

  test("one that cannot be applied says why, and Check again asks the host each time", () =>
    withAsks(
      {
        address,
        change: resultBlocked,
      },
      async (view, page) => {
        assert.match(await page.locator(".asks-body").innerText(), /npm test failed/);
        assert.ok(await page.getByText("The folder has changed since.").isVisible());
        assert.ok(await button(page, "Apply 1 file").isDisabled());
        assert.equal((await view.calls("coderun.preview")).length, 0);
        await button(page, "Check again").click();
        assert.deepEqual(await sent(view, "coderun.recheck", "command"), { run: "run-1" });
        await page.waitForTimeout(PAUSE);
        await button(page, "Check again").click();
        assert.equal((await view.calls("coderun.recheck")).length, 2);
      },
    ));

  test("files another task changed too are named, and unknown ones are not claimed", async () => {
    const sharing = (shared) => more((one) => (one.detail.shared = shared));
    await withAsks({ address, change: sharing(["src/csv.mjs", "src/dates.mjs"]) }, (_view, page) =>
      page.getByText("Another task changed src/csv.mjs and 1 more too").waitFor(),
    );
    await withAsks({ address, change: sharing(null) }, async (_view, page) => {
      await button(page, "Later").waitFor();
      assert.equal(await page.getByText(/another task/i).count(), 0);
    });
  });

  test("where a workbench has its dialog, the card is the way to it", () =>
    withAsks({ address: "pro:ask", hash: "#dialog", change: resultToo }, async (view, page) => {
      const dialogs = () => page.evaluate(() => window.usePage.getState().dialogs);
      assert.equal(await dialogs(), 0);
      await page.locator("button.asks-row", { hasText: "Apply to main?" }).click();
      await page.waitForFunction(() => window.usePage.getState().dialogs === 1);
      assert.equal(await page.locator(".asks-files").count(), 0);
      await button(page, "Check and apply").click();
      assert.equal(await dialogs(), 2);
      assert.equal((await view.calls("coderun.preview")).length, 0);
    }));

  test("the dialog can read which result it is for, also when the card opened by itself", () =>
    withAsks({ address: "pro:ask", hash: "#dialog", change: resultFirst }, async (_view, page) => {
      const chosen = () => page.evaluate(() => window.useView.getState().request);
      assert.equal(await chosen(), null);
      await button(page, "Check and apply").click();
      assert.equal(await chosen(), "r-result");
    }));
});

describe("on its way and refused", { concurrency: 4 }, () => {
  test("the pressed button turns, the others are off", () =>
    withAsks({ answers: { "approval.decide": { never: true } } }, async (_view, page) => {
      await button(page, "Allow once").click();
      await page.locator(".asks-foot [aria-busy=true]").waitFor();
      assert.ok(await button(page, "Deny").isDisabled());
      assert.ok(await button(page, "Always").isDisabled());
    }));

  test("the host's sentence stands in the card, and the buttons come back", () =>
    withAsks(
      { answers: { "approval.decide": { error: { message: "It was answered already." } } } },
      async (view, page) => {
        await button(page, "Allow once").click();
        assert.equal(await page.getByRole("alert").innerText(), "It was answered already.");
        await page.waitForTimeout(PAUSE);
        await button(page, "Allow once").click();
        assert.equal((await view.calls("approval.decide")).length, 2);
      },
    ));

  test("while the host is away nothing can be answered, and the words stay", () =>
    withAsks({}, async (view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use Node");
      await view.send({ type: "host", host: { state: "away" } });
      await page.locator(".asks-foot button:disabled").first().waitFor();
      await page.getByRole("textbox").press("Enter");
      assert.equal((await view.calls("approval.decide")).length, 0);
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await page.locator(".asks-foot button:enabled").first().waitFor();
      assert.equal(await page.getByRole("textbox").inputValue(), "Use Node");
      await page.getByRole("textbox").press("Enter");
      assert.equal((await sent(view, "approval.decide")).reason, "Use Node");
    }));
});
