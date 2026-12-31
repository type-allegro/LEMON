// The files of the workbench: which are open, what changed, who works where, the filter, the menu,
// the keys of a tree, and the copies of running work (docs/desktop.md sections 12.2, 12.9 and 15.4).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { graphOf } from "../../../ui/pro/map/calc/graph.fixture.ts";
import { at } from "../drafts.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { slowScreen } from "../pace.ts";
import { dayOf } from "./day.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the workbench, runs the test, and expects no error and no request to the outside. */
const inPro = async (address, options, run) => {
  const view = await harness.open({ address: `pro:${address}`, ...options });
  try {
    await run(view, view.page.locator(".pro-panel-files"));
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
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
/**
 * The rows as a line each: `>` a closed folder, `v` an open one, two spaces for each level, then the
 * name, the letter and the agents.
 */
const rowsOf = (panel) => () =>
  panel.getByRole("treeitem").evaluateAll((all) =>
    all.map((one) => {
      const open = one.getAttribute("aria-expanded");
      const sign = open === null ? "" : open === "true" ? "v " : "> ";
      const letter = one.querySelector(".tree-letter")?.textContent;
      const marks = [...one.querySelectorAll("[aria-label]")].map((m) =>
        m.getAttribute("aria-label"),
      );
      const parts = [one.querySelector(".ui-cut").textContent, letter, ...marks].filter(Boolean);
      return "  ".repeat(Number(one.getAttribute("aria-level")) - 1) + sign + parts.join(" ");
    }),
  );
const tree = (panel) => panel.getByRole("tree", { name: /^(Files|파일)$/ });
const row = (panel, name) => panel.getByRole("treeitem", { name: new RegExp(`^${name}`) });
/** The names of the rows that are marked, and of the one the keys are at. */
const marked = (panel) => () =>
  panel.locator('[role="treeitem"][aria-selected="true"] .ui-cut').allInnerTexts();
const active = (panel) => () => panel.locator("[data-active] .ui-cut").allInnerTexts();

const ASK = [
  "> bench",
  "v bin",
  "  cli.mjs",
  "v src",
  "  v commands",
  "    add.mjs M Claude Code",
  "    import.mjs",
  "    list.mjs",
  "    report.mjs",
  "  v core",
  "    dates.mjs",
  "    money.mjs",
  "  v io",
  "    csv.mjs Codex Claude Code",
  "    store.mjs M Codex",
  "  v report",
  "    table.mjs",
  "    totals.mjs",
  "  budget.mjs A Claude Code",
  "> test",
  "package-lock.json",
  "package.json",
  "README.md M Cursor",
];
const without = (text) => ASK.filter((line) => !line.includes(text));

const sample = dayOf("w-expense-cli", "en", "ask")[0].event;
const edited = (id, minute, path, more = {}) => ({
  ...{ ...sample, step: null, prompt: null, id, at: at(minute), until: at(minute), kind: "edit" },
  ...{ ok: true, call: null, actor: "person", files: [path], created: [], deleted: [], ...more },
});

describe("the files", { concurrency: 4 }, () => {
  test("are open where files use each other, with what changed and who is there", () =>
    inPro("ask", {}, async (_view, panel) => {
      await until(rowsOf(panel), ASK);
      assert.deepEqual(await marked(panel)(), ["budget.mjs"]);
    }));

  test("of a large project are open on the way to what matters now", () =>
    inPro("far", {}, async (_view, panel) => {
      await row(panel, "refund.ts").waitFor();
      assert.deepEqual(await marked(panel)(), ["refund.ts"]);
      const rows = await rowsOf(panel)();
      for (const line of ["      refund.ts M Claude Code", "  > shared", "> test", "schema.sql"])
        assert.ok(rows.includes(line), line);
      await tree(panel).evaluate((one) => one.scrollTo(0, 0));
      await until(
        async () => (await rowsOf(panel)()).slice(0, 3),
        ["> apps", "v src", "  > admin"],
      );
    }));

  test("of a large project do not open for what else changed when not all of it fits", () =>
    inPro("far", {}, async (_view, panel) => {
      await row(panel, "refund.ts").waitFor();
      const open = new Set();
      const last = await tree(panel).evaluate((one) => one.scrollHeight);
      for (let top = 0; top < last; top += 200) {
        await tree(panel).evaluate((one, top) => one.scrollTo(0, top), top);
        await panel.page().waitForTimeout(50);
        for (const line of await rowsOf(panel)()) if (/^ *v /.test(line)) open.add(line.trim());
      }
      // Where the three agents are at work. Files changed in catalog, admin and shared too.
      assert.deepEqual(
        [...open],
        ["src", "members", "sign-in", "orders", "shipping", "payments", "refunds"].map(
          (name) => `v ${name}`,
        ),
      );
    }));

  test("carry no mark of an agent whose conversation ended with a step in progress", () =>
    inPro("ended", {}, async (_view, panel) => {
      await until(async () => (await rowsOf(panel)()).includes("  budget.mjs A"), true);
      const rows = await rowsOf(panel)();
      assert.ok(rows.includes("    add.mjs M"), rows.join("\n"));
      // What a finished conversation did still has its mark.
      assert.ok(rows.includes("README.md M Cursor"), rows.join("\n"));
    }));

  test("are none in a new project", () =>
    inPro("first", {}, async (_view, panel) => {
      await tree(panel).waitFor();
      assert.deepEqual(await rowsOf(panel)(), []);
      assert.equal(await panel.getByText("Copies").count(), 0);
    }));

  test("are those of an earlier time while one is shown, without the copies", () =>
    inPro("calm", {}, async (view, panel) => {
      await until(async () => (await rowsOf(panel)()).includes("  budget.mjs A Claude Code"), true);
      await view.pro("showAt", at(850));
      const plain = without("budget.mjs").map((line) =>
        line.replace(/ [MA]? ?(Claude|Codex|Cursor).*$/, ""),
      );
      const then = plain.map((line) =>
        line.endsWith("csv.mjs")
          ? `${line} Codex Claude Code`
          : line === "    report.mjs"
            ? `${line} Codex`
            : line,
      );
      await until(rowsOf(panel), then);
      await view.pro("showAt", null);
      await until(async () => (await rowsOf(panel)()).includes("  budget.mjs A Claude Code"), true);
    }));

  test("never show for a moment what is only so now", () =>
    inPro("calm", {}, async (view, panel) => {
      await row(panel, "budget.mjs").waitFor();
      await panel.evaluate((one) => {
        window.seen = [];
        const look = () => {
          // The panel at the right has no tabs while an earlier time is shown.
          const then = document.querySelector(".pro-panel-side [role=tab]") === null;
          if (then && one.textContent.includes("budget.mjs")) window.seen.push("budget.mjs");
          if (then && one.querySelector(".tree-letter")) window.seen.push("a letter");
        };
        new MutationObserver(look).observe(document.body, { subtree: true, childList: true });
      });
      await view.pro("showAt", at(850));
      await row(panel, "budget.mjs").waitFor({ state: "detached" });
      const ofThen = async () => (await view.calls("app.changes")).filter((one) => "until" in one);
      await until(async () => (await ofThen()).length, 1);
      assert.deepEqual(await view.page.evaluate(() => window.seen), []);
    }));

  test("stay as they are while the host is away", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      await view.send({ type: "host", host: { state: "away" } });
      await until(rowsOf(panel), ASK);
    }));

  test("a new file comes in its place, and one that was deleted says so", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      const files = [
        { path: "src/budget.mjs", status: "added", added: 9, removed: 0 },
        { path: "src/alpha.mjs", status: "added", added: 1, removed: 0 },
        { path: "src/old.mjs", status: "deleted", added: 0, removed: 3 },
      ];
      await view.answer("app.changes", { result: { sets: [], files } });
      await view.happen([edited(900, 870.9, "src/alpha.mjs")]);
      await until(
        async () =>
          (await rowsOf(panel)()).filter((line) => /^ {2}\w+\.mjs/.test(line) && !/cli/.test(line)),
        ["  alpha.mjs A", "  budget.mjs A Claude Code", "  old.mjs D"],
      );
    }));
});

