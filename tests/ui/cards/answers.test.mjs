// What each button of a card of the canvas and the timeline sends, read from the log of the made-up
// host. The host is asked exactly what the cards of the map and the workbench ask it
// (tests/ui/asks/answers.test.mjs), with the same requests.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import {
  asideBoth,
  asideChoices,
  asideWords,
  codexSecret,
  codexWaits,
  dangerous,
  oneQuestion,
  resultBlocked,
  withCode,
} from "../asks/states.ts";
import { inCursor, planAsText, questions } from "../asks/table.ts";
import { ALL, button, card, isFocused, openCard, PAUSE, PLACES, sent, withCards } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withCards(harness, options, run);
const more = (change) => (sample) => {
  sample.state.requests.forEach(change);
};
const VERSIONS = "run-csv:src/io/csv.mjs";
/** A test for each place the cards stand in. */
const everywhere = (name, run) => {
  for (const [place, { mode, hash }] of Object.entries(PLACES))
    test(`${name} (${place})`, () => run({ address: `${mode}:ask`, hash }, mode));
};

describe("a tool", { concurrency: 4 }, () => {
  everywhere("Allow once, with the mouse", (at) =>
    open(at, async (view, page) => {
      await button(page, "Allow once").click();
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-install",
        decision: "allow",
      });
    }),
  );

  everywhere("Allow once with Alt A, once however often it is pressed", (at) =>
    open(at, async (view, page) => {
      await page.keyboard.press("Alt+a");
      await page.keyboard.press("Alt+a");
      await page.waitForTimeout(PAUSE);
      await page.keyboard.press("Alt+a");
      assert.equal((await sent(view, "approval.decide")).decision, "allow");
    }),
  );

  everywhere("Always shows the rules first and sends the chosen one as it is", (at) =>
    open(at, async (view, page) => {
      await button(page, "Always").click();
      assert.equal(await card(page).getByRole("heading").innerText(), "Stop asking for this kind");
      const rules = card(page).getByRole("radio");
      assert.equal(await rules.count(), 2);
      assert.ok(await rules.first().isChecked());
      assert.equal((await view.calls("approval.decide")).length, 0);
      await card(page).getByText("npm install …").click();
      await button(page, "Always allow").click();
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
    }),
  );

  for (const way of ["Escape", "Back"])
    test(`${way} leaves the rules without an answer, and the focus is on Always again`, () =>
      open({ address: "lite:ask" }, async (view, page) => {
        await button(page, "Always").press("Enter");
        // The focus is not on the button that allows for good.
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Back");
        await page.keyboard.press("Alt+a");
        if (way === "Escape") await page.keyboard.press("Escape");
        else await button(page, "Back").click();
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Always");
        assert.equal((await view.calls("approval.decide")).length, 0);
      }));

  everywhere("Deny opens a field and sends nothing yet; Enter sends the reason", (at) =>
    open(at, async (view, page) => {
      await page.keyboard.press("Alt+d");
      const field = page.getByRole("textbox", { name: "Reason for denying" });
      assert.ok(await field.evaluate((one) => one === document.activeElement));
      assert.equal((await view.calls("approval.decide")).length, 0);
      await field.fill("  Without a new package.\nThe language has it. ");
      assert.ok(await button(page, "Deny with a reason").isVisible());
      await field.press("Enter");
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-install",
        decision: "deny",
        reason: "Without a new package.\nThe language has it.",
      });
    }),
  );

  everywhere("Deny without a reason sends none", (at) =>
    open(at, async (view, page) => {
      await button(page, "Deny").click();
      await button(page, "Deny").click();
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-install",
        decision: "deny",
      });
    }),
  );

  everywhere("Escape and Back close the field, the words stay, and the focus is on Deny", (at) =>
    open(at, async (view, page) => {
      const focused = () => page.evaluate(() => document.activeElement.textContent);
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Not now");
      await page.keyboard.press("Escape");
      assert.equal(await page.getByRole("textbox").count(), 0);
      assert.match(await focused(), /^Deny/);
      await page.keyboard.press("Enter");
      assert.equal(await page.getByRole("textbox").inputValue(), "Not now");
      await button(page, "Back").click();
      assert.match(await focused(), /^Deny/);
      assert.equal((await view.calls("approval.decide")).length, 0);
    }),
  );

  test("Enter that ends a Korean syllable does not send", () =>
    open({ address: "lite:ask" }, async (view, page) => {
      await page.keyboard.press("Alt+d");
      await page.getByRole("textbox").evaluate((one) => {
        const init = { key: "Enter", bubbles: true, cancelable: true, isComposing: true };
        one.dispatchEvent(new KeyboardEvent("keydown", init));
      });
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));

  everywhere("Answer in the agent itself, where the host offers it", (at) =>
    open(
      { ...at, change: more((one) => one.kind === "tool" && one.can.push("terminal")) },
      async (view, page) => {
        await button(page, "Answer in Claude Code").click();
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-install",
          decision: "terminal",
        });
      },
    ),
  );

  everywhere("without it there is no such link, and without an offer no Always", (at) =>
    open({ ...at, change: more((one) => (one.offers = [])) }, async (_view, page) => {
      const names = await card(page).locator(".cd-end button").allTextContents();
      assert.deepEqual(names, ["Allow onceAlt A", "DenyAlt D"]);
    }),
  );

  everywhere("Cursor asks for permission itself", (at) =>
    open({ ...at, change: inCursor }, async (view, page) => {
      assert.ok(await page.getByText("Cursor asks for permission itself.").isVisible());
      await button(page, "Go on in Cursor").click();
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-cursor",
        decision: "terminal",
      });
    }),
  );

  const CODE = {
    tool: ["npm test"],
    question: ["report", "--json", "git log"],
    versions: ["05/03"],
  };
  for (const [kind, parts] of Object.entries(CODE))
    test(`what an agent marked as code is drawn as code: ${kind}`, () =>
      open({ address: "lite:ask", change: withCode[kind] }, async (_view, page) => {
        const code = await card(page).locator("code").allInnerTexts();
        for (const part of parts) assert.ok(code.includes(part), `${part} in ${code}`);
        const text = await card(page).innerText();
        assert.ok(!/[`*]/.test(text), text);
      }));
});

describe("a command that cannot be undone", { concurrency: 4 }, () => {
  everywhere("denying is the strong button, there is no Always, and it says why", (at) =>
    open({ ...at, change: dangerous }, async (_view, page) => {
      assert.match(await card(page).innerText(), /Overwrites what others pushed/);
      const buttons = card(page).locator(".cd-answers button");
      assert.deepEqual(await buttons.allTextContents(), ["DenyAlt D", "Allow once"]);
      assert.match(await buttons.first().getAttribute("class"), /ui-button-main/);
      assert.equal(await card(page).locator(".ui-button-answer").count(), 0);
    }),
  );

  everywhere("Alt A does nothing, and Alt D denies at once", (at) =>
    open({ ...at, change: dangerous }, async (view, page) => {
      await page.keyboard.press("Alt+a");
      await page.waitForTimeout(100);
      assert.equal((await view.calls("approval.decide")).length, 0);
      await page.keyboard.press("Alt+d");
      assert.deepEqual(await sent(view, "approval.decide"), {
        approval: "r-install",
        decision: "deny",
      });
    }),
  );

  test("it can be allowed with a press", () =>
    open({ address: "pro:ask", change: dangerous }, async (view, page) => {
      await button(page, "Allow once").click();
      assert.equal((await sent(view, "approval.decide")).decision, "allow");
    }));

  everywhere("a reason can go with the denial", (at) =>
    open({ ...at, change: dangerous }, async (view, page) => {
      await button(page, "Deny and send reason").click();
      await page.keyboard.type("Not on main.");
      await page.keyboard.press("Escape");
      // Not on the button that denies at once.
      const focused = await page.evaluate(() => document.activeElement.textContent);
      assert.equal(focused, "Deny and send reason");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      assert.equal((await sent(view, "approval.decide")).reason, "Not on main.");
    }),
  );

  test("the files it changes are listed with a press", () =>
    open({ address: "lite:ask", change: dangerous }, async (_view, page) => {
      await button(page, "Show list").click();
      const files = await card(page).locator(".cd-files code").allInnerTexts();
      assert.deepEqual(files, ["package.json", "package-lock.json"]);
      await button(page, "Hide list").click();
      assert.equal(await card(page).locator(".cd-files").count(), 0);
    }));
});

describe("a question", { concurrency: 4 }, () => {
  const COLOR = "Which color should the marks of a month over its limit have?";
  const NAME = "What should the report of all months together be called?";
  const KEY = "Which key may the report be sent with?";

  everywhere("a press on a choice answers a question of LEMON's own tool with its option", (at) =>
    open({ ...at, change: oneQuestion }, async (view, page) => {
      await openCard(view, "r-date");
      await button(page, /^4 March/).click();
      const params = await sent(view, "question.answer");
      assert.deepEqual(Object.keys(params).sort(), ["option", "question"]);
      assert.equal(params.question, "r-date");
    }),
  );

  everywhere("with choices a press on one is the answer", (at) =>
    open({ ...at, change: asideChoices }, async (view, page) => {
      await button(page, "Orange").click();
      assert.deepEqual(await sent(view, "question.answer"), { question: "r-aside", option: 1 });
    }),
  );

  everywhere("own words answer it with a text", (at) =>
    open({ ...at, change: oneQuestion }, async (view, page) => {
      await openCard(view, "r-date");
      await button(page, "Or answer in your own words").click();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(500);
      assert.equal((await view.calls("question.answer")).length, 0);
      await page.keyboard.type("Ask the bank.");
      await page.keyboard.press("Enter");
      assert.deepEqual(await sent(view, "question.answer"), {
        question: "r-date",
        answer: "Ask the bank.",
      });
    }),
  );

  everywhere("several questions go together, a text or the labels of the choices", (at) =>
    open({ ...at, change: questions }, async (view, page) => {
      await card(page)
        .getByRole("radio", { name: /In a file of its own/ })
        .check();
      await button(page, "Next").click();
      assert.ok(await page.getByText("2 of 3").isVisible());
      await page.getByRole("textbox").fill("Only what I bought");
      await page.getByRole("textbox").press("Enter");
      await card(page)
        .getByRole("checkbox", { name: /This month/ })
        .check();
      await card(page)
        .getByRole("checkbox", { name: /All earlier/ })
        .check();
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
    }),
  );

  everywhere("one without an answer is shown, and nothing is sent", (at) =>
    open({ ...at, change: questions }, async (view, page) => {
      await button(page, "Next").click();
      await button(page, "Next").click();
      await button(page, "Send answers").click();
      assert.ok(await page.getByText("1 of 3").isVisible());
      assert.equal(await page.getByRole("alert").innerText(), "Answer every question first.");
      assert.equal((await view.calls("approval.decide")).length, 0);
      await card(page).getByRole("radio").first().check();
      assert.equal(await page.getByRole("alert").count(), 0);
    }),
  );

  for (const language of ["en", "ko"])
    everywhere(
      `without choices it is the field alone, and Enter sends the words (${language})`,
      (at) =>
        open({ ...at, language, change: asideWords }, async (view, page) => {
          assert.equal(await card(page).getAttribute("data-request"), "r-aside");
          assert.equal(await card(page).locator(".cd-pick, .cd-choices").count(), 0);
          const field = card(page).getByRole("textbox");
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
          const [first, ...others] = await page.evaluate(
            () => window.harness.sample.state.requests,
          );
          await view.put({ requests: [{ ...first, state: "ended", can: [] }, ...others] });
          await isFocused(page, '.cd-card[data-request="r-install"]');
        }),
    );

  everywhere("all questions of a call are answered together, by their words", (at) =>
    open({ ...at, change: asideBoth }, async (view, page) => {
      await card(page).getByRole("radio", { name: "Red" }).check();
      await button(page, "Next").click();
      await page.getByRole("textbox").fill("lemon tree");
      await button(page, "Send answers").click();
      assert.deepEqual(await sent(view, "question.answer"), {
        question: "r-aside",
        answers: { [COLOR]: "Red", [NAME]: "lemon tree" },
      });
    }),
  );

  test("one that the terminal answered leaves the other with what was typed for it", () =>
    open({ address: "pro:ask", change: asideBoth }, async (view, page) => {
      await button(page, "Next").click();
      await page.getByRole("textbox").fill("lemon tree");
      const [first, ...others] = await page.evaluate(() => window.harness.sample.state.requests);
      const detail = { ...first.detail, questions: first.detail.questions.slice(1) };
      await view.put({ requests: [{ ...first, detail }, ...others] });
      await page.getByText("2 of 2").waitFor({ state: "detached" });
      const field = card(page).getByRole("textbox");
      assert.equal(await field.inputValue(), "lemon tree");
      await field.press("Enter");
      assert.deepEqual(await sent(view, "question.answer"), {
        question: "r-aside",
        answer: "lemon tree",
      });
    }));

  test("an answer the host refused says why, and the words stay", () => {
    const refused = { error: { message: "Codex answered with an error: Not logged in" } };
    const answers = { ...ALL, "question.answer": refused };
    return open({ address: "lite:ask", change: asideWords, answers }, async (_view, page) => {
      const field = card(page).getByRole("textbox");
      await field.fill("lemon tree");
      await field.press("Enter");
      assert.match(await page.getByRole("alert").innerText(), /Not logged in/);
      assert.equal(await field.inputValue(), "lemon tree");
    });
  });

  everywhere("all of a request go together, and a secret shows no letters", (at) =>
    open({ ...at, change: codexWaits }, async (view, page) => {
      await card(page).getByRole("radio", { name: "Orange" }).check();
      await button(page, "Next").click();
      const field = card(page).getByLabel("Answer in your own words");
      assert.equal(await field.getAttribute("type"), "password");
      await field.fill("synthetic-key");
      await field.press("Enter");
      assert.deepEqual(await sent(view, "question.answer"), {
        question: "r-aside",
        answers: { [COLOR]: "Orange", [KEY]: "synthetic-key" },
      });
    }),
  );

  for (const way of ["Enter", "the button"])
    test(`a secret alone is sent with ${way}, never empty`, () =>
      open({ address: "lite:ask", change: codexSecret }, async (view, page) => {
        const field = card(page).getByLabel("Answer in your own words");
        await field.press("Enter");
        assert.ok(await button(page, "Send answer").isDisabled());
        assert.equal((await view.calls("question.answer")).length, 0);
        await field.fill("synthetic-key");
        if (way === "Enter") await field.press("Enter");
        else await button(page, "Send answer").click();
        assert.deepEqual(await sent(view, "question.answer"), {
          question: "r-aside",
          answer: "synthetic-key",
        });
      }));
});

describe("two answers", { concurrency: 4 }, () => {
  const FILE = { run: "run-csv", path: "src/io/csv.mjs" };
  everywhere("a press on one takes the version of that agent", (at) =>
    open(at, async (view, page) => {
      await openCard(view, VERSIONS);
      const answer = button(page, /4 March/);
      // Whose answer it is belongs to its name or stands above it.
      const says = await answer.evaluate((one) => {
        const above = document.getElementById(one.getAttribute("aria-describedby"));
        return above?.textContent ?? one.querySelector("[role=img]").getAttribute("aria-label");
      });
      assert.equal(says, "Claude Code");
      await answer.click();
      assert.deepEqual(await sent(view, "coderun.resolve", "command"), {
        ...FILE,
        choice: { agent: "b" },
      });
    }),
  );

  everywhere(
    "own words go with both versions to an agent; Enter without words sends nothing",
    (at) =>
      open(at, async (view, page) => {
        await openCard(view, VERSIONS);
        await button(page, "Neither, write my own").click();
        const field = page.getByRole("textbox", { name: "Your own answer" });
        await isFocused(page, "textarea");
        await page.waitForTimeout(500);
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
      }),
  );

  everywhere("without words the button has them combined, and says so", (at) =>
    open(at, async (view, page) => {
      await openCard(view, VERSIONS);
      await button(page, "Neither, write my own").click();
      await button(page, "Have them combined").click();
      assert.deepEqual(await sent(view, "coderun.resolve", "command"), {
        ...FILE,
        choice: "agent-merge",
      });
    }),
  );

  everywhere("there are no keys for it", (at) =>
    open(at, async (view, page) => {
      await openCard(view, VERSIONS);
      await page.waitForTimeout(500);
      await page.keyboard.press("Alt+a");
      await page.keyboard.press("Alt+d");
      await page.waitForTimeout(100);
      assert.equal((await view.calls("coderun.resolve")).length, 0);
      assert.equal(await page.getByRole("textbox").count(), 0);
    }),
  );

  test("the wide card says what follows", () =>
    open({ address: "lite:ask", hash: "#wide" }, async (view, page) => {
      await openCard(view, VERSIONS);
      const text = await card(page).innerText();
      assert.match(text, /Two different answers/);
      assert.match(text, /Then\s+Merges, then runs 53 checks again/);
      assert.match(text, /File\s+src\/io\/csv\.mjs/);
    }));

  everywhere("one without an answer to show has the name of its agent", (at) =>
    open(
      {
        ...at,
        change: more((one) => {
          if (one.kind !== "conflict") return;
          for (const side of one.detail.sides) Object.assign(side, { answer: null, says: null });
        }),
      },
      async (view, page) => {
        await openCard(view, VERSIONS);
        assert.deepEqual(await card(page).locator(".cd-pick b").allInnerTexts(), [
          "Codex",
          "Claude Code",
        ]);
        await button(page, /^Codex/).click();
        assert.deepEqual((await sent(view, "coderun.resolve", "command")).choice, { agent: "a" });
      },
    ),
  );
});

describe("a plan", { concurrency: 4 }, () => {
  for (const [place, { mode, hash }] of Object.entries(PLACES)) {
    test(`Start, and Alt A (${place})`, async () => {
      const start = { approval: "r-plan", decision: "allow" };
      const at = { address: "lite:plan", hash };
      if (mode === "pro") {
        await open({ address: "pro:ask", change: planAsText(mode) }, async (view, page) => {
          await page.keyboard.press("Alt+a");
          assert.deepEqual(await sent(view, "approval.decide"), { ...start, approval: "r-text" });
        });
        return;
      }
      await open(at, async (view, page) => {
        await button(page, "Start").click();
        assert.deepEqual(await sent(view, "approval.decide"), start);
      });
      await open(at, async (view, page) => {
        await page.keyboard.press("Alt+a");
        assert.deepEqual(await sent(view, "approval.decide"), start);
      });
    });

    test(`it goes back only with words (${place})`, () =>
      open({ address: `${mode}:ask`, hash, change: planAsText(mode) }, async (view, page) => {
        await page.keyboard.press("Alt+d");
        await isFocused(page, "textarea");
        assert.ok(await button(page, "Send").isDisabled());
        await page.keyboard.press("Enter");
        await page.waitForTimeout(100);
        assert.equal((await view.calls("approval.decide")).length, 0);
        await page.keyboard.type("First the import.");
        await page.keyboard.press("Enter");
        assert.deepEqual(await sent(view, "approval.decide"), {
          approval: "r-text",
          decision: "deny",
          reason: "First the import.",
        });
      }));
  }

  test("its text is elements, never markup", () => {
    const evil = "# <b>Head</b>\n\n1. <img src=x onerror=alert(1)>\n2. `code` and **strong**";
    const change = (sample) => {
      planAsText("lite")(sample);
      sample.state.requests[0].detail.text = evil;
    };
    return open({ address: "lite:ask", change }, async (_view, page) => {
      const text = page.locator(".cd-text");
      assert.equal(await text.locator("h4").innerText(), "<b>Head</b>");
      assert.equal(await text.locator("img, b").count(), 0);
      assert.deepEqual(await text.locator("li").allInnerTexts(), [
        "<img src=x onerror=alert(1)>",
        "code and strong",
      ]);
    });
  });
});

describe("a result", { concurrency: 4 }, () => {
  for (const [place, { mode, hash }] of Object.entries(PLACES))
    for (const way of ["a press", "Alt A"])
      test(`${way} applies with the digest of the preview the card shows (${place})`, () =>
        open({ address: `${mode}:apply`, hash }, async (view, page) => {
          await button(page, "Apply 3 files").waitFor();
          if (way === "a press") await button(page, "Apply 3 files").click();
          else await page.keyboard.press("Alt+a");
          assert.deepEqual(await view.calls("coderun.preview"), [{ run: "run-csv" }]);
          assert.deepEqual(await sent(view, "coderun.approve", "command"), {
            run: "run-csv",
            digest: "d-1",
          });
        }));

  test("before the preview is there nothing can be applied", () =>
    open(
      { address: "lite:apply", answers: { ...ALL, "coderun.preview": { never: true } } },
      async (view, page) => {
        assert.ok(await button(page, "Apply 3 files").isDisabled());
        await page.keyboard.press("Alt+a");
        await page.waitForTimeout(100);
        assert.equal((await view.calls("coderun.approve")).length, 0);
      },
    ));

  for (const mode of ["lite", "pro"])
    test(`Later sends nothing, and it stands below as a row that opens again (${mode})`, () =>
      open({ address: `${mode}:apply` }, async (view, page) => {
        await button(page, "Later").click();
        const row = page.locator("button.cd-row");
        await row.waitFor();
        assert.equal(await card(page).count(), 0);
        const asked = (await view.log()).filter(
          ({ kind, method }) => kind === "call" && !/^app\.|preview$/.test(method),
        );
        assert.deepEqual(asked, []);
        await isFocused(page, ".cd-row");
        await row.press("Enter");
        assert.ok(await button(page, "Apply 3 files").isVisible());
      }));

  test("one that cannot be applied says why, and Check again asks the host each time", () =>
    open({ address: "lite:ask", change: resultBlocked }, async (view, page) => {
      assert.match(await card(page).innerText(), /npm test failed/);
      assert.equal(await card(page).getByText("Verified").count(), 0);
      assert.ok(await page.getByText("The folder has changed since.").isVisible());
      assert.ok(await button(page, "Apply 1 file").isDisabled());
      assert.equal((await view.calls("coderun.preview")).length, 0);
      await button(page, "Check again").click();
      assert.deepEqual(await sent(view, "coderun.recheck", "command"), { run: "run-1" });
      await page.waitForTimeout(PAUSE);
      await button(page, "Check again").click();
      assert.equal((await view.calls("coderun.recheck")).length, 2);
    }));

  test("files another task changed too are named, and unknown ones are not claimed", async () => {
    const address = "lite:apply";
    const sharing = (shared) => more((one) => (one.detail.shared = shared));
    await open({ address, change: sharing(["src/csv.mjs", "src/dates.mjs"]) }, (_view, page) =>
      page.getByText("Another task changed src/csv.mjs and 1 more too").waitFor(),
    );
    await open({ address, change: sharing(null) }, async (_view, page) => {
      await button(page, "Later").waitFor();
      assert.equal(await page.getByText(/another task/i).count(), 0);
    });
  });
});

describe("on its way and refused", { concurrency: 4 }, () => {
  everywhere("the pressed button turns, the others are off", (at) =>
    open({ ...at, answers: { "approval.decide": { never: true } } }, async (_view, page) => {
      await button(page, "Allow once").click();
      await card(page).locator("[aria-busy=true]").waitFor();
      assert.ok(await button(page, "Deny").isDisabled());
      assert.ok(await button(page, "Always").isDisabled());
    }),
  );

  everywhere("the host's sentence stands in the card, and the buttons come back", (at) =>
    open(
      { ...at, answers: { "approval.decide": { error: { message: "It was answered already." } } } },
      async (view, page) => {
        await button(page, "Allow once").click();
        assert.equal(await page.getByRole("alert").innerText(), "It was answered already.");
        await page.waitForTimeout(PAUSE);
        await button(page, "Allow once").click();
        assert.equal((await view.calls("approval.decide")).length, 2);
      },
    ),
  );

  everywhere("while the host is away nothing can be answered, and the words stay", (at) =>
    open(at, async (view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Use Node");
      await view.send({ type: "host", host: { state: "away" } });
      await card(page).locator(".cd-answers button:disabled").first().waitFor();
      await page.getByRole("textbox").press("Enter");
      assert.equal((await view.calls("approval.decide")).length, 0);
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await card(page).locator(".cd-answers .ui-button-main:enabled").waitFor();
      assert.equal(await page.getByRole("textbox").inputValue(), "Use Node");
      await page.getByRole("textbox").press("Enter");
      assert.equal((await sent(view, "approval.decide")).reason, "Use Node");
    }),
  );
});

describe("the pages a screen offers", { concurrency: 4 }, () => {
  const opened = (page) => page.evaluate(() => window.usePage.getState().opened);

  test("the canvas: the comparison, the code of a result, and more room with a press on the title", async () => {
    await open({ address: "lite:ask", hash: "#ways" }, async (_view, page) => {
      await button(page, "Install date-fns?").click();
      await page.locator(".cd-wide").waitFor();
      assert.match(await card(page).innerText(), /Connects to\s+registry\.npmjs\.org/);
      await button(page, "Install date-fns?").click();
      await page.locator(".cd-wide").waitFor({ state: "detached" });
    });
    await open({ address: "lite:ask", hash: "#ways" }, async (view, page) => {
      await openCard(view, VERSIONS);
      await button(page, "Compare").click();
      assert.deepEqual(await opened(page), [`compare ${VERSIONS}`]);
    });
    await open({ address: "lite:apply", hash: "#ways" }, async (_view, page) => {
      await button(page, "Show code changes").click();
      const [first] = await opened(page);
      assert.match(first, /^apply r-/);
    });
  });

  test("the timeline: a button at the top of the card", async () => {
    await open({ address: "pro:ask", hash: "#ways" }, async (view, page) => {
      await button(page, "How your answer changes the time").click();
      await openCard(view, VERSIONS);
      await button(page, "Compare").click();
      assert.deepEqual(await opened(page), ["ask r-install", `compare ${VERSIONS}`]);
    });
  });

  test("where the screen has none, nothing points to it", () =>
    open({ address: "pro:ask" }, async (view, page) => {
      assert.equal(await page.locator(".cd-larger, .cd-card h3 button").count(), 0);
      await openCard(view, VERSIONS);
      assert.equal(await button(page, "Compare").count(), 0);
    }));
});
