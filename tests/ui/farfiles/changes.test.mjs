// The changes of a paired computer in the tab of the changes (docs/canvas-timeline.md section 15.3):
// its sets stand among those of this computer with its name, and their files and lines are read there.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { chosen } from "../tabs/open.ts";
import * as far from "./far.ts";
import { askedHere, askedThere, choose, newsThere, setAt, withFar } from "./open.ts";

const { clock, HERE, IMPORT, setOf, STEP, STORE, TALK, THERE, TITLE } = far;
let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const inTab = (options, run) => withFar(harness, { scene: "pro-changes", ...options }, run);
const NARROW = { size: { width: 420, height: 900 } };
const labels = (page) =>
  page.locator(".tl-bar").evaluateAll((all) => all.map((one) => one.ariaLabel));
const isUp = (values) => values.every((value, i) => i === 0 || values[i - 1] <= value);
const since = far.dayOf(clock("14:31"));

describe("the sets of a paired computer", AT_ONCE, () => {
  test("stand in the order of time among the others, with its name", () =>
    inTab({}, async (view, page) => {
      const names = await labels(page);
      assert.equal(names.length, 10);
      assert.ok(isUp(names.map((name) => name.slice(0, 5))), names.join(" | "));
      // The conversation there names its set, as one here does.
      assert.ok(names.includes(`14:12 ${TITLE} nas`), names.join(" | "));
      const places = page.locator(".tl-name .where-name");
      assert.deepEqual(await places.allInnerTexts(), ["nas", "nas"]);
      // The host there is asked for the same day, with the ID it gives the project.
      assert.deepEqual((await askedThere(view, "app.changes"))[0], { project: THERE, since });
      for (const asked of await askedHere(view, "app.changes")) assert.equal(asked.project, HERE);
    }));

  test("have the step that both worked on once from each", () =>
    inTab({}, async (view, page) => {
      const names = await labels(page);
      const [here, there] = ["14:23", "14:26"].map((time) =>
        names.find((name) => name.startsWith(time)),
      );
      assert.equal(there, `${here.replace("14:23", "14:26")} nas`);
      // Each opens its own: the choice of one is not that of the other.
      const isOn = (time) => setAt(page, time).getAttribute("aria-pressed");
      await choose(view, "14:26");
      assert.deepEqual([await isOn("14:23"), await isOn("14:26")], ["false", "true"]);
      await choose(view, "14:23");
      assert.deepEqual([await isOn("14:23"), await isOn("14:26")], ["true", "false"]);
      assert.equal(await page.locator(".tl-code .where").count(), 0);
    }));

  test("are read again at the news of that computer, and those here are not", () =>
    inTab({}, async (view, page) => {
      const here = (await askedHere(view, "app.changes")).length;
      const sets = [{ ...setOf(STEP), at: clock("14:29") }];
      await newsThere(view, { "app.changes": { result: { sets, files: [] } } });
      assert.equal(await setAt(page, "14:12").count(), 0);
      assert.equal(await setAt(page, "14:29").count(), 1);
      assert.equal((await askedHere(view, "app.changes")).length, here);
    }));

  test("are those of an earlier moment too, up to the last change there", () =>
    inTab({}, async (view, page) => {
      await chosen(view, { at: clock("14:20") });
      await setAt(page, "14:26").waitFor({ state: "detached" });
      assert.equal(await setAt(page, "14:12").count(), 1);
      await choose(view, "14:12");
      const until = clock("14:12");
      assert.deepEqual((await askedThere(view, "app.changes")).at(-1).until, until);
      assert.equal((await askedThere(view, "changes.list")).at(-1).scope.until, until);
      // Before the first change there nothing of it is asked for, and none of its sets is there.
      const asked = (await askedThere(view, "app.changes")).length;
      await chosen(view, { at: clock("14:05") });
      await setAt(page, "14:12").waitFor({ state: "detached" });
      assert.equal((await askedThere(view, "app.changes")).length, asked);
    }));

  test("say what could not be read, beside the sets of this computer", () => {
    const why = "The journal is locked.";
    const refuse = (paired) => (paired.answers["app.changes"] = { error: { message: why } });
    return inTab({ far: { there: refuse } }, async (view, page) => {
      assert.equal((await labels(page)).length, 8);
      const line = page.locator(".tl-far-missing");
      assert.match(await line.innerText(), /nas[\s\S]*The journal is locked\./);
      const { answers } = await page.evaluate(() => window.harness.sample.far.computers[0]);
      assert.ok(answers["app.changes"].error);
      await page.evaluate(
        (result) => {
          window.harness.sample.far.computers[0].answers["app.changes"] = { result };
        },
        { sets: [setOf(STEP)], files: [] },
      );
      await line.getByRole("button").click();
      await setAt(page, "14:26").waitFor();
      assert.equal(await line.count(), 0);
    });
  });

  test("stand in the list of a narrow window with the name", () =>
    inTab(NARROW, async (view, page) => {
      const rows = page.locator(".tl-set");
      assert.equal(await rows.count(), 10);
      assert.match(await setAt(page, "14:12").innerText(), /Read the bank file\s*nas/);
      await choose(view, "14:12");
      assert.equal(await setAt(page, "14:12").getAttribute("aria-pressed"), "true");
      // The timeline of a narrow window has no file view, so nothing leads there.
      assert.equal(await page.locator(".tl-code-open").count(), 0);
    }));
});

