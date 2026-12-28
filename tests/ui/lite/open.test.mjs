// A block opened, the keyboard on the map and what a screen reader hears (docs/desktop.md 11.2, 11.5,
// 11.7 and 15.4).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { inTerminal, questions } from "../asks/table.ts";
import { tasks } from "./table.ts";
import {
  MINUTE,
  PROJECT,
  alter,
  block,
  face,
  goTo,
  more,
  places,
  rest,
  stepOf,
  windows,
} from "./window.mjs";

const inWindow = windows();
const focused = (page) =>
  page.evaluate(() => document.activeElement?.closest("[data-block]")?.dataset.block ?? null);
/** What a screen reader says of a block. */
const heard = async (page, id) => {
  const text = await face(page, id).ariaSnapshot();
  return text.replace(/^- button /, "").replaceAll('"', "");
};
const opened = (page) =>
  page.evaluate(() => [...document.querySelectorAll(".lite-opened")].map((e) => e.dataset.block));

describe("an opened block", { concurrency: 4 }, () => {
  test("shows its tasks with their state, who works on it and since when", () =>
    inWindow({ address: "lite:run", change: tasks }, async (_view, page) => {
      await face(page, "a2").click();
      const rows = await more(page).locator("li").allInnerTexts();
      assert.deepEqual(
        rows.map((row) => row.replace(/\s+/g, " ").trim()),
        [
          "Check what is left done",
          "Show the overspend building",
          "Stay silent without a limit to do",
        ],
      );
      assert.match(await more(page).locator(".lite-who").innerText(), /Claude Code\s*3 min/);
      assert.equal(await face(page, "a2").getAttribute("aria-expanded"), "true");
    }));

  test("has its title at the same distance from its edge, with or without a line on the work", () =>
    inWindow({ address: "lite:run", change: tasks }, async (view, page) => {
      const gap = () =>
        block(page, "a2").evaluate(
          (opened) =>
            opened.querySelector(".lite-name").getBoundingClientRect().y -
            opened.getBoundingClientRect().y,
        );
      await face(page, "a2").click();
      await rest(page);
      const usual = await gap();
      assert.ok(usual >= 9, `${usual} px`);
      await alter(view, (plan) => void (stepOf(plan, "a2").now = null));
      await rest(page);
      assert.deepEqual(await opened(page), ["a2"]);
      assert.equal(await gap(), usual);
    }));

  test("covers no other block, whatever it holds", () =>
    inWindow(
      {
        address: "lite:run",
        change: ({ plans }) => {
          const names = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
          stepOf(plans[PROJECT], "a2").tasks = names.map((name) => ({ name, done: false }));
          stepOf(plans[PROJECT], "a1").tasks = names.map((name) => ({ name, done: true }));
        },
      },
      async (_view, page) => {
        for (const id of ["a2", "a1", "b1", "c4", "d1"]) {
          await face(page, id).click();
          await block(page, id).and(page.locator(".lite-opened")).waitFor();
          await rest(page);
          const all = Object.entries(await places(page));
          const holds = await more(page).boundingBox();
          const { y, height } = all.find(([name]) => name === id)[1];
          assert.ok(
            holds.y + holds.height <= y + height + 0.5,
            `${id} is as high as what it holds`,
          );
          for (const [i, [name, a]] of all.entries())
            for (const [other, b] of all.slice(i + 1))
              assert.ok(
                a.x + a.width <= b.x + 0.5 ||
                  b.x + b.width <= a.x + 0.5 ||
                  a.y + a.height <= b.y + 0.5 ||
                  b.y + b.height <= a.y + 0.5,
                `${id} opened: ${name} and ${other}`,
              );
        }
      },
    ));

  test("one at a time, closed by a second press, by Escape and by a press beside it", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      await face(page, "a2").click();
      await face(page, "c3").click();
      assert.deepEqual(await opened(page), ["c3"]);
      await face(page, "c3").click();
      assert.deepEqual(await opened(page), []);
      await face(page, "b2").click();
      await page.keyboard.press("Escape");
      assert.deepEqual(await opened(page), []);
      assert.equal(await focused(page), "b2");
      await face(page, "a2").click();
      await page.mouse.click(800, 850);
      assert.deepEqual(await opened(page), []);
    }));

  test("stays open while its step goes on, and goes with the step", () =>
    inWindow({ address: "lite:run", change: tasks }, async (view, page) => {
      await face(page, "a2").click();
      await alter(view, (plan) => void (stepOf(plan, "a2").tasks[1].done = true));
      await more(page).locator(".lite-task-now", { hasText: "Stay silent" }).waitFor();
      assert.deepEqual(await opened(page), ["a2"]);
      await alter(view, (plan) => {
        plan.steps = plan.steps.filter(({ id }) => id !== "a2");
      });
      await block(page, "a2").waitFor({ state: "detached" });
      assert.deepEqual(await opened(page), []);
    }));

  test("leads to its code in Pro", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      await face(page, "a2").click();
      await page.getByRole("button", { name: "See the code in Pro" }).click();
      await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
      assert.deepEqual((await view.acts("settings")).at(-1).change, { mode: "pro" });
    }));
});