describe("what is marked", { concurrency: 4 }, () => {
  test("a click selects the file, a click on a folder closes and opens it", () =>
    inPro("ask", {}, async (view, panel) => {
      await row(panel, "store.mjs").click();
      await until(marked(panel), ["store.mjs"]);
      const tab = view.page.getByRole("tab", { name: "Properties" });
      await until(() => tab.getAttribute("aria-selected"), "true");
      await row(panel, "io").click();
      await row(panel, "store.mjs").waitFor({ state: "detached" });
      assert.deepEqual(await marked(panel)(), []);
      // What was in the folder is at the folder now.
      assert.deepEqual(await active(panel)(), ["io"]);
      await row(panel, "io").click();
      await until(marked(panel), ["store.mjs"]);
      assert.deepEqual(await view.acts("edit"), []);
    }));

  test("a double click opens the file in the editor", () =>
    inPro("ask", {}, async (view, panel) => {
      await row(panel, "store.mjs").dblclick();
      await until(
        async () => (await view.acts("edit")).map(({ path }) => path),
        ["src/io/store.mjs"],
      );
    }));

  test("a file that is marked elsewhere comes into view, its folders open", () =>
    inPro("far", { size: { width: 1440, height: 640 } }, async (view, panel) => {
      await row(panel, "refund.ts").waitFor();
      await tree(panel).evaluate((one) => one.scrollTo(0, 0));
      await row(panel, "apps").waitFor();
      await view.pro("selectFile", "test/coupon.test.ts");
      await until(marked(panel), ["coupon.test.ts"]);
      const [box, one] = await Promise.all([
        tree(panel).boundingBox(),
        row(panel, "coupon.test.ts").boundingBox(),
      ]);
      assert.ok(one.y >= box.y && one.y + one.height <= box.y + box.height);
    }));

  test("what the person opened stays with its project, also when the mode was another one", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      await row(panel, "bench").click();
      await row(panel, "src").click();
      const now = [
        "v bench",
        "  report.mjs Codex",
        "v bin",
        "  cli.mjs",
        "> src",
        "> test",
        ...ASK.slice(-3),
      ];
      await until(rowsOf(panel), now);
      const change = (settings) =>
        view.page.evaluate((given) => {
          const { sample: known, send } = window.harness;
          known.settings = { ...known.settings, ...given };
          send({ type: "settings", settings: known.settings });
        }, settings);
      await change({ project: "w-shop-web" });
      await row(panel, "bench").waitFor({ state: "detached" });
      await change({ project: "w-expense-cli" });
      await until(
        async () => (await rowsOf(panel)()).slice(0, 2),
        ["v bench", "  report.mjs Codex"],
      );
      await change({ mode: "lite" });
      await view.page.locator(".lite").waitFor();
      await change({ mode: "pro" });
      await until(
        async () => (await rowsOf(panel)()).slice(0, 2),
        ["v bench", "  report.mjs Codex"],
      );
    }));
});

