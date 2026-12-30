// What the large timeline does (docs/design/canvas-timeline/SPEC.md 8.3): the numbers above the board,
// the cards with their answers, the lines to the pieces that wait, the bar below, an earlier moment and
// a host that is away.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { HERE, pass, settled, withBench } from "../bench/open.ts";
import { timeBoard } from "../../../ui/l10n/timeBoard.ts";
import { timeWide } from "../../../ui/l10n/timeWide.ts";
import { PRESS_MS } from "../../../ui/state/decide.ts";
import { assertClear, boxes, choose, chosen, stems, withWide } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SOME = { concurrency: 5 };
const MINUTE = 60_000;
const CSV = "run-csv:src/io/csv.mjs";
const open = (options, run) =>
  withWide(harness, { language: "en", theme: "dark", ...options }, run);
const near = (is, asked, by = 1) => assert.ok(Math.abs(is - asked) <= by, `${is} is not ${asked}`);
const sent = async (view, method) =>
  (await view.calls(method)).map(({ change, command, ...params }) => {
    assert.equal(typeof (change ?? command), "string");
    return params;
  });
/** A button by its text in English. */
const button = (page, [name]) => page.getByRole("button", { name, exact: true });
const requestsOf = (page) => page.evaluate(() => window.harness.sample.state.requests);
/** Changes the requests as the host does, and waits until the cards stand still. */
async function change(view, make) {
  await view.put({ requests: make(await requestsOf(view.page)) });
  await settled(view);
  await pass(view.page, 500);
}
const cardsOf = (page) =>
  page
    .locator(".tl-wide-asks .cd-card")
    .evaluateAll((all) => all.map((one) => one.dataset.request));
const heard = (page) => page.locator(".tl-wide .ui-unseen").allTextContents();

// ---- above the board ------------------------------------------------------------------------------

describe("above the board", SOME, () => {
  const SAID = [
    ["wide", "en", ["54%, Estimate, 6 of 15 steps done", "End time 14:52, Estimate"]],
    ["wide", "ko", ["54%, 추정, 단계 15개 중 6개 완료", "예상 종료 14:52, 추정"]],
    ["change", "en", ["75%, Estimate, Down from 79%", "End time 14:56, Estimate"]],
    // Nothing is an estimate when every step is done.
    ["end", "en", ["100%, 16 of 16 steps done", "Finished at 14:55"]],
    ["end", "ko", ["100%, 단계 16개 중 16개 완료", "종료 시각 14:55"]],
    [
      "ended",
      "ko",
      ["95%, 추정, 단계 16개 중 13개 완료", "예상 종료를 알 수 없음, 14:52에 중지됨"],
    ],
    // Those of then.
    ["rewind", "en", ["22%, Estimate, 54% now", "End time 14:51, Estimate"]],
  ];
  for (const [scene, language, said] of SAID)
    test(`the percentage and the end are one sentence each: ${scene}, ${language}`, () =>
      open({ scene: `pro-${scene}`, language }, async (_, page) => {
        assert.deepEqual(await heard(page), said);
        // What is seen says the same, and is read once.
        const [percent, end] = said;
        const seen = page.locator(".tl-wide-percent > [aria-hidden]");
        assert.match(await seen.innerText(), new RegExp(`^${percent.split("%")[0]}\\s*%`));
        for (const part of percent.split(", ").slice(1))
          assert.ok((await seen.innerText()).includes(part), part);
        const words = await page.locator(".tl-wide-end").innerText();
        for (const part of end.split(/, | (?=\d)/)) assert.ok(words.includes(part), part);
      }));

  test("the percentage is that of the workbench", () =>
    withBench(harness, { scene: "pro-danger", language: "en" }, async (view, page) => {
      const status = await page.locator(".tl-sbar").innerText();
      await choose(page, { wide: true });
      await settled(view);
      const [percent] = await heard(page);
      assert.equal(percent.match(/^\d+%/)[0], status.match(/\d+%/)[0]);
    }));

  test("the reason opens the view of why the end moved", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      await button(page, timeWide["time.wide.why"]).click();
      assert.equal(await chosen(page, "page"), "drift");
    }));

  test("the reason says by how much the end moved after a change", () =>
    open({ scene: "pro-change", language: "ko" }, async (_, page) => {
      await page.locator(".tl-wide-end").getByRole("button", { name: "3분 늦어짐" }).click();
      assert.equal(await chosen(page, "page"), "drift");
    }));
});

// ---- the cards ------------------------------------------------------------------------------------

