// The panel at the right of the workbench: the requests with what was finished today, and the
// properties of a file (docs/desktop.md sections 12.4, 14.8 and 15.4).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { at } from "../drafts.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { answerOf } from "../start/window.mjs";
import { dayOf } from "./day.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the workbench, runs the test, and expects no error and no request to the outside. */
const inPro = async (address, options, run) => {
  const view = await harness.open({ address: `pro:${address}`, ...options });
  try {
    await run(view, view.page.locator(".pro-panel-side"));
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
/** Opens the properties of a file. */
const ofFile = (address, path, options, run) =>
  inPro(address, options, async (view, side) => {
    await view.pro("selectFile", path);
    await side.getByRole("button", { name: /Open in editor|편집기로 열기/ }).waitFor();
    await run(view, side);
  });

/** Asks until the answer is this, or fails with the last one. */
const until = async (ask, wanted) => {
  let got;
  for (let tries = 0; tries < 80; tries++) {
    got = await ask();
    if (JSON.stringify(got) === JSON.stringify(wanted)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(got, wanted);
};
/** The rows of a list, each with its parts. */
const rowsOf = (side, title) => () =>
  side
    .getByRole("list", { name: title, exact: true })
    .locator("> li")
    .evaluateAll((all) => all.map((one) => one.innerText.replace(/\s+/g, " ").trim()));
const titlesOf = (side) => () => side.locator(".ui-section h2, .ui-section h3").allInnerTexts();
const EXPENSES = "w-expense-cli";
const sample = dayOf(EXPENSES, "en", "ask")[0].event;
const event = (change) => ({ ...sample, step: null, prompt: null, ...change });
const changed = (id, minute, path, more = {}) =>
  event({
    ...{ id, at: at(minute), until: at(minute), kind: "edit", ok: true, call: null },
    ...{ actor: "person", files: [path], created: [], deleted: [], ...more },
  });

describe("the requests of every project", { concurrency: 4 }, () => {
  const inShop = (sample) => {
    for (const one of sample.state.requests) one.project = "w-shop-web";
  };

  test("stand in the panel, and the tab and the bar count them", () =>
    inPro("ask", { change: inShop }, async (view, side) => {
      await until(
        () => side.locator(".asks-project .ui-cut").allInnerTexts(),
        ["shop-web", "shop-web"],
      );
      const tab = side.getByRole("tab", { name: /^Requests/ });
      assert.match(await tab.innerText(), /2/);
      assert.equal(await view.page.locator(".status").getByText("Requests 2").count(), 1);
    }));

  test("a result of another project is applied on its card: the dialog is of the one on screen", () =>
    inPro("apply", { change: inShop }, async (view, side) => {
      await side.getByRole("button", { name: "Apply 3 files" }).waitFor();
      assert.equal(await side.getByRole("button", { name: /Look|See/ }).count(), 0);
      assert.equal(await view.page.getByRole("dialog").count(), 0);
    }));
});

/** One request, and then it was answered in the agent (section 7.13). */
const oneEnds = async (view) => {
  const [asked] = await view.page.evaluate(() => window.harness.sample.state.requests);
  await view.put({ requests: [asked] });
  await view.page.locator(`.asks-card[data-request="${asked.id}"]`).waitFor();
  const how = { how: "allowed", by: "terminal", text: { code: "x", args: {}, text: "Allowed" } };
  await view.put({
    requests: [{ ...asked, state: "ended", can: [], ended: { at: asked.at, ...how } }],
  });
};

describe("what was finished today", { concurrency: 4 }, () => {
  test("is a list, the newest first, when nothing waits", () =>
    inPro("calm", {}, async (view, side) => {
      await side.getByText("Nothing to answer").waitFor();
      await until(rowsOf(side, "Finished today"), [
        "CSV import dates 53/53",
        "Category totals report 2 failed",
        "Add --json to list 52/52",
        "Rename money helpers no checks",
      ]);
    }));

  test("says of a task whose checks ran without a told end that it is not known", () =>
    inPro("calm", {}, async (view, side) => {
      await side.getByText("Rename money helpers").first().waitFor();
      const [step, call] = ["rename", "claude-code/rename"];
      const ran = {
        step,
        call,
        kind: "check",
        ok: null,
        tests: null,
        files: [],
        actor: "claude-code",
      };
      await view.happen([event({ ...ran, id: 901, at: at(560), until: at(561) })]);
      await until(
        async () => (await rowsOf(side, "Finished today")()).filter((row) => /^Rename/.test(row)),
        ["Rename money helpers result unknown"],
      );
    }));

  test("is a list too while a request that ended says how", () =>
    inPro("ask", {}, async (view, side) => {
      await oneEnds(view);
      await side.getByText("Nothing to answer").waitFor();
      await side.getByText("Install date-fns?").waitFor();
      const rows = await rowsOf(side, "Finished today")();
      assert.ok(rows.length > 0, "the list is open");
      const places = await side.evaluate((panel) =>
        [".ui-none", ".asks", ".ui-section"].map((one) => {
          const { top, bottom } = panel.querySelector(one).getBoundingClientRect();
          return [top, bottom];
        }),
      );
      // One below the other, without a free half of the panel between them.
      assert.ok(
        places[0][1] <= places[1][0] + 1 && places[1][1] <= places[2][0] + 1,
        String(places),
      );
      assert.ok(places[2][0] - places[1][1] < 40, String(places));
    }));

  test("is one closed row while something waits, and opens", () =>
    inPro("ask", {}, async (view, side) => {
      const row = side.getByRole("button", { name: "Finished today 3" });
      await row.waitFor();
      assert.equal(await row.getAttribute("aria-expanded"), "false");
      assert.equal(await side.getByRole("list", { name: "Finished today" }).count(), 0);
      await row.press("Enter");
      await until(async () => (await rowsOf(side, "Finished today")()).length, 3);
    }));

  test("is not there on a day without any", () =>
    inPro("first", { language: "ko" }, async (_view, side) => {
      await side.getByText("답할 요청이 없습니다").waitFor();
      assert.equal(await side.getByText("오늘 끝남").count(), 0);
    }));

  test("a row selects its task, and the focus goes to the tab of the properties", () =>
    inPro("calm", {}, async (view, side) => {
      const row = side.getByRole("button", { name: /Add --json to list/ });
      await row.focus();
      await row.press("Enter");
      const tab = view.page.getByRole("tab", { name: "Properties" });
      await until(() => tab.getAttribute("aria-selected"), "true");
      await until(() => tab.evaluate((one) => one === document.activeElement), true);
    }));

  test("is not drawn again by an event that says nothing new of it", () =>
    inPro("calm", {}, async (view, side) => {
      const list = side.getByRole("list", { name: "Finished today" });
      await list.waitFor();
      await list.evaluate((one) => {
        window.changed = new Set();
        new MutationObserver((all) =>
          all.forEach(({ target }) => {
            const row = (target.nodeType === 1 ? target : target.parentElement).closest("li");
            window.changed.add(row?.textContent ?? "the list");
          }),
        ).observe(one, { subtree: true, childList: true, characterData: true, attributes: true });
      });
      await view.happen([changed(900, 870.5, "src/budget.mjs")]);
      await until(async () => (await view.calls("app.events")).length, 2);
      assert.deepEqual(await view.page.evaluate(() => [...window.changed]), []);
    }));
});

describe("the properties of a file", { concurrency: 4 }, () => {
  test("say who uses it, its functions, checks, decisions and changes", () =>
    ofFile("reach", "src/io/store.mjs", {}, async (_view, side) => {
      await until(titlesOf(side), ["Used by", "Functions", "Checks", "Decided", "Changed by"]);
      assert.deepEqual(await rowsOf(side, "Used by")(), ["Directly 5", "Indirectly 2"]);
      assert.deepEqual(await rowsOf(side, "Functions")(), [
        ...["readMonth() 3", "append() 2", "readLimits() 1"],
      ]);
      const [first] = await rowsOf(side, "Checks")();
      assert.equal(first, "Passed store.test.mjs 14:33");
      assert.deepEqual(await rowsOf(side, "Changed by")(), [
        "Speed up report for 5 years +9 −3 14:22",
      ]);
      assert.equal(await side.getByRole("button", { name: /checks/i }).count(), 0);
    }));

  test("draw the marks in what an agent decided about it", () => {
    const { decisions, ...rest } = answerOf("pro:reach", "journal.decisions");
    const marked = decisions.map((one) => ({ ...one, value: "Keeps `spent` in cents" }));
    const answers = { "journal.decisions": { result: { ...rest, decisions: marked } } };
    return ofFile("reach", "src/io/store.mjs", { answers }, async (_view, side) => {
      const decided = side
        .getByRole("list", { name: "Decided", exact: true })
        .locator("> li")
        .first();
      assert.match(await decided.innerText(), /^Keeps spent in cents/);
      assert.equal(await decided.locator("code").innerText(), "spent");
    });
  });

  test("show on the map who uses it", () =>
    ofFile("calm", "src/io/store.mjs", {}, async (view, side) => {
      await side.getByRole("button", { name: /^Directly/ }).click();
      await until(
        () => view.page.getByRole("tab", { name: "Map" }).first().getAttribute("aria-selected"),
        "true",
      );
      await side.getByText("store.mjs").first().waitFor();
    }));

  test("begin with what failed, what the test said and what changed since", () =>
    ofFile("checks", "src/report/totals.mjs", {}, async (_view, side) => {
      await side.getByText("expected 1240").waitFor();
      const titles = await titlesOf(side)();
      assert.deepEqual(titles.slice(0, 2), ["Checks", "Changed after the last checks"]);
      const [failed, said] = await rowsOf(side, "Checks")();
      assert.equal(failed, "Failed totals.test.mjs 14:33");
      assert.equal(said, "Totals of March expected 1240 received 1190");
      assert.deepEqual(await rowsOf(side, "Changed after the last checks")(), ["list.mjs 14:34"]);
    }));

  test("run the checks again, and stop them while they run", () => {
    const answers = {
      "check.run": { result: { event: 900 } },
      "check.stop": { result: {} },
    };
    return ofFile("checks", "src/report/totals.mjs", { answers }, async (view, side) => {
      await side.getByRole("button", { name: "Run its checks" }).click();
      await until(async () => (await view.calls("check.run")).length, 1);
      const [asked] = await view.calls("check.run");
      assert.equal(asked.path, "src/report/totals.mjs");
      const running = { kind: "check", until: null, ok: null, files: [], tests: null };
      await view.happen([changed(900, 875, "", running)]);
      await side.getByRole("button", { name: /^Stop/ }).click();
      await until(async () => (await view.calls("check.stop"))[0]?.event, 900);
    });
  });

  test("open the file in the editor", () =>
    ofFile("ask", "src/io/store.mjs", {}, async (view, side) => {
      await side.getByRole("button", { name: "Open in editor" }).click();
      const [opened] = await view.acts("edit");
      assert.equal(opened.path, "src/io/store.mjs");
    }));

  test("open what a task changed in it", () =>
    ofFile("calm", "src/io/store.mjs", {}, async (view, side) => {
      await side.getByRole("button", { name: /Speed up report/ }).click();
      await until(
        () =>
          view.page
            .getByRole("tab", { name: /^Changes/ })
            .first()
            .getAttribute("aria-selected"),
        "true",
      );
    }));

  test("show five of a long list, and the rest on request", () => {
    const tests = Array.from({ length: 9 }, (_, i) => ({
      path: `test/t${i}.test.mjs`,
      covers: { code: "flow.impact.covers.reaches", args: { path: "x", count: 1 }, text: "" },
      result: { code: "flow.impact.result.passed", args: { time: at(860) }, text: "" },
    }));
    const impact = {
      ...{ level: "file", start: { path: "src/io/store.mjs", symbol: null }, chain: [] },
      ...{ files: [], modules: [], tests, decisions: [], decisionDetails: [], episodes: [] },
      ...{ changedBy: [], entries: [], commands: [], inferences: [], run: [], notReached: [] },
      depth: 8,
    };
    const answers = { "flow.impact": { result: impact } };
    return ofFile("calm", "src/io/store.mjs", { answers }, async (_view, side) => {
      const rows = rowsOf(side, "Checks");
      await until(async () => (await rows()).length, 6);
      assert.equal((await rows()).at(-1), "4 more");
      await side.getByRole("button", { name: "4 more" }).click();
      await until(async () => (await rows()).length, 10);
      await side.getByRole("button", { name: "Show fewer" }).click();
      await until(async () => (await rows()).length, 6);
    });
  });

  test("say that the file is gone, and still who changed it", () =>
    inPro("calm", {}, async (view, side) => {
      const gone = { deleted: ["src/gone.mjs"] };
      await view.happen([changed(900, 870.5, "src/gone.mjs", gone)]);
      await view.pro("selectFile", "src/gone.mjs");
      await side.getByText("This file was deleted.").waitFor();
      assert.equal(await side.getByRole("button", { name: "Open in editor" }).count(), 0);
      await view.pro("selectFile", "src/never.mjs");
      await side.getByText("LEMON does not find this file in the project.").waitFor();
    }));

  test("have one sentence with nothing selected", () =>
    inPro("calm", {}, async (view, side) => {
      await view.page.getByRole("tab", { name: "Properties" }).click();
      await side.getByText("Select a file, a task or a decision to see its properties.").waitFor();
    }));

  test("keep what they show while the host is away, and run nothing", () =>
    ofFile("checks", "src/report/totals.mjs", {}, async (view, side) => {
      const button = side.getByRole("button", { name: "Run its checks" });
      await button.waitFor();
      await view.send({ type: "host", host: { state: "away" } });
      await until(() => button.isDisabled(), true);
      await side.getByText("expected 1240").waitFor();
    }));
});

describe("measured", { concurrency: 4 }, () => {
  const FILES = { reach: "src/io/store.mjs", checks: "src/report/totals.mjs" };
  for (const [address, language, theme, size] of [
    ["calm", "en", "light"],
    ["ask", "ko", "dark"],
    ["reach", "ko", "light"],
    ["reach", "en", "dark"],
    ["checks", "en", "light"],
    ["checks", "ko", "dark"],
    ["checks", "en", "dark", { width: 480, height: 900 }],
    ["calm", "ko", "light", { width: 480, height: 900 }],
  ])
    test(`${address}, ${language}, ${theme}${size ? ", 480 px" : ""}`, () =>
      inPro(address, { language, theme, size }, async (view) => {
        if (FILES[address]) {
          await view.pro("selectFile", FILES[address]);
          await view.page.getByText(/store\.test\.mjs|totals\.test\.mjs/).waitFor();
        } else
          await view.page
            .getByText(/Finished today|오늘 끝남/)
            .first()
            .waitFor();
        const within = size ? undefined : { within: ".pro-panel-side" };
        assert.deepEqual(await measure(view.page, within), []);
        assert.deepEqual(await measureControls(view.page, within), []);
      }));
});
