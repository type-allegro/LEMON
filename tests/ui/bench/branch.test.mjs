// `New branch from here` at an earlier moment of the timeline (docs/inside.md section 8): what goes to
// the host and what does not, what stands there while it waits and when it was refused, the branch that
// was made, and the task that begins there.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { LONG, MADE, made, noUndo, openBranched, PART, refused, rested, THEN } from "./branched.ts";
import { HERE, pass, settled } from "./open.ts";
import { button, clock, word } from "./words.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens a state, and looks for problems of the page at the end. */
async function inState(name, options, run) {
  const view = await openBranched(harness, name, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const part = (page) => page.locator(PART);
const go = (page, language = "en") => button(page, language, "time.past.go");
const here = (page, language = "en") => button(page, language, "time.branch.here");
const task = (page, language = "en") => button(page, language, "time.branch.task");
const answer = (page) => page.locator(".tl-rw-made");
const dialog = (page) => page.getByRole("dialog");
/** What went to a method, without the change it goes under, which every press has of its own. */
const sent = async (view, method) =>
  (await view.calls(method)).map(({ change, command, ...params }) => {
    assert.match(String(change ?? command), /^[0-9a-f-]{36}$/);
    return params;
  });
const ASKED = { project: HERE, preview: "undo-1", digest: "d-1" };
/** Two presses that are closer to each other count as one (ui/state/decide.ts). */
const NEXT = 750;
const focused = (page) => page.evaluate(() => document.activeElement?.textContent);
const chosenAt = (page) =>
  page.evaluate(async () => (await window.harness.app.timeline()).useTimeline.getState().at);
/** Goes to another moment and waits until the line has rested there. */
const look = async (view, at) => {
  await view.page.evaluate(
    async (at) => (await window.harness.app.timeline()).useTimeline.getState().set({ at }),
    at,
  );
  await rested(view);
};

describe("the button", { concurrency: 3 }, () => {
  test("stands beside the one that goes back, quiet, and asks for the branch once", () =>
    inState("ready", { answers: { "branch.at": made() } }, async (view, page) => {
      assert.deepEqual(await part(page).getByRole("button").allInnerTexts(), [
        "Go back to here",
        "New branch from here",
      ]);
      assert.deepEqual(await part(page).locator(".kit-btn-dark").allInnerTexts(), [
        "Go back to here",
      ]);
      // Nothing is written before the press.
      assert.deepEqual(await view.calls("branch.at"), []);
      const at = await chosenAt(page);
      await here(page).dblclick();
      await answer(page).waitFor();
      assert.deepEqual(await sent(view, "branch.at"), [ASKED]);
      // The folder is left alone, and the part stays at the moment.
      assert.deepEqual(await view.calls("revert.apply"), []);
      assert.equal(await chosenAt(page), at);
      assert.equal(await clock(page), THEN);
      assert.ok(await go(page).isEnabled());
      assert.ok(await here(page).isEnabled());
    }));

  test("says that it waits, holds the focus, and neither of both can be pressed", () =>
    inState("ready", { answers: { "branch.at": { never: true } } }, async (view, page) => {
      await here(page).focus();
      await page.keyboard.press("Enter");
      const waits = button(page, "en", "time.branch.busy");
      await waits.waitFor();
      assert.equal(await waits.getAttribute("aria-busy"), "true");
      assert.equal(await waits.getAttribute("aria-disabled"), "true");
      assert.ok(await go(page).isDisabled());
      await pass(page, NEXT);
      await page.keyboard.press("Enter");
      await waits.click({ force: true });
      assert.equal(await focused(page), word("en", "time.branch.busy"));
      assert.equal((await view.calls("branch.at")).length, 1);
      assert.deepEqual(await view.calls("revert.apply"), []);
      assert.equal(await answer(page).count(), 0);
    }));

  test("is off while the folder goes back", () =>
    inState("ready", { answers: { "revert.apply": { never: true } } }, async (view, page) => {
      await go(page).click();
      await settled(view);
      assert.ok(await here(page).isDisabled());
      assert.deepEqual(await view.calls("branch.at"), []);
    }));
});

describe("both buttons are off, with the same sentence", { concurrency: 3 }, () => {
  const isOff = async (view, page, language = "en") => {
    assert.ok(await go(page, language).isDisabled());
    assert.ok(await here(page, language).isDisabled());
    await here(page, language).click({ force: true });
    assert.deepEqual(await view.calls("branch.at"), []);
  };
  for (const language of ["en", "ko"])
    test(`while the host is away: ${language}`, () =>
      inState("away", { language }, async (view, page) => {
        await part(page).getByText(word(language, "time.past.away")).waitFor();
        await isOff(view, page, language);
      }));

  test("when an undo would be refused", () => {
    const why = "src/budget.mjs has a later change that LEMON did not record.";
    return inState("ready", { answers: { "revert.preview": noUndo(why) } }, async (view, page) => {
      await part(page).getByRole("status").getByText(why).waitFor();
      await isOff(view, page);
    });
  });

  test("when the host cannot say what an undo would do", () => {
    const why = "The records of this project cannot be read.";
    const answers = { "revert.preview": refused(why) };
    return inState("ready", { answers }, async (view, page) => {
      await part(page).getByRole("status").getByText(why).waitFor();
      await isOff(view, page);
    });
  });

  test("where nothing changed since", () => {
    const answers = { "changes.list": { result: { files: [], groups: [], totals: {} } } };
    return inState("ready", { answers }, isOff);
  });

  test("until the line has rested at a moment", () =>
    inState("ready", {}, async (view, page) => {
      await page.keyboard.press("ArrowLeft");
      await isOff(view, page);
      await rested(view);
      assert.ok(await here(page).isEnabled());
    }));
});

describe("the branch that was made", { concurrency: 3 }, () => {
  test("has its name in the type of code, the files that differ, and the way to a task", () =>
    inState("made", {}, async (view, page) => {
      assert.equal(await answer(page).locator("code").innerText(), MADE.branch);
      const type = await answer(page)
        .locator("code")
        .evaluate((one) => getComputedStyle(one).fontFamily);
      assert.match(type, /^"?JetBrains Mono/);
      assert.match(
        (await answer(page).innerText()).replace(/\s+/g, " "),
        /^New branch lemon\/\S+ It differs from the folder in 3 files\. The folder is as it was\. Start a task here$/,
      );
      // One primary button at most in the part.
      assert.equal(await part(page).locator(".kit-btn-dark").count(), 1);
    }));

  test("is there again when the person comes back to its moment, and at no other one", () =>
    inState("made", {}, async (view, page) => {
      const at = await chosenAt(page);
      await look(view, at - 120_000);
      assert.equal(await answer(page).count(), 0);
      await look(view, at);
      assert.equal(await answer(page).locator("code").innerText(), MADE.branch);
      assert.equal((await view.calls("branch.at")).length, 1);
    }));

  test("is there again after another tab", () =>
    inState("made", {}, async (view, page) => {
      await button(page, "en", "time.tab.changes").click();
      await part(page).waitFor({ state: "detached" });
      await button(page, "en", "time.tab.time").click();
      await rested(view);
      assert.equal(await answer(page).locator("code").innerText(), MADE.branch);
    }));

  test("comes into view as a whole", () =>
    inState("made", {}, async (view, page) => {
      const column = await page.locator(".tl-right").boundingBox();
      const box = await answer(page).boundingBox();
      assert.ok(box.y >= column.y && box.y + box.height <= column.y + column.height);
    }));

  for (const place of ["bench", "wide", "narrow"])
    test(`has the whole of a long name as a tip: ${place}`, () =>
      inState("long", { place }, async (view, page) => {
        const name = answer(page).locator(".tl-rw-name");
        assert.ok(await name.evaluate((one) => one.scrollWidth > one.clientWidth));
        assert.equal(await name.evaluate((one) => getComputedStyle(one).textOverflow), "ellipsis");
        // The press left the pointer where the name came to stand in a narrow window: it comes anew.
        await page.mouse.move(0, 0);
        await name.hover();
        assert.equal(await page.locator(".ui-tooltip").innerText(), LONG);
      }));

  test("goes, with the moment, when the folder is brought back after all", () =>
    inState("made", {}, async (view, page) => {
      await pass(page, NEXT);
      await go(page).click();
      await settled(view);
      assert.deepEqual(await sent(view, "revert.apply"), [
        { workspace: HERE, preview: "undo-1", digest: "d-1", retire: [] },
      ]);
      assert.equal(await chosenAt(page), null);
    }));
});

describe("over the large timeline the part covers no time", { concurrency: 3 }, () => {
  /** Where the part ends, and where the first of the hours stands. */
  const placesOf = (page) =>
    page.evaluate(() => {
      const hours = [...document.querySelectorAll(".tl-wide-board *")].filter(
        (one) => one.children.length === 0 && /^\d\d:\d\d$/.test(one.textContent.trim()),
      );
      return {
        foot: document.querySelector(".tl-wide-then").getBoundingClientRect().bottom,
        hours: Math.min(...hours.map((one) => one.getBoundingClientRect().top)),
      };
    });
  for (const language of ["en", "ko"])
    for (const state of ["ready", "made", "refused"])
      test(`${state}, ${language}`, () =>
        inState(state, { place: "wide", language }, async (_, page) => {
          const { foot, hours } = await placesOf(page);
          assert.ok(Number.isFinite(hours));
          assert.ok(foot <= hours, `the part ends at ${foot}, the hours stand at ${hours}`);
        }));
});

describe("a refusal", { concurrency: 3 }, () => {
  const LATE = "git did not answer in time. No branch was made.";
  test("stands there in the words of the host, and the next press asks again", () =>
    inState("ready", { answers: { "branch.at": refused(LATE) } }, async (view, page) => {
      await here(page).click();
      const why = part(page).getByRole("status").getByText(LATE);
      await why.waitFor();
      assert.equal(await answer(page).count(), 0);
      assert.equal(await clock(page), THEN);
      await settled(view);
      // What an undo would do by now is what the next press names.
      const [before, again] = (await view.calls("revert.preview")).slice(-2);
      assert.deepEqual(again, before);
      await view.answer("branch.at", made());
      await pass(page, NEXT);
      await here(page).click();
      await answer(page).waitFor();
      assert.equal(await why.count(), 0);
      const changes = (await view.calls("branch.at")).map(({ change }) => change);
      assert.equal(new Set(changes).size, 2);
    }));

  test("goes out again as the same change when the answer was lost", () => {
    const lost = { error: { kind: "internal", message: "The connection is closed.", code: null } };
    return inState("ready", { answers: { "branch.at": lost } }, async (view, page) => {
      await here(page).click();
      await part(page).getByText("The connection is closed.").waitFor();
      await view.answer("branch.at", made());
      await pass(page, NEXT);
      await here(page).click();
      await answer(page).waitFor();
      const [first, second] = await view.calls("branch.at");
      assert.deepEqual(second, first);
    });
  });

  for (const [language, said] of [
    ["en", /^main or lemon\/x changed since the preview\. Preview again\.$/],
    ["ko", /^미리 본 뒤에 main 브랜치나 lemon\/x 브랜치가 바뀌었습니다\. 다시 미리 보세요\.$/],
  ])
    test(`that has a code is said in the language of the window: ${language}`, () => {
      const args = { branch: "main", into: "lemon/x" };
      const error = { kind: "stale", message: "moved", code: "branch.refused.moved", args };
      return inState(
        "ready",
        { language, answers: { "branch.at": { error } } },
        async (_, page) => {
          await here(page, language).click();
          const why = part(page).getByRole("status");
          await why.waitFor();
          assert.match(await why.innerText(), said);
        },
      );
    });

  test("of the undo gives way to what came of the branch", () => {
    const answers = { "revert.apply": refused("A file is open."), "branch.at": made() };
    return inState("ready", { answers }, async (view, page) => {
      await go(page).click();
      await part(page).getByText("A file is open.").waitFor();
      await pass(page, NEXT);
      await here(page).click();
      await answer(page).waitFor();
      assert.equal(await part(page).getByText("A file is open.").count(), 0);
    });
  });
});

describe("a task that begins there", { concurrency: 3 }, () => {
  const field = (page) => page.getByRole("textbox", { name: "What should change?" });
  const start = { "coderun.start": { result: { id: "run-new" } } };

  test("says where it begins and sends the branch, and the moment stays", () =>
    inState("task", { answers: start }, async (view, page) => {
      const at = await chosenAt(page);
      const row = dialog(page).locator(".ui-facts > div", { hasText: "Starts at" });
      assert.equal(await row.locator("code").innerText(), MADE.branch);
      await field(page).fill("Try the other order of the dates");
      await pass(page, NEXT);
      await page.getByRole("button", { name: "Start", exact: true }).click();
      await dialog(page).waitFor({ state: "detached" });
      assert.deepEqual(await sent(view, "coderun.start"), [
        {
          ...{ workspace: HERE, task: "Try the other order of the dates", base: MADE.branch },
          ...{ title: "Try the other order of the dates", agents: [{ tool: "claude-code" }] },
        },
      ]);
      await page.getByRole("status").filter({ hasText: "Work started" }).waitFor();
      assert.equal(await chosenAt(page), at);
      assert.equal(await answer(page).locator("code").innerText(), MADE.branch);
      // The next one from the menu begins at the folder again.
      await page.keyboard.press("Control+n");
      await dialog(page).waitFor();
      assert.equal(await dialog(page).getByText("Starts at").count(), 0);
    }));

  test("is not offered while the host is away", () =>
    inState("made", {}, async (view, page) => {
      await view.send({ type: "host", host: { state: "away" } });
      await part(page).getByText(word("en", "time.past.away")).waitFor();
      assert.ok(await task(page).isDisabled());
      assert.equal(await answer(page).locator("code").innerText(), MADE.branch);
    }));
});

test("with the keys alone: the branch, its task, and Escape one thing at a time", () =>
  inState("ready", { answers: { "branch.at": made() } }, async (view, page) => {
    await go(page).focus();
    await page.keyboard.press("Tab");
    assert.equal(await focused(page), "New branch from here");
    await page.keyboard.press("Space");
    await answer(page).waitFor();
    // The space bar pressed the button, and did not let the line run.
    assert.equal(await clock(page), THEN);
    assert.equal(await focused(page), "New branch from here");
    await page.keyboard.press("Tab");
    assert.equal(await focused(page), "Start a task here");
    await page.keyboard.press("Enter");
    await dialog(page).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.localName), "textarea");
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "detached" });
    // The dialog gives the focus back in the moment after it is gone.
    await page.waitForFunction(() => document.activeElement !== document.body);
    assert.equal(await focused(page), "Start a task here");
    assert.equal(await clock(page), THEN);
    await page.keyboard.press("Escape");
    await settled(view);
    assert.equal(await chosenAt(page), null);
  }));