describe("the cards", SOME, () => {
  const ANSWERS = {
    "approval.decide": { result: {} },
    "coderun.resolve": { result: {} },
  };

  test("two stand beside each other, the oldest at the left, and each is answered", () =>
    open({ scene: "pro-wide", answers: ANSWERS }, async (view, page) => {
      assert.deepEqual(await cardsOf(page), ["r-dep", CSV]);
      const [first, second] = await boxes(page, ".tl-wide-asks .cd-card");
      for (const { y, width } of [first, second]) {
        assert.equal(y, 56);
        assert.equal(width, 308);
      }
      assert.equal(second.x - first.x - first.width, 8);
      assert.equal(1440 - second.x - second.width, 24);

      const cards = page.locator(".tl-wide-asks .cd-card");
      await cards
        .nth(1)
        .getByRole("button", { name: /March 4/ })
        .click();
      await settled(view);
      assert.deepEqual(await sent(view, "coderun.resolve"), [
        { run: "run-csv", path: "src/io/csv.mjs", choice: { agent: "b" } },
      ]);
      // So soon after an answer a press counts as the second one of a double click.
      await pass(page, PRESS_MS + 100);
      await cards
        .nth(0)
        .getByRole("button", { name: /^Allow once/ })
        .click();
      await settled(view);
      assert.deepEqual(await sent(view, "approval.decide"), [
        { approval: "r-dep", decision: "allow" },
      ]);
    }));

  test("a third request waits for its place, and gets it when one was answered", () =>
    open({ scene: "pro-wide" }, async (view, page) => {
      await change(view, (all) => {
        const dep = all.find(({ id }) => id === "r-dep");
        const at = Math.max(...all.map((one) => one.at)) + 1000;
        return [...all, { ...dep, id: "r-more", at }];
      });
      assert.deepEqual(await cardsOf(page), ["r-dep", CSV]);
      await change(view, (all) => all.filter(({ id }) => id !== "r-dep"));
      assert.deepEqual(await cardsOf(page), [CSV, "r-more"]);
    }));

  for (const [width, asked] of [
    [1440, 308],
    [1180, 308],
    [1179, 292],
    [860, 292],
    [859, 272],
  ])
    test(`are ${asked} wide at ${width}`, () =>
      open({ scene: "pro-wide", size: { width, height: 900 } }, async (_, page) => {
        const cards = await boxes(page, ".tl-wide-asks .cd-card");
        assert.deepEqual(
          cards.map((one) => one.width),
          [asked, asked],
        );
        near(cards[1].x + asked, width - 24);
      }));

  test("a form opens over the board, which stays where it is, and no line is drawn meanwhile", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      const scale = async () => (await boxes(page, ".tl-wide-board .tl-clock"))[0];
      const before = await scale();
      const card = page.locator(".tl-wide-asks .cd-card").first();
      await card.getByRole("button", { name: /^Always/ }).click();
      await pass(page, 300);
      const [open] = await boxes(page, ".tl-wide-asks .cd-card");
      assert.ok(open.y + open.height > before.y, "the form is not over the scale");
      assert.deepEqual(await scale(), before);
      assert.deepEqual(await stems(page), []);
      // What it asks can be pressed: nothing of the board lies over it.
      const last = card.locator(".cd-rules button, .cd-rules input").last();
      await last.click({ trial: true });
      await page.keyboard.press("Escape");
      await pass(page, 300);
      assert.equal((await stems(page)).length, 2);
    }));

  test("a denial takes its reason and sends it", () =>
    open({ scene: "pro-wide", answers: ANSWERS }, async (view, page) => {
      const card = page.locator(".tl-wide-asks .cd-card").first();
      await card.getByRole("button", { name: /^Deny/ }).click();
      await pass(page, 500);
      const field = card.getByRole("textbox");
      await field.fill("No new packages");
      await field.press("Enter");
      await settled(view);
      const [answer] = await sent(view, "approval.decide");
      assert.equal(answer.approval, "r-dep");
      assert.equal(answer.decision, "deny");
      assert.match(JSON.stringify(answer), /No new packages/);
    }));

  test("Tab goes through the cards, then the board, then the bar", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      await page.locator(".tl-wide-asks").evaluate((one) => {
        one.tabIndex = -1;
        one.focus();
      });
      const seen = [];
      for (let i = 0; i < 80; i += 1) {
        await page.keyboard.press("Tab");
        const where = await page.evaluate(() => {
          const { activeElement: one } = document;
          if (one?.closest(".tl-wide-asks")) return "cards";
          if (one?.closest(".tl-wide-board")) return "board";
          if (one?.closest(".tl-wide-foot")) return "bar";
          return one?.closest(".tl-wide") ? null : "out";
        });
        if (where === "out") break;
        if (where && seen.at(-1) !== where) seen.push(where);
      }
      assert.deepEqual(seen, ["cards", "board", "bar"]);
    }));

  test("a low window keeps them whole and lets the board scroll", () =>
    open({ scene: "pro-wide", size: { width: 960, height: 520 } }, async (_, page) => {
      const cards = await boxes(page, ".tl-wide-asks .cd-card");
      const [column] = await page
        .locator(".tl-wide-asks")
        .evaluateAll((all) => all.map((one) => [one.scrollHeight, one.clientHeight]));
      assert.ok(column[0] <= column[1], `${column}`);
      const [foot] = await boxes(page, ".tl-wide-foot");
      for (const { y, height } of cards) assert.ok(y + height < foot.y);
      const rows = page.locator(".tl-wide-board .tl-rows");
      assert.ok(await rows.evaluate((one) => one.scrollHeight > one.clientHeight));
      await assertClear(page);
    }));

  test("nothing moves for a person who asked for less motion", () =>
    open({ scene: "pro-wide", motion: false }, async (_, page) => {
      const moving = await page.evaluate(() =>
        document
          .getAnimations()
          .filter(({ effect }) => effect?.target?.closest(".tl-wide"))
          .map(({ effect }) => effect.target.className),
      );
      assert.deepEqual(moving, []);
    }));
});

