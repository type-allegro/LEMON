// What stands on the map before there is something to draw, while it is read, and with names and
// projects of an unusual size (docs/desktop.md section 12.3 and chapter 14).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { graphOf } from "../../../ui/pro/map/calc/graph.fixture.ts";
import {
  canvas,
  file,
  isInside,
  level,
  placeOf,
  transform,
  until,
  windows,
  zoomIn,
  zoomOut,
} from "./window.mjs";

const inWindow = windows();
/** Nothing of the day of the drafts: its files are not in these projects. */
const quiet = async (view) => {
  for (const layer of ["activity", "changes"]) await view.pro("setLayer", layer, false);
};
const project = (made) => ({
  "flow.graph": { result: graphOf(made) },
  "app.changes": { result: { sets: [], files: [] } },
});

describe("the states of a project", { concurrency: 4 }, () => {
  test("no conversation yet: how to call one, and no tools", () =>
    inWindow({ address: "pro:first" }, async (view, page) => {
      await page.getByRole("heading", { name: "Call LEMON from your conversation" }).waitFor();
      assert.equal(await page.getByRole("toolbar", { name: "Map tools" }).count(), 0);
      assert.equal((await view.calls("flow.graph")).length, 0);
    }));

  test("no conversation yet and no agent connected: the way to connect one", () => {
    const change = (sample) => {
      for (const agent of sample.agents) agent.connected = "no";
    };
    return inWindow({ address: "pro:first", language: "ko", change }, async (_view, page) => {
      await page.getByRole("heading", { name: "연결된 에이전트가 없습니다" }).waitFor();
      await page.getByRole("button", { name: "에이전트 연결" }).click();
      const settings = page.getByRole("dialog", { name: "설정" });
      await settings.getByRole("region", { name: "에이전트" }).waitFor();
    });
  });

  test("no files: it says so", () =>
    inWindow({ address: "pro:empty", language: "ko" }, async (view, page) => {
      await page.getByText("아직 파일이 없습니다").waitFor();
      await page.getByText("에이전트가 만들면 여기에 나타납니다.").waitFor();
      assert.equal(await page.getByRole("toolbar", { name: "맵 도구" }).count(), 0);
    }));

  test("the index in progress: the numbers, a bar, and the map of what is known", () =>
    inWindow({ address: "pro:reading" }, async (view, page) => {
      await page.getByText("Reading 4,200 of 10,300 files").waitFor();
      const bar = page.getByRole("progressbar", { name: "Reading 4,200 of 10,300 files" });
      assert.deepEqual(await bar.evaluate(({ value, max }) => [value, max]), [4200, 10300]);
      assert.ok((await page.locator(".map-card").count()) > 10);
    }));

  test("the code could not be read: why, and once more", () => {
    const error = { kind: "failed", message: "The folder is gone" };
    return inWindow({ answers: { "flow.graph": { error } } }, async (view, page) => {
      const map = page.getByRole("tabpanel", { name: "Map" });
      await map.getByText("The folder is gone").waitFor();
      await view.answer("flow.graph", { result: graphOf({ files: ["a.ts"] }) });
      await map.getByRole("button", { name: "Try again" }).click();
      await file(page, "a.ts").waitFor();
    });
  });

  test("away from the host the map stays as it was", () =>
    inWindow({}, async (view, page) => {
      await file(page, "src/budget.mjs").waitFor();
      const before = await page.locator(".map-world").innerText();
      await view.send({ type: "host", host: { state: "starting", since: 0 } });
      await page.waitForTimeout(150);
      assert.equal(await page.locator(".map-world").innerText(), before);
      await file(page, "src/budget.mjs").click({ button: "right" });
      await page.getByRole("menu").waitFor();
      const check = page.getByRole("menuitem", { name: /check/i }).first();
      assert.equal(await check.getAttribute("aria-disabled"), "true");
    }));
});