/** Writes down every text that the live regions get from now on. */
const listen = (page) =>
  page.evaluate(() => {
    window.heard = [];
    const last = new Map();
    const hear = () => {
      for (const one of document.querySelectorAll("[aria-live], [role=alert], [role=status]")) {
        const text = one.textContent.trim();
        if (last.get(one) === text) continue;
        last.set(one, text);
        if (text !== "") window.heard.push(text);
      }
    };
    hear();
    window.heard = [];
    new MutationObserver(hear).observe(document.body, {
      ...{ subtree: true, childList: true, characterData: true },
    });
  });
const SAID = {
  en: `Made the branch ${MADE.branch}. It differs from the folder in 3 files. The folder is as it was.`,
  ko: `${MADE.branch} 브랜치를 만들었습니다. 파일 3개가 폴더와 다릅니다. 폴더는 그대로입니다.`,
};
describe("a screen reader is told once", { concurrency: 3 }, () => {
  for (const language of ["en", "ko"])
    test(`of the branch: ${language}`, () =>
      inState("ready", { language, answers: { "branch.at": made() } }, async (_, page) => {
        await listen(page);
        await here(page, language).click();
        await answer(page).waitFor();
        await pass(page, 1500);
        assert.deepEqual(await page.evaluate(() => window.heard), [SAID[language]]);
      }));

  test("of a refusal", () =>
    inState(
      "ready",
      { answers: { "branch.at": refused("The disk is full.") } },
      async (_, page) => {
        await listen(page);
        await here(page).click();
        await part(page).getByText("The disk is full.").waitFor();
        await pass(page, 1500);
        assert.deepEqual(await page.evaluate(() => window.heard), ["The disk is full."]);
      },
    ));
});