// ---- the lines ------------------------------------------------------------------------------------

/** Each line ends at the right edge of the piece of its request, in the middle of its height. */
async function assertEnds(page) {
  const requests = new Map((await requestsOf(page)).map((one) => [one.id, one.step]));
  const lines = await stems(page);
  for (const { about, spots } of lines) {
    const step = requests.get(about);
    const [piece] = await boxes(page, `[data-look="asks"][data-step="${step}"]`);
    const [x, y] = spots.at(-1);
    near(x, piece.x + piece.width, 2.5);
    near(y, piece.y + piece.height / 2);
    // It begins at its card.
    const card = (await boxes(page, `.cd-card[data-request="${about}"]`))[0];
    const [cx, cy] = spots[0];
    const isAtSide = Math.abs(cx - card.x) <= 1 && cy > card.y && cy < card.y + card.height;
    const isAtFoot =
      Math.abs(cy - card.y - card.height) <= 1 && cx > card.x && cx < card.x + card.width;
    assert.ok(isAtSide || isAtFoot, `${about} begins at ${spots[0]}`);
  }
  await assertClear(page);
  return lines.map(({ about }) => about);
}

describe("the lines", SOME, () => {
  test("run to the pieces that wait, the first out of the side and the second below", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      assert.deepEqual(await assertEnds(page), ["r-dep", CSV]);
      const [first, second] = await stems(page);
      near(first.spots[0][1], 100);
      const [, card] = await boxes(page, ".tl-wide-asks .cd-card");
      near(second.spots[0][1], card.y + card.height);
    }));

  for (const width of [1440, 1180, 960, 860])
    test(`follow their pieces when the board moves, at ${width}`, () =>
      open({ scene: "pro-wide", size: { width, height: 900 } }, async (view, page) => {
        const now = await page.evaluate(() => Date.now());
        // Now stands further left, further right, and in other scales.
        for (const [span, before] of [
          [50, 10],
          [50, 40],
          [25, 12],
          [120, 60],
        ]) {
          await choose(page, { span, from: now - before * MINUTE });
          await settled(view);
          const which = `${span} minutes from ${before} before now`;
          assert.deepEqual(await assertEnds(page), ["r-dep", CSV], which);
        }
        // Then the pieces that wait are not in what is seen.
        await choose(page, { span: 15, from: now - 40 * MINUTE });
        await settled(view);
        for (const { spots } of await stems(page)) {
          const [clock] = await boxes(page, ".tl-wide-board .tl-clock");
          assert.ok(spots.at(-1)[0] <= clock.x + clock.width + 1);
        }
      }));

  test("follow a piece in rows that scroll, and go with it when it is out of sight", () =>
    open({ scene: "pro-wide", size: { width: 1180, height: 520 } }, async (_, page) => {
      const rows = page.locator(".tl-wide-board .tl-rows");
      const scroll = async (to) => {
        await rows.evaluate((one, to) => (one.scrollTop = to), to);
        await pass(page, 100);
      };
      await scroll(20);
      assert.ok((await assertEnds(page)).includes(CSV));
      await scroll(10_000);
      assert.ok(!(await assertEnds(page)).includes("r-dep"));
    }));

  test("the plan's goes to its first step, that of a change is grey and goes to the first new one", async () => {
    await open({ scene: "pro-call" }, async (_, page) => {
      const [line, ...others] = await stems(page);
      assert.deepEqual([line.about, line.isGrey, others.length], ["plan", false, 0]);
      const ahead = await boxes(page, '[data-look="ahead"]');
      const first = ahead.toSorted((a, b) => a.x - b.x || a.y - b.y)[0];
      near(line.spots.at(-1)[0], first.x, 2.5);
      near(line.spots.at(-1)[1], first.y + first.height / 2);
    });
    await open({ scene: "pro-change" }, async (_, page) => {
      const [line, ...others] = await stems(page);
      assert.deepEqual([line.about, line.isGrey, others.length], ["changed", true, 0]);
      near(line.spots[0][1], 126);
      const added = page.locator('[data-look="ahead"]', { hasText: "표를 한 번에 출력" });
      const { x, y, height } = await added.first().boundingBox();
      near(line.spots.at(-1)[0], x, 2.5);
      near(line.spots.at(-1)[1], y + height / 2);
    });
  });

  test("a request to apply has none", () =>
    open({ scene: "pro-wide" }, async (view, page) => {
      await change(view, (all) => {
        const [dep] = all.filter(({ id }) => id === "r-dep");
        const file = { path: "src/budget.mjs", added: 3, removed: 1, reason: null };
        const detail = {
          ...{ kind: "apply", run: "run-all", files: [file], checks: dep.title },
          ...{ changed: false, shared: [], blocked: null },
        };
        const apply = { ...dep, id: "run-all", kind: "apply", via: "run", detail };
        return [{ ...apply, can: ["allow", "later"], offers: [] }];
      });
      assert.deepEqual(await cardsOf(page), ["run-all"]);
      assert.deepEqual(await stems(page), []);
    }));

  test("nobody hears of them", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      const box = page.locator(".tl-wide-stems");
      assert.equal(await box.getAttribute("aria-hidden"), "true");
      assert.equal(await box.evaluate((one) => getComputedStyle(one).pointerEvents), "none");
    }));
});