describe("unusual projects", { concurrency: 4 }, () => {
  test("a name of 80 letters is cut in its row and whole at the pointer and for a reader", () => {
    const name = `${"quarterly-statement-".repeat(4).slice(0, 77)}.ts`;
    assert.equal(name.length, 80);
    const path = `src/reports/${name}`;
    return inWindow(
      { answers: project({ files: [path, "src/reports/a.ts", "src/core/b.ts"] }) },
      async (view, page) => {
        const row = await placeOf(page, path);
        const label = await file(page, path).locator("code").boundingBox();
        assert.ok(label.x + label.width <= row.x + row.width);
        assert.match(await file(page, path).innerText(), /^quarterly.*….*\.ts$/);
        await file(page, path).hover();
        await page.locator(".ui-tooltip", { hasText: path }).waitFor();
        await page.getByRole("treeitem", { name }).waitFor({ state: "attached" });
        const farther = async () => {
          await zoomOut(page).click();
          return level(page);
        };
        await until(farther, (now) => now === "names", "the names");
        assert.match(await file(page, path).innerText(), /…/);
      },
    );
  });

  test("a project of one file", () =>
    inWindow({ answers: project({ files: ["main.py"] }) }, async (view, page) => {
      await quiet(view);
      await file(page, "main.py").waitFor();
      await until(
        () => page.locator(".map-box").count(),
        (count) => count === 1,
        "one box",
      );
      await file(page, "main.py").click();
      for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "End"])
        await page.keyboard.press(key);
      await page.getByRole("radio", { name: "Names" }).click();
      await file(page, "main.py").waitFor();
      await page.getByRole("button", { name: "Show everything" }).click();
      await file(page, "main.py").waitFor();
    }));

  test("the rest of a long folder opens with a click and with the keys", () => {
    const files = Array.from({ length: 30 }, (_, i) => `src/f${String(i).padStart(2, "0")}.ts`);
    return inWindow({ answers: project({ files }) }, async (view, page) => {
      await quiet(view);
      const rest = page.locator(".map-rest");
      await rest.waitFor();
      assert.match(await rest.innerText(), /^30 more files$/);
      await canvas(page).focus();
      await page.keyboard.press("Enter");
      await file(page, "src/f29.ts").waitFor({ state: "attached" });
      assert.equal(await rest.count(), 0);
    });
  });

  test("a large folder that is open has its mark beside its name, and closes there", () => {
    const files = Array.from({ length: 420 }, (_, i) =>
      i < 380 ? `lib/part${i % 9}/f${i}.ts` : `app/g${i}.ts`,
    );
    return inWindow({ answers: project({ files }) }, async (view, page) => {
      await quiet(view);
      const closed = page.locator(".map-box", { hasText: "380 more files" });
      const name = page.locator(".map-frame > code", { hasText: "lib" });
      await closed.locator(".map-rest").click();
      await name.waitFor();
      const [text, mark, whole] = await Promise.all(
        [name.locator("span"), name.locator("svg"), name].map((part) => part.boundingBox()),
      );
      assert.ok(mark.x >= text.x + text.width, "behind the name");
      assert.ok(isInside(mark, whole), JSON.stringify({ mark, whole }));
      await name.click();
      await closed.waitFor();
      assert.equal(await name.count(), 0);
    });
  });

  test("another project has a view of its own, and coming back the one that was left", () =>
    inWindow({}, async (view, page) => {
      const isWorking = page.locator(".map-row", { hasText: "Waiting" });
      await isWorking.first().waitFor();
      await zoomIn(page).click();
      const left = await transform(page);
      const show = (id) =>
        page.evaluate(
          async (project) =>
            (await window.harness.app.view()).useView.getState().showProject(project),
          id,
        );
      const other = await page.evaluate(
        () => window.harness.sample.state.projects.find(({ id }) => id !== "w-expense-cli").id,
      );
      await show(other);
      await until(
        () =>
          page
            .locator(".map-world")
            .count()
            .then((n) => n && transform(page)),
        (now) => now !== left,
        "the other project",
      );
      await show("w-expense-cli");
      await isWorking.first().waitFor();
      assert.equal(await transform(page), left);
    }));
});