test("the place in the list stays with its project", () =>
  inPro("far", {}, async (view, panel) => {
    await row(panel, "refund.ts").waitFor();
    const top = () => tree(panel).evaluate((one) => one.scrollTop);
    await tree(panel).evaluate((one) => one.scrollTo(0, 210));
    await until(top, 210);
    // The window hears of the scrolling with the next picture.
    await view.page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    for (const project of ["w-expense-cli", "w-shop-web"]) {
      const asked = (await view.calls("flow.graph")).length;
      await view.page.evaluate((given) => {
        const { sample: known, send } = window.harness;
        known.settings = { ...known.settings, project: given };
        send({ type: "settings", settings: known.settings });
      }, project);
      await until(async () => (await view.calls("flow.graph")).length > asked, true);
    }
    await row(panel, "admin").waitFor({ state: "attached" });
    await until(top, 210);
  }));

describe("the filter and the folders", { concurrency: 4 }, () => {
  const choose = async (view, button, name) => {
    await view.page.getByRole("button", { name: new RegExp(`^${button}`) }).click();
    await view.page.getByRole("menu").getByText(name, { exact: true }).click();
  };

  test("shows changed files, files with an agent, or all", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      await choose(view, "Filter the files", "Changed files");
      await until(rowsOf(panel), [
        ...["v src", "  v commands", "    add.mjs M Claude Code", "  v io"],
        ...["    store.mjs M Codex", "  budget.mjs A Claude Code", "README.md M Cursor"],
      ]);
      assert.equal(await panel.locator(".tree-filtered").count(), 1);
      await panel.getByRole("button", { name: "Filter the files, now: Changed files" }).waitFor();
      await choose(view, "Filter the files", "Files with an agent");
      await until(
        async () => (await rowsOf(panel)()).includes("    csv.mjs Codex Claude Code"),
        true,
      );
      await choose(view, "Filter the files", "All files");
      await until(rowsOf(panel), ASK);
      assert.equal(await panel.locator(".tree-filtered").count(), 0);
    }));

  test("says so when nothing is left", () =>
    inPro("first", {}, async (view, panel) => {
      await choose(view, "Filter the files", "Changed files");
      await panel.getByText("No changed files").waitFor();
      await choose(view, "Filter the files", "Files with an agent");
      await panel.getByText("No file has an agent").waitFor();
    }));

  test("opens and closes all folders", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      await choose(view, "More for the files", "Close all folders");
      await until(rowsOf(panel), ["> bench", "> bin", "> src", "> test", ...ASK.slice(-3)]);
      await choose(view, "More for the files", "Open all folders");
      await until(async () => (await rowsOf(panel)()).filter((line) => line.includes("> ")), []);
    }));
});