// ---- the bar --------------------------------------------------------------------------------------

describe("the bar", SOME, () => {
  test("shows everything up to three minutes after the end, and goes back to now", () =>
    open({ scene: "pro-wide" }, async (view, page) => {
      await button(page, timeBoard["board.all"]).click();
      await settled(view);
      const [span, from] = [await chosen(page, "span"), await chosen(page, "from")];
      // The plan began at 13:50 and is expected to end at 14:52.
      const minutes = (at) => new Date(at).getMinutes() + 60 * new Date(at).getHours();
      assert.equal(minutes(from), 13 * 60 + 50);
      near(span, 65, 1);
      const [clock] = await boxes(page, ".tl-wide-board .tl-clock");
      const [end] = await boxes(page, ".tl-wide-board .tl-done");
      assert.ok(end.x > clock.x && end.x < clock.x + clock.width);
      assert.deepEqual(await assertEnds(page), ["r-dep", CSV]);

      await button(page, ["Back to now"]).click();
      assert.equal(await chosen(page, "from"), null);
    }));

  test("the workbench comes back", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      await button(page, timeWide["time.wide.back"]).click();
      await page.locator(".tl-bench").waitFor();
      assert.equal(await page.locator(".tl-wide").count(), 0);
      assert.equal(await chosen(page, "wide"), false);
    }));

  test("the request of another project opens that project", () =>
    open({ scene: "pro-wide" }, async (view, page) => {
      const other = page.locator(".tl-wide-other");
      assert.match(await other.innerText(), /shop-web, Run npm run migrate\?/);
      await other.click();
      const settings = (await view.acts("settings")).map(({ change }) => change.project);
      assert.deepEqual(settings.filter(Boolean), ["w-shop-web"]);
      assert.notEqual(HERE, "w-shop-web");
    }));

  test("says whose chat it is, shorter in a narrow window, where the zoom has no slider", () =>
    open({ scene: "pro-wide" }, async (_, page) => {
      const says = page.locator(".tl-wide-follow b");
      const slider = page.locator(".tl-wide-foot").getByRole("slider");
      assert.equal(await says.innerText(), "Following the Claude Code chat");
      assert.ok(await slider.isVisible());
      await page.setViewportSize({ width: 1100, height: 900 });
      await pass(page, 200);
      assert.equal(await says.innerText(), "Claude Code");
      await page.setViewportSize({ width: 860, height: 900 });
      await pass(page, 200);
      assert.equal(await slider.isVisible(), false);
      const [foot] = await boxes(page, ".tl-wide-foot");
      assert.equal(foot.height, 52);
      for (const { x, y, width, height } of await boxes(page, ".tl-wide-foot > *")) {
        assert.ok(x >= 0 && x + width <= 860);
        assert.ok(y >= foot.y && y + height <= foot.y + 52);
      }
    }));

  test("names work that was started in LEMON, with no way to the settings", () =>
    open(
      {
        scene: "pro-wide",
        change: (sample) => sample.state.calls.forEach((call) => (call.origin = "app")),
      },
      async (_view, page) => {
        const bar = page.locator(".tl-wide-foot");
        assert.match(await bar.innerText(), /^Work started in LEMON/);
        assert.equal(await bar.getByRole("button", { name: "Connect in Settings" }).count(), 0);
      },
    ));

  test("has what goes on with a conversation that ended, in the bar and on its card", () =>
    open({ scene: "pro-ended" }, async (view, page) => {
      const card = page.locator(".tl-wide-asks .tl-chg");
      const controls = (within) => within.locator("[data-say-controls]");
      assert.equal(await controls(card).getAttribute("data-say-controls"), "claude-code/t1");
      assert.equal(await card.locator("code").count(), 0);
      // The other one works on, and the window follows it (scene/followed.ts).
      const bar = page.locator(".tl-wide-foot");
      assert.equal(await controls(bar).count(), 0);
      const calls = await page.evaluate(() => window.harness.sample.state.calls);
      const [{ ended }] = calls.filter((one) => one.ended);
      await view.put({
        calls: calls.map((one) => ({
          ...{ ...one, ended: one.ended ?? { ...ended, at: ended.at - MINUTE } },
          resume: one.resume ?? "codex resume t2",
        })),
      });
      await settled(view);
      assert.match(await bar.innerText(), /ended at 14:5\d/i);
      assert.equal(await controls(bar).getAttribute("data-say-controls"), "claude-code/t1");
      assert.equal(await controls(bar).getAttribute("data-small"), "true");
      assert.equal(await bar.getByRole("button", { name: /resume|command|copy/i }).count(), 0);
      assert.deepEqual(await view.acts("copy"), []);
    }));
});

