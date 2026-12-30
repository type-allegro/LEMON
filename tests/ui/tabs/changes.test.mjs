// The tab of the changes (docs/canvas-timeline.md, docs/desktop.md 12.7 and 12.8): what it draws, what
// undoing a set does, and that nothing is undone without the person, twice, or in the past.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { chosen, goAway, lookAt, openTab, settled } from "./open.ts";
import { askOf, BACK, MORE, OTHER, PROJECT, REFUSED, UNDONE } from "./scenes.ts";

const APPLY = "revert.apply";
const PREVIEW = "revert.preview";
/** A press right after another one is taken for the same. */
const PRESS_MS = 750;

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const inTab = async (options, run) => {
  const view = await openTab(harness, { scene: "pro-changes", tab: "changes", ...options });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const undo = (page) => page.locator(".tl-undo");
const toast = (page) => page.locator(".tl-toast");
const bars = (page) => page.locator(".tl-bar");
const labels = (page) => bars(page).evaluateAll((all) => all.map((one) => one.ariaLabel));
const choose = async (view, when) => {
  await view.page.locator(`.tl-bar[aria-label^="${when} "]`).click();
  await settled(view);
};
const isUp = (values) => values.every((value, i) => i === 0 || values[i - 1] <= value);

describe("the changes of the day", { concurrency: 4 }, () => {
  test("stand in the order of their time, each file in a row of its set", () =>
    inTab({ scene: "pro-apply" }, async (view, page) => {
      const names = await labels(page);
      assert.ok(names.length > 5);
      assert.ok(isUp(names.map((name) => name.slice(0, 5))), names.join(" | "));
      const sets = await page.evaluate(
        async (project) =>
          (await window.madeHost("app.changes", { project, since: 0 })).result.sets,
        PROJECT,
      );
      const rows = await page.locator(".tl-file").count();
      assert.equal(
        rows,
        sets.reduce((all, { files }) => all + files.length, 0),
      );
      // Two sets changed the same file, and it stands in both.
      const files = await page.locator(".tl-file").allInnerTexts();
      assert.ok(new Set(files).size < files.length);
    }));

  test("the newest is open first, and a press opens another one with its code", () =>
    inTab({}, async (view, page) => {
      // The scene has the set the reference shows. Without a choice of the person:
      await chosen(view, { change: null });
      await settled(view);
      const names = await labels(page);
      const pressed = () =>
        bars(page).evaluateAll((all) => all.findIndex((one) => one.ariaPressed === "true"));
      assert.equal(await pressed(), names.length - 1);
      const [first] = names;
      await choose(view, first.slice(0, 5));
      assert.equal(await pressed(), 0);
      const { change } = await chosen(view);
      assert.equal(typeof change, "string");
      // The lines are asked for in the scope of the set.
      const [asked] = (await view.calls("changes.file")).slice(-1);
      assert.equal(asked.scope.task, change);
      assert.equal(typeof asked.scope.since, "number");
      assert.ok(
        (await page.locator(".tl-code .kit-code-line, .tl-code [class*=line]").count()) > 0,
      );
      assert.ok((await undo(page).locator("h3").innerText()).includes(first.slice(0, 5)));
    }));

  test("what the host knows of them later is drawn too", () =>
    inTab({}, async (view, page) => {
      const before = await view.calls("app.changes");
      const edit = await page.evaluate(async (project) => {
        const params = { project, limit: 5000 };
        const { events } = (await window.madeHost("app.events", params)).result;
        return events.findLast(({ kind }) => kind === "edit");
      }, PROJECT);
      await view.happen([{ ...edit, id: 90_001 }]);
      await page.waitForFunction(
        (count) =>
          window.harness.log.filter(({ method }) => method === "app.changes").length > count,
        before.length,
      );
    }));

  test("a day without a change says so", () =>
    inTab(
      { answers: { "app.changes": { result: { sets: [], files: [] } } } },
      async (view, page) => {
        assert.equal(await bars(page).count(), 0);
        assert.equal(await page.locator(".tl-nothing").count(), 1);
        assert.equal(await undo(page).count(), 0);
      },
    ));

  test("a host that cannot tell them says why, and is asked again", () =>
    inTab(
      { answers: { "app.changes": { error: { message: "The record is locked." } } } },
      async (view, page) => {
        const before = (await view.calls("app.changes")).length;
        await page.locator(".tl-nothing").getByRole("button").click();
        await settled(view);
        assert.ok((await view.calls("app.changes")).length > before);
      },
    ));

  test("a narrow window has them as a list, the newest first", () =>
    inTab({ size: { width: 420, height: 900 } }, async (view, page) => {
      assert.equal(await bars(page).count(), 0);
      const times = await page.locator(".tl-set em").allInnerTexts();
      assert.ok(isUp(times.toReversed()), times.join(" "));
      await page.locator(".tl-set").last().click();
      await settled(view);
      assert.ok((await undo(page).locator("h3").innerText()).includes(times.at(-1)));
    }));
});

describe("an undo", { concurrency: 4 }, () => {
  test("says first what it does, and asks the host once for two presses", () =>
    inTab({ answers: UNDONE }, async (view, page) => {
      await choose(view, "14:23");
      const [asked] = (await view.calls(PREVIEW)).slice(-1);
      const { change } = await chosen(view);
      assert.equal(asked.workspace, PROJECT);
      assert.equal(asked.target.scope.task, change);
      assert.equal((await view.calls(APPLY)).length, 0);
      await button(page, "Undo only this change").dblclick();
      await toast(page).waitFor();
      const sent = await view.calls(APPLY);
      assert.equal(sent.length, 1);
      assert.deepEqual([sent[0].preview, sent[0].digest], ["undo-1", "d-1"]);
      assert.equal(typeof sent[0].change, "string");
    }));

  test("can be taken back from the toast, which goes by itself", () =>
    inTab({ answers: UNDONE }, async (view, page) => {
      await choose(view, "14:23");
      await button(page, "Undo only this change").click();
      const again = toast(page).getByRole("button");
      await again.waitFor();
      const back = (await view.calls(PREVIEW)).filter(({ target }) => target.kind === "episode");
      assert.deepEqual(back[0].target, BACK);
      await page.waitForTimeout(PRESS_MS);
      await again.click();
      await page.waitForFunction(
        () => window.harness.log.filter(({ method }) => method === "revert.apply").length === 2,
      );
      await toast(page).waitFor({ state: "detached" });
    }));

  test("that the host does not take back has no button for it", () =>
    inTab({ answers: UNDONE }, async (view, page) => {
      await choose(view, "14:23");
      const { result } = REFUSED;
      await view.answer(askOf(BACK), { result: { ...result, ways: [], files: [] } });
      await button(page, "Undo only this change").click();
      await toast(page).waitFor();
      await settled(view);
      assert.equal(await toast(page).count(), 1);
      assert.equal(await toast(page).getByRole("button").count(), 0);
    }));

  test("tells what it does besides, and keeps the assumption the person wants to keep", () =>
    inTab({ answers: { ...UNDONE, [PREVIEW]: MORE } }, async (view, page) => {
      await choose(view, "14:23");
      const text = await undo(page).innerText();
      for (const part of [
        "2 files",
        "new.mjs",
        "node_modules stays as it is",
        "2 agents still work",
      ])
        assert.ok(text.includes(part), `${part}: ${text}`);
      const box = undo(page).getByRole("checkbox");
      assert.ok(await box.isChecked());
      await button(page, "Undo only this change").click();
      await toast(page).waitFor();
      assert.deepEqual((await view.calls(APPLY))[0].retire, [8]);
      await page.waitForTimeout(PRESS_MS);
      await box.uncheck();
      await button(page, "Undo only this change").click();
      await page.waitForFunction(
        () => window.harness.log.filter(({ method }) => method === "revert.apply").length === 2,
      );
      assert.deepEqual((await view.calls(APPLY))[1].retire, []);
    }));

  test("that is refused says who changed it later, and the ways on", () =>
    inTab({ answers: { [PREVIEW]: REFUSED } }, async (view, page) => {
      await choose(view, "14:23");
      const text = await undo(page).innerText();
      for (const part of ["Codex changed the same lines later", "Codex, 14:31", "Leaves line 9."])
        assert.ok(text.includes(part), part);
      assert.equal(await button(page, "Undo only this change").count(), 0);
      const before = (await view.calls(PREVIEW)).length;
      await button(page, "Preview again").click();
      await settled(view);
      assert.ok((await view.calls(PREVIEW)).length > before);
      await button(page, "Only the other lines").click();
      await settled(view);
      const [asked] = (await view.calls(PREVIEW)).slice(-1);
      assert.deepEqual(asked.target, OTHER);
      assert.equal((await view.calls(APPLY)).length, 0);
    }));

  test("that the host refuses when it is pressed changes nothing and says why", () =>
    inTab(
      { answers: { [APPLY]: { error: { message: "The files changed since." } } } },
      async (view, page) => {
        await choose(view, "14:23");
        await button(page, "Undo only this change").click();
        await undo(page).getByRole("alert").waitFor();
        assert.ok((await undo(page).getByRole("alert").innerText()).includes("changed since"));
        assert.equal(await toast(page).count(), 0);
        // What is true now is asked for.
        const calls = (await view.log()).map(({ method }) => method);
        assert.ok(calls.lastIndexOf(PREVIEW) > calls.lastIndexOf(APPLY));
      },
    ));

  test("is not there for the person's own edits, which are left alone", () =>
    inTab({}, async (view, page) => {
      assert.ok((await undo(page).innerText()).includes("Your own 11:15 edit is not touched."));
      await choose(view, "11:15");
      assert.equal(await button(page, "Undo only this change").count(), 0);
      const asked = await view.calls(PREVIEW);
      assert.ok(asked.every(({ target }) => target.scope.task !== "own"));
    }));
});

describe("telling the agent of an undo", { concurrency: 4 }, () => {
  const SENT = { "session.send": { result: { event: null } } };
  /** All of it is refused, and the lines nobody else changed can be undone. */
  const PART = { [PREVIEW]: REFUSED, [askOf(OTHER)]: UNDONE[askOf(BACK)] };
  /** The host has the set of 14:23 as undone, as it does after the press. */
  const undone = async (view, page) => {
    const asked = { project: PROJECT, since: 0 };
    const told = await page.evaluate(
      async (asked) => (await window.madeHost("app.changes", asked)).result,
      asked,
    );
    const { change } = await chosen(view);
    const sets = told.sets.map((set) =>
      set.task === change && set.run === null ? { ...set, reverted: true } : set,
    );
    await view.answer("app.changes", { result: { ...told, sets } });
    return change;
  };
  /** Undoes the set of 14:23, whose agent is Codex. */
  const undoIt = async (view, page) => {
    await choose(view, "14:23");
    await undone(view, page);
    await button(page, "Undo only this change").click();
    const edit = await page.evaluate(async (project) => {
      const { events } = (await window.madeHost("app.events", { project, limit: 5000 })).result;
      return events.findLast(({ kind }) => kind === "edit");
    }, PROJECT);
    await view.happen([{ ...edit, id: 90_001 }]);
    await undo(page)
      .getByRole("heading", { name: /undone at|14:23 / })
      .waitFor();
    await settled(view);
    await page.waitForTimeout(PRESS_MS);
  };

  test("has no button before it, and none that copies", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:23");
      assert.deepEqual(await undo(page).getByRole("button").allInnerTexts(), [
        "Undo only this change",
      ]);
      await choose(view, "11:15");
      assert.equal(await undo(page).getByRole("button").count(), 0);
    }));

  test("sends the sentence once through the host, and copies nothing", () =>
    inTab({ answers: { ...UNDONE, ...SENT } }, async (view, page) => {
      await undoIt(view, page);
      const bar = (await labels(page)).find((label) => label.startsWith("14:23"));
      await button(page, "Tell Codex").dblclick();
      await page.locator(".tl-toast", { hasText: "Told Codex" }).waitFor();
      const sent = await view.calls("session.send");
      assert.equal(sent.length, 1);
      assert.equal(sent[0].session, 2);
      assert.match(sent[0].text, /^I undid the change “.+”\. Read its files again/);
      const [, name] = /“(.+)”/.exec(sent[0].text);
      assert.ok(bar.includes(name), `${name}: ${bar}`);
      assert.equal(await button(page, "Tell Codex").count(), 0);
      assert.deepEqual(await view.acts("copy"), []);
    }));

  test("says what the host refused, and can be tried again", () =>
    inTab(
      {
        answers: {
          ...UNDONE,
          "session.send": { error: { message: "The conversation does not answer." } },
        },
      },
      async (view, page) => {
        await undoIt(view, page);
        await button(page, "Tell Codex").click();
        const alert = undo(page).getByRole("alert");
        await alert.waitFor();
        assert.match(await alert.innerText(), /does not answer/);
        await view.answer("session.send", SENT["session.send"]);
        await page.waitForTimeout(PRESS_MS);
        await button(page, "Tell Codex").click();
        await page.locator(".tl-toast", { hasText: "Told Codex" }).waitFor();
        assert.equal((await view.calls("session.send")).length, 2);
        assert.equal(await alert.count(), 0);
      },
    ));

  test("says why where nothing takes a message, and has no button then", () =>
    inTab(
      {
        answers: { ...UNDONE, ...SENT },
        change: ({ state }) =>
          state.calls.forEach((call) => {
            const text = "Codex was started without its hooks.";
            const why = { code: "x", args: {}, text };
            call.reach = { by: "none", send: "never", why, hold: null };
          }),
      },
      async (view, page) => {
        await undoIt(view, page);
        assert.match(await undo(page).innerText(), /Codex was started without its hooks\./);
        assert.equal(await undo(page).getByRole("button", { name: /^Tell/ }).count(), 0);
        assert.deepEqual(await view.calls("session.send"), []);
      },
    ));

  test("tells of a part when only the other lines were undone", () =>
    inTab({ answers: { ...UNDONE, ...SENT, ...PART } }, async (view, page) => {
      await choose(view, "14:23");
      await button(page, "Only the other lines").click();
      await settled(view);
      await undo(page).getByRole("button", { name: /^Undo/ }).click();
      await button(page, "Tell Codex").waitFor();
      await page.waitForTimeout(PRESS_MS);
      await button(page, "Tell Codex").click();
      await page.locator(".tl-toast", { hasText: "Told Codex" }).waitFor();
      const [sent] = await view.calls("session.send");
      assert.match(sent.text, /^I undid a part of the change “/);
    }));
});