describe("the keyboard", { concurrency: 4 }, () => {
  test("Tab reaches the map once, at the work", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      await page.getByRole("button", { name: "Close" }).focus();
      await page.keyboard.press("Tab");
      const at = await focused(page);
      assert.notEqual(at, null);
      assert.match(await heard(page, at), /in progress/);
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), null);
      assert.match(
        await page.evaluate(() => document.activeElement.ariaLabel),
        /^Show the whole map/,
      );
      await page.keyboard.press("Shift+Tab");
      assert.equal(await focused(page), at);
    }));

  test("the arrow keys go along the lines, and Enter opens", () =>
    inWindow({ address: "lite:run", change: tasks }, async (_view, page) => {
      await face(page, "a1").focus();
      const went = [];
      for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "ArrowDown"]) {
        await page.keyboard.press(key);
        went.push(await focused(page));
      }
      assert.deepEqual(went, ["a2", "a3", "a4", "a3", went[4]]);
      assert.notEqual(went[4], "a3");
      await face(page, "a2").focus();
      await page.keyboard.press("Enter");
      assert.deepEqual(await opened(page), ["a2"]);
      // Inside the block Tab goes on to what it holds, and Escape comes back to it.
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.className), "lite-code");
      await page.keyboard.press("Escape");
      assert.deepEqual(await opened(page), []);
      assert.equal(await focused(page), "a2");
    }));

  test("the focus brings a block into view that was out of it", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      await page.mouse.move(100, 200);
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
      await rest(page);
      await page.locator(".lite-map").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("End");
      await rest(page);
      const { x, y, width, height } = (await places(page))[await focused(page)];
      assert.ok(x >= 0 && y >= 39 && x + width <= 1440 && y + height <= 900);
    }));

  test("the focus stays at its block when the plan changes", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      await face(page, "a3").focus();
      await goTo(view, "lite:grow");
      await block(page, "cx").waitFor();
      assert.equal(await focused(page), "a3");
    }));
});

describe("a screen reader", { concurrency: 4 }, () => {
  test("hears the name, the state, the share and the agent of a block", () =>
    inWindow({ address: "lite:ask" }, async (_view, page) => {
      assert.match(await heard(page, "a1"), /^Work out what is left, done/);
      assert.match(await heard(page, "a4"), /^Test the limits, to do/);
      assert.match(await heard(page, "c3"), /^Time five years, in progress, 60%, .*Codex, 4 min/);
      assert.match(
        await heard(page, "ax"),
        /^Months in local time, waits for you, .*Claude Code, 2 min/,
      );
    }));

  test("hears who did the same step twice, and what was added and dropped", () =>
    inWindow(
      {
        address: "lite:grow",
        change: ({ plans }) => {
          stepOf(plans[PROJECT], "b1").owners = ["codex/csv"];
          stepOf(plans[PROJECT], "b2").owners = ["claude-code/csv"];
        },
      },
      async (_view, page) => {
        assert.match(await heard(page, "b1"), /^Read the dates, done, Codex/);
        assert.match(await heard(page, "b2"), /^Read the dates, done, Claude Code/);
        assert.match(await heard(page, "c4"), /^Store monthly sums, dropped/);
        const list = await page.locator(".lite-world").ariaSnapshot();
        assert.match(list, /Added.*printing is slow now/);
        assert.match(list, /Dropped.*reading is fast now/);
      },
    ));

  test("gets the whole plan as a list: the features, and in each its steps in their order", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      const lists = await page.evaluate(() => {
        const [plan] = document.querySelectorAll(".lite-world > ul");
        return {
          label: plan.ariaLabel,
          features: [...plan.children].map((item) => [
            item.querySelector("h2").firstChild.textContent,
            [...item.querySelectorAll("[data-block]")].map((element) => element.dataset.block),
          ]),
        };
      });
      assert.deepEqual(lists, {
        label: "Version 0.4",
        features: [
          ["Monthly limits", ["a1", "a2", "a3", "a4"]],
          ["Usage guide", ["d1", "d2"]],
          ["CSV import", ["b1", "b2", "b3", "b4"]],
          ["Report speed", ["c1", "c2", "c3", "c4"]],
        ],
      });
      const percent = page.getByRole("progressbar", { name: "Progress" });
      assert.equal(await percent.getAttribute("aria-valuenow"), "47");
    }));
});