describe("the menu of a file", { concurrency: 4 }, () => {
  const rows = (view) => view.page.getByRole("menuitem");

  test("opens with the right button and marks the file, not on a folder", () =>
    inPro("calm", {}, async (view, panel) => {
      await row(panel, "store.mjs").click({ button: "right" });
      await rows(view).first().waitFor();
      assert.equal(await rows(view).count(), 6);
      assert.deepEqual(await marked(panel)(), ["store.mjs"]);
      await view.page.getByRole("menuitem", { name: "Copy path" }).click();
      const [copied] = await view.acts("copy");
      assert.equal(copied.text, "src/io/store.mjs");
      // The tree has the focus again, without a ring: that is for the keys. The menu gives it back
      // in the moment after it is gone.
      await rows(view).first().waitFor({ state: "detached" });
      await view.page.waitForFunction(() => document.activeElement !== document.body);
      const focus = await tree(panel).evaluate((one) => [
        one === document.activeElement,
        one.matches(":focus-visible"),
      ]);
      assert.deepEqual(focus, [true, false]);
      await row(panel, "bench").click({ button: "right" });
      await tree(panel).click({ button: "right", position: { x: 60, y: 487 } });
      assert.equal(await rows(view).count(), 0);
    }));

  for (const key of ["Shift+F10", "ContextMenu"])
    test(`opens with ${key} at the row the keys are at, and gives the focus back`, () =>
      inPro("ask", {}, async (view, panel) => {
        await row(panel, "budget.mjs").waitFor();
        await tree(panel).focus();
        await view.page.keyboard.press("ArrowUp");
        await until(active(panel), ["totals.mjs"]);
        await view.page.keyboard.press(key);
        await rows(view).first().waitFor();
        assert.deepEqual(await marked(panel)(), ["totals.mjs"]);
        const [menu, at] = await Promise.all([
          view.page.getByRole("menu").boundingBox(),
          panel.locator('[data-file$="totals.mjs"]').boundingBox(),
        ]);
        assert.ok(Math.abs(menu.y - (at.y + at.height)) < 8 || menu.y < at.y, "beside its row");
        await view.page.keyboard.press("Escape");
        await until(() => tree(panel).evaluate((one) => one === document.activeElement), true);
      }));
});