describe("an earlier moment", { concurrency: 4 }, () => {
  test("has the sets of then, and nothing can be undone", () =>
    inTab({}, async (view, page) => {
      const at = time(36);
      const all = await labels(page);
      await lookAt(view, at);
      const [asked] = (await view.calls("app.changes")).slice(-1);
      // The last change by then: what came after it and before that moment changed no file.
      assert.ok(asked.until <= at && asked.until > at - 60_000);
      const then = await labels(page);
      assert.ok(then.length > 0 && then.length < all.length);
      assert.deepEqual(
        then.map((label) => label.slice(0, 5)).filter((when) => when > "14:26"),
        [],
      );
      const before = (await view.calls(PREVIEW)).length;
      await choose(view, then.at(-1).slice(0, 5));
      const [read] = (await view.calls("changes.file")).slice(-1);
      assert.equal(read.scope.until, asked.until);
      assert.equal(await button(page, "Undo only this change").count(), 0);
      assert.equal((await view.calls(PREVIEW)).length, before);
      await page.locator(".tl-rewound button").click();
      assert.equal((await chosen(view)).at, null);
      await button(page, "Undo only this change").waitFor();
    }));
});

describe("applying to main", { concurrency: 4 }, () => {
  test("has its button while it waits, and only then", async () => {
    await inTab({}, async (view, page) =>
      assert.equal(await button(page, "Apply to main").count(), 0),
    );
    await inTab({ scene: "pro-apply" }, async (view, page) => {
      await button(page, "Apply to main").click();
      const { page: open, tab } = await chosen(view);
      assert.deepEqual([open, tab], ["apply", "changes"]);
      await chosen(view, { page: null });
      await lookAt(view, time(36));
      assert.equal(await button(page, "Apply to main").count(), 0);
    });
  });
});

test("while the host is away what it told stays, and nothing can be undone", () =>
  inTab({ answers: UNDONE }, async (view, page) => {
    await choose(view, "14:23");
    const names = await labels(page);
    await goAway(view);
    await settled(view);
    assert.deepEqual(await labels(page), names);
    assert.ok(await button(page, "Undo only this change").isDisabled());
    await button(page, "Undo only this change").click({ force: true });
    assert.equal((await view.calls(APPLY)).length, 0);
    assert.equal(await toast(page).count(), 0);
  }));