describe("the files of such a set", AT_ONCE, () => {
  test("and their lines are read from that computer, with the project there", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:12");
      const scope = { task: `call:${TALK}`, since };
      assert.deepEqual(await askedThere(view, "changes.list"), [{ workspace: THERE, scope }]);
      const [first] = await askedThere(view, "changes.file");
      assert.deepEqual(first, { workspace: THERE, scope, path: IMPORT });
      const code = page.locator(".tl-code");
      assert.match(await code.innerText(), /The bank writes one row for each payment\./);
      assert.equal(await code.locator(".tl-code-head .where-name").innerText(), "nas");
      // The other file of the set, by its tab.
      await code.locator(".tl-code-tab", { hasText: "import.test.mjs" }).click();
      await code.getByText("reads each row").waitFor();
      // Nothing of that folder was asked of the host here.
      for (const method of ["changes.list", "changes.file"])
        for (const asked of await askedHere(view, method)) {
          assert.equal(asked.workspace, HERE);
          assert.notEqual(asked.scope.task, scope.task);
        }
    }));

  test("of a step that both worked on are those of the folder there", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:23");
      assert.doesNotMatch(await page.locator(".tl-code").innerText(), /2025-12/);
      await choose(view, "14:26");
      assert.match(await page.locator(".tl-code").innerText(), /2025-12/);
      assert.deepEqual((await askedThere(view, "changes.file")).at(-1), {
        ...{ workspace: THERE, scope: { task: STEP, since }, path: STORE },
      });
    }));

  test("have the newest check there, and the commit of the folder there", () =>
    inTab({}, async (view, page) => {
      const commit = page.locator('.tl-git [data-git="commit"]');
      await choose(view, "14:12");
      assert.match(await page.locator(".tl-undo").innerText(), /7 of 7 passed, 14:20/);
      assert.equal(await commit.count(), 1);
      assert.equal(await commit.locator(".where-name").innerText(), "nas");
      assert.match(await commit.innerText(), /2 files/);
      const about = (await askedThere(view, "git.status")).filter(({ files }) => files.length > 0);
      assert.deepEqual(about.at(-1), { project: THERE, files: [IMPORT, "test/import.test.mjs"] });
      await choose(view, "14:26");
      // The checks here say nothing of the folder there.
      assert.doesNotMatch(await page.locator(".tl-undo").innerText(), /passed/);
      assert.match(await commit.innerText(), /1 file/);
      await choose(view, "14:23");
      // A set of this computer has the commit of the folder here.
      assert.equal(await commit.count(), 1);
      assert.equal(await commit.locator(".where-name").count(), 0);
    }));
});

/** Where the name of a computer has less room than it takes. */
const CUT = {
  wide: [".tl-name", ".tl-code-head", ".tl-undo-do"],
  narrow: [".tl-set", ".tl-code-head", ".tl-undo-on", ".tl-undo-do"],
};
describe("without room", AT_ONCE, () => {
  for (const [name, places] of Object.entries(CUT))
    test(`a long name of a computer ends with an ellipsis, ${name}`, () =>
      inTab(
        { far: { name: far.LONG_NAME }, ...(name === "narrow" && NARROW) },
        async (view, page) => {
          await choose(view, "14:12");
          for (const place of places) {
            const cut = await page
              .locator(`${place} .where-name`)
              .evaluateAll((all) => all.map((one) => one.scrollWidth > one.clientWidth));
            assert.ok(cut.length > 0 && cut.every(Boolean), `${place}: ${cut.join()}`);
          }
          const { out, wide } = await page.evaluate(() => ({
            wide: document.querySelector(".tl-scroll").scrollWidth - innerWidth,
            out: [...document.querySelectorAll(".tl-view .where")].filter((one) => {
              const [own, around] = [one, one.parentElement].map((x) => x.getBoundingClientRect());
              return own.right > Math.min(innerWidth, around.right) + 1;
            }).length,
          }));
          assert.deepEqual({ out, wide: Math.max(0, wide) }, { out: 0, wide: 0 });
        },
      ));
});

test("without a paired computer nothing is asked elsewhere, and nothing is named", () =>
  withFar(harness, { scene: "pro-changes", alone: true }, async (view, page) => {
    assert.equal((await labels(page)).length, 8);
    assert.equal(await page.locator(".where, .tl-code-open, .tl-far-missing").count(), 0);
    assert.ok((await view.log()).every((one) => one.computer === undefined));
  }));