describe("what a block says", { concurrency: 4 }, () => {
  test("a step whose conversations ended says so, one that another agent works on does not", () =>
    inWindow({ address: "lite:ended" }, async (view, page) => {
      await block(page, "a2").and(page.locator(".lite-stopped")).waitFor();
      assert.match(await block(page, "a2").innerText(), /Claude Code\s*Stopped/);
      assert.equal(await block(page, "c3").and(page.locator(".lite-stopped")).count(), 0);
      await alter(view, (plan) => void stepOf(plan, "a2").owners.push("codex/bench"));
      await page.waitForFunction(
        () => !document.querySelector('[data-block="a2"]').matches(".lite-stopped"),
      );
    }));

  test("what waits says what for, without the names of files", () =>
    inWindow(
      {
        address: "lite:ask",
        change: ({ state, plans }) => {
          for (const step of plans[PROJECT].steps) step.now = null;
          for (const request of state.requests)
            request.title = { code: "sample.text", args: {}, text: "Write src/core/money.mjs?" };
        },
      },
      async (_view, page) => {
        assert.match(await block(page, "ax").innerText(), /Asks to run a command/);
        assert.match(await block(page, "b3").innerText(), /Asks a question/);
        assert.doesNotMatch(await page.locator(".lite-world").innerText(), /\.mjs|src\//);
      },
    ));

  test("what it was doing when it asked gives way to what it asks for", () =>
    inWindow(
      {
        address: "lite:ask",
        change: ({ plans }) => {
          stepOf(plans[PROJECT], "ax").now = "Trying the last day of a month";
        },
      },
      async (_view, page) => {
        const text = await block(page, "ax").innerText();
        assert.match(text, /Asks to install a package/);
        assert.doesNotMatch(text, /Trying the last day/);
      },
    ));

  test("what waits in the agent itself is yellow and says where, until it has gone on", () =>
    inWindow({ address: "lite:terminal", change: inTerminal }, async (view, page) => {
      const waiting = block(page, "c3").and(page.locator(".lite-waiting"));
      await waiting.waitFor();
      const text = await block(page, "c3").innerText();
      assert.match(text, /Asking in Codex/);
      assert.match(text, /Codex\s*Waiting/);
      assert.match(await heard(page, "c3"), /waits for you/);
      await view.send({ type: "look", language: "ko", dark: false });
      await block(page, "c3").getByText("Codex에서 묻는 중").waitFor();
      const requests = await page.evaluate(() => window.harness.sample.state.requests);
      await view.put({ requests: requests.filter(({ where }) => where !== "terminal") });
      await waiting.waitFor({ state: "detached" });
    }));

  test("a card says how much it asks, and what goes to a branch names it", async () => {
    for (const [address, id, en, ko, change] of [
      ["lite:several", "a3", "Asks three questions", "세 가지를 묻는 중", questions],
      ["lite:apply", "b4", "Asks to apply to main", "main 적용 요청"],
    ])
      await inWindow({ address, change }, async (view, page) => {
        const waiting = page.locator(`[data-block="${id}"].lite-waiting`);
        await waiting.getByText(en, { exact: true }).waitFor();
        await view.send({ type: "look", language: "ko", dark: false });
        await waiting.getByText(ko, { exact: true }).waitFor();
      });
    // A folder without a branch gets the changes themselves.
    const change = ({ state }) => {
      for (const project of state.projects) project.branch = null;
    };
    await inWindow({ address: "lite:apply", change }, (_view, page) =>
      page.locator(".lite-waiting").getByText("Asks to apply the changes").waitFor(),
    );
  });

  test("the goal has the version when the plan is one, and is ready without it", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      const goal = page.locator(".lite-goal");
      assert.equal(await goal.innerText(), "0.4 ready");
      await alter(view, (plan) => void (plan.title = "Limits, receipts and a faster report"));
      await goal.getByText("Ready", { exact: true }).waitFor();
      await alter(view, (plan) => void (plan.title = "출시 2.0"));
      await goal.getByText("2.0 ready", { exact: true }).waitFor();
      await view.send({ type: "look", language: "ko", dark: false });
      await goal.getByText("2.0 완성", { exact: true }).waitFor();
    }));

  test("the request on top is the strongest: the oldest, or the one the person opened", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      const later = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".lite-waiting")].map((element) => [
            element.dataset.block,
            element.matches(".lite-later"),
          ]),
        );
      assert.deepEqual((await later()).sort(), [
        ["ax", false],
        ["b3", true],
      ]);
      await view.send({
        type: "show",
        project: PROJECT,
        call: null,
        request: "run-csv:src/io/csv.mjs",
      });
      await block(page, "ax").and(page.locator(".lite-later")).waitFor();
      assert.deepEqual((await later()).sort(), [
        ["ax", true],
        ["b3", false],
      ]);
    }));

  test("a long name takes two lines, and is whole at the pointer when it needs more", () =>
    inWindow(
      {
        address: "lite:run",
        change: ({ plans }) => {
          stepOf(plans[PROJECT], "a3").name = "Recurring expenses that come back";
          stepOf(plans[PROJECT], "a4").name =
            "Internationalization_of_all_number_formats_and_dates";
        },
      },
      async (_view, page) => {
        const lines = await block(page, "a3")
          .locator(".lite-name")
          .evaluate((element) => element.getClientRects()[0].height / 17);
        assert.ok(lines > 1.5 && lines < 2.5, String(lines));
        const tip = page.locator(".ui-tooltip");
        await face(page, "a4").hover();
        await tip.waitFor();
        assert.match(await tip.innerText(), /^Internationalization_.*_and_dates/);
        await face(page, "a3").hover();
        await tip.waitFor({ state: "detached" });
        await face(page, "a3").focus();
        await page.keyboard.press("ArrowRight");
        await tip.waitFor();
      },
    ));

  test("a name never touches the check and the mark at its right", () => {
    let plan;
    const change = ({ plans }) => (plan = plans[PROJECT]);
    return inWindow({ address: "lite:run", change }, async (view, page) => {
      // The first two were done beside each other by two agents, and have their marks.
      const kinds = new Set();
      for (const more of [
        "",
        "i",
        "t",
        "ii",
        "it",
        "tt",
        "iii",
        "iit",
        "itt",
        "iiii",
        "ttt",
        "iiit",
      ]) {
        const steps = plan.steps.map((step, i) => ({
          ...step,
          ...{ state: "done", part: 1, now: null, after: i < 2 ? [] : step.after },
          owners: [i % 2 === 0 ? "codex/one" : "claude-code/two"],
          // About as wide as a block has room, and in each round a pixel or two wider.
          name: (i < 2 ? "Monthly reports " : "Recurring expenses ") + more,
        }));
        await view.put({}, { [PROJECT]: { ...plan, steps } });
        await block(page, steps.at(-1).id).and(page.locator(".lite-done")).waitFor();
        const gaps = await page.evaluate(() =>
          [...document.querySelectorAll(".lite-done > .lite-face")].flatMap((one) => {
            const name = one.querySelector(".lite-name")?.firstChild;
            const beside = [...one.querySelectorAll(":scope > svg, .lite-mark")];
            if (!name || beside.length === 0) return [];
            const range = document.createRange();
            range.selectNodeContents(name);
            const right = Math.max(...[...range.getClientRects()].map((rect) => rect.right));
            // What is drawn begins inside of the box of an icon.
            const drawn = beside.flatMap((mark) => [...mark.querySelectorAll("path")]);
            const left = Math.min(...drawn.map((path) => path.getBoundingClientRect().left));
            return [{ name: name.textContent, gap: left - right, marks: beside.length }];
          }),
        );
        for (const { marks } of gaps) kinds.add(marks);
        assert.deepEqual(
          gaps.filter(({ gap }) => gap < 2),
          [],
        );
      }
      assert.deepEqual([...kinds].sort(), [1, 2]);
    });
  });

  test("minutes are those of the request while it waits", () =>
    inWindow(
      {
        address: "lite:ask",
        change: ({ state, plans, now }) => {
          stepOf(plans[PROJECT], "ax").started = now - 40 * MINUTE;
          state.requests.find(({ step }) => step === "ax").at = now - 7 * MINUTE;
        },
      },
      async (_view, page) => {
        assert.match(await block(page, "ax").innerText(), /Waiting\s*7 min/);
      },
    ));
});