describe("the keys", { concurrency: 4 }, () => {
  test("go through the rows, open and close, select and open in the editor", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      const press = async (key, name) => {
        await view.page.keyboard.press(key);
        await until(active(panel), [name]);
      };
      await tree(panel).focus();
      await press("Home", "bench");
      await press("ArrowRight", "bench");
      await until(async () => (await rowsOf(panel)())[1], "  report.mjs Codex");
      await press("ArrowRight", "report.mjs");
      await press("ArrowRight", "report.mjs");
      await press("ArrowLeft", "bench");
      await press("ArrowLeft", "bench");
      await until(rowsOf(panel), ASK);
      await press("ArrowDown", "bin");
      await press("Enter", "bin");
      await until(async () => (await rowsOf(panel)())[1], "> bin");
      await press("End", "README.md");
      // The arrows only look; the space bar selects.
      assert.deepEqual(await marked(panel)(), ["budget.mjs"]);
      await press(" ", "README.md");
      await until(marked(panel), ["README.md"]);
      await press("Enter", "README.md");
      await until(async () => (await view.acts("edit")).map(({ path }) => path), ["README.md"]);
      await press("Home", "bench");
      await press("*", "bench");
      await until(async () => (await rowsOf(panel)()).filter((line) => /^> /.test(line)), []);
    }));

  test("find a name by its letters", () =>
    inPro("ask", {}, async (view, panel) => {
      await until(rowsOf(panel), ASK);
      await tree(panel).focus();
      await view.page.keyboard.press("Home");
      await view.page.keyboard.type("sto");
      await until(active(panel), ["store.mjs"]);
      await view.page.waitForTimeout(800);
      await view.page.keyboard.type("r");
      await until(active(panel), ["report"]);
      const told = await tree(panel).getAttribute("aria-activedescendant");
      assert.equal(await panel.locator(`[id="${told}"] .ui-cut`).innerText(), "report");
    }));
});

describe("the copies", { concurrency: 4 }, () => {
  test("stand below, and a click opens what is changed there", () =>
    inPro("ask", {}, async (view, panel) => {
      const copies = panel.getByRole("list", { name: "Copies" });
      await copies.waitFor();
      assert.deepEqual(await copies.locator(".ui-cut").allInnerTexts(), [
        "csv-codex",
        "csv-claude",
      ]);
      await copies.getByText("csv-claude").click();
      const tab = view.page.getByRole("tab", { name: /^Changes/ });
      await until(() => tab.getAttribute("aria-selected"), "true");
    }));

  test("are not there at an earlier time", () =>
    inPro("ask", {}, async (view, panel) => {
      await panel.getByText("csv-codex").waitFor();
      await view.pro("showAt", at(850));
      await panel.getByText("csv-codex").waitFor({ state: "detached" });
      await view.pro("showAt", null);
      await panel.getByText("csv-codex").waitFor();
    }));
});

test("ten thousand files: only the rows on screen are in the page, and the keys are quick", (t) => {
  const files = Array.from(
    { length: 10_000 },
    (_, i) => `src/area${Math.floor(i / 500)}/part${Math.floor(i / 50) % 10}/file${i}.ts`,
  );
  const uses = files.slice(1).map((path, i) => [files[i], path]);
  const graph = { ...graphOf({ files, uses }), others: [] };
  const answers = { "flow.graph": { result: graph } };
  return inPro("calm", { answers }, async (view, panel) => {
    // Everything uses everything here, so only the way to what matters is open.
    await row(panel, "src").waitFor();
    await view.page.getByRole("button", { name: "More for the files" }).click();
    await view.page.getByText("Open all folders").click();
    await row(panel, "file0.ts").waitFor();
    assert.ok((await panel.getByRole("treeitem").count()) < 60);
    await tree(panel).focus();
    const took = await view.page.evaluate(async () => {
      const box = document.activeElement;
      const began = performance.now();
      for (let i = 0; i < 50; i++) {
        box.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return (performance.now() - began) / 50;
    });
    await view.pro("selectFile", "src/area19/part9/file9999.ts");
    await until(marked(panel), ["file9999.ts"]);
    assert.ok((await panel.getByRole("treeitem").count()) < 60);
    if (slowScreen) return t.skip(slowScreen);
    assert.ok(took < 50, `${took.toFixed(1)} ms for a key`);
  });
});

describe("measured", { concurrency: 4 }, () => {
  for (const [address, language, theme] of [
    ["ask", "en", "light"],
    ["ask", "ko", "dark"],
    ["far", "en", "dark"],
    ["calm", "ko", "light"],
  ])
    test(`${address}, ${language}, ${theme}`, () =>
      inPro(address, { language, theme }, async (view, panel) => {
        await panel.locator(".tree-letter").first().waitFor();
        const within = { within: ".pro-panel-files" };
        assert.deepEqual(await measure(view.page, within), []);
        assert.deepEqual(await measureControls(view.page, within), []);
      }));
});