// ---- nothing can be answered ----------------------------------------------------------------------

describe("nothing can be answered", SOME, () => {
  /** Presses what a card would hear: its keys work wherever the focus is. */
  async function assertDeaf(view) {
    for (const key of ["Alt+a", "Alt+d"]) await view.page.keyboard.press(key);
    await pass(view.page, 300);
    assert.deepEqual(await view.calls("approval.decide"), []);
    assert.deepEqual(await view.calls("coderun.resolve"), []);
  }

  test("at an earlier moment, until the person goes back to now", () =>
    open({ scene: "pro-rewind" }, async (view, page) => {
      assert.deepEqual(await cardsOf(page), []);
      assert.deepEqual(await stems(page), []);
      const then = page.locator(".tl-wide-then");
      assert.match(await then.innerText(), /Rewound to 14:18/);
      assert.match(await page.locator(".tl-wide-board").innerText(), /14:31 now/);
      await assertDeaf(view);
      await then.getByRole("button", { name: "Back to now" }).click();
      await settled(view);
      assert.equal(await chosen(page, "at"), null);
      assert.deepEqual(await cardsOf(page), ["r-dep", CSV]);
      assert.deepEqual(await assertEnds(page), ["r-dep", CSV]);
    }));

  test("the bar says that the files went back to the earlier moment", () =>
    open({ scene: "pro-rewind" }, async (view, page) => {
      await pass(page, 500);
      await settled(view);
      const then = page.locator(".tl-wide-then");
      await then.getByRole("button", { name: "Go back to here", exact: true }).click();
      await settled(view);
      assert.equal(await chosen(page, "at"), null);
      assert.equal((await view.calls("revert.apply")).length, 1);
      assert.match(await page.locator(".tl-wide-foot").innerText(), /Went back to 14:18/);
    }));

  test("while the host is away, and the bar has the way to it", () =>
    open({ scene: "pro-offline" }, async (view, page) => {
      assert.deepEqual(await cardsOf(page), ["r-dep", CSV]);
      const answers = page.locator(
        ".tl-wide-asks .cd-end button, .tl-wide-asks .cd-answers button",
      );
      assert.ok((await answers.count()) > 0);
      for (const one of await answers.all())
        assert.ok(await one.evaluate((it) => it.matches(":disabled, [aria-disabled='true']")));
      await assertDeaf(view);
      const bar = page.locator(".tl-wide-foot");
      assert.match(await bar.innerText(), /No updates since 14:31/);
      await bar.getByRole("button", { name: "Reconnect now" }).click();
      assert.equal((await view.acts("start")).length, 1);
    }));
});
