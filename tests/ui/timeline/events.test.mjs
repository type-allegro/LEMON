// The list of events (docs/desktop.md section 14.6) and the states of both tabs (12.5, 14).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { made, madeCall, madePlan, madeStep } from "../../../ui/pro/timeline/calc/madeEvents.ts";
import { at } from "../drafts.ts";
import { button, chosen, clock, pages, track, windows } from "./window.mjs";

const inWindow = windows();
const ASK = { address: "pro:ask" };
const NOW = at(871);
const PROJECT = "w-expense-cli";
const DAY = 1440;

const listed = async (options, run) =>
  inWindow(options, async (view, page) => {
    await page.getByRole("tab", { name: /Events|이벤트/ }).click();
    await page.getByRole("listbox", { name: /Events|이벤트/ }).waitFor();
    await run(view, page);
  });
const rows = (page) => page.locator(".timeline-event");
const texts = (page) =>
  rows(page).evaluateAll((all) =>
    all.map((row) => [...row.children].map((one) => one.textContent)),
  );
const marked = (page) => page.locator(".timeline-events [aria-selected=true]");
const line = (id, minute, more = {}) =>
  made(id, "edit", at(minute), {
    ...{ call: "claude-code/budget", step: "budget", prompt: null },
    text: { code: "event.line", args: { text: `src/${id}.mjs` }, text: `src/${id}.mjs` },
    ...more,
  });
const events = (all, more = false) => ({
  "app.events": { result: { seq: 1, events: all, more } },
});

describe("the list", { concurrency: 4 }, () => {
  test("has time, agent, kind, text and numbers, the newest first", () =>
    listed(ASK, async (view, page) => {
      const all = await texts(page);
      const times = all.map(([time]) => time);
      assert.deepEqual(times, [...times].sort().reverse());
      const checks = all.find(([, , kind, text]) => kind === "Checks" && text === "npm test");
      assert.match(checks.at(-1), /^\d+ passed$/);
      const edit = all.find(
        ([, , kind, text]) => kind === "Edit" && text === "src/commands/add.mjs",
      );
      assert.match(edit.at(-1), /^\+\d+/);
      assert.equal(await rows(page).first().getByRole("img", { name: "Cursor" }).count(), 1);
      // No head for today, which is above everything.
      assert.equal(await page.locator(".timeline-events-day").count(), 0);
    }));

  test("what failed, was not let through or ended unknown says so at the end of its row", async () => {
    const all = [
      line(1, 850, { kind: "read", ok: false }),
      line(2, 851, { ok: false, denied: true }),
      line(3, 852, { kind: "run", ok: false }),
      line(4, 853, { kind: "check", ok: false, tests: { passed: 3, total: 5 } }),
      line(5, 854, { kind: "run", ok: false, denied: true }),
      line(6, 855, { ok: true, lines: { added: 2, removed: 1 } }),
      // Nobody told how these two ended; the last one goes on.
      line(7, 856, { kind: "check", ok: null }),
      line(8, 857, { kind: "check", ok: null, tests: { passed: 5, total: 5 } }),
      line(9, 858, { kind: "check", ok: true }),
      line(10, 859, { kind: "check", ok: null, until: null }),
      // All of its tests passed, and the check failed: the coverage was too low.
      line(11, 860, { kind: "check", ok: false, tests: { passed: 5, total: 5 } }),
    ];
    const ends = (page) => texts(page).then((shown) => shown.map((row) => row.slice(2)));
    const code = (id) => `src/${id}.mjs`;
    await listed({ ...ASK, answers: events(all) }, async (view, page) => {
      assert.deepEqual(await ends(page), [
        ["Checks", code(11), "5 passed, failed"],
        ["Checks", code(10), ""],
        ["Checks", code(9), ""],
        ["Checks", code(8), "5 passed, result unknown"],
        ["Checks", code(7), "result unknown"],
        ["Edit", code(6), "+2 −1"],
        ["Run", code(5), "denied"],
        ["Checks", code(4), "2 failed, 3 passed"],
        ["Run", code(3), "failed"],
        ["Edit", code(2), "denied"],
        ["Read", code(1), "failed"],
      ]);
    });
    await listed({ ...ASK, language: "ko", answers: events(all) }, async (view, page) => {
      const words = (await ends(page)).map(([, , end]) => end);
      assert.equal(words[0], "5개 통과, 실패");
      assert.deepEqual(words.slice(3, 5), ["5개 통과, 결과 알 수 없음", "결과 알 수 없음"]);
      assert.deepEqual(words.slice(6), ["거부됨", "2개 실패, 3개 통과", "실패", "거부됨", "실패"]);
    });
  });

  test("marks the row at the line of time and brings it into sight", () =>
    listed(ASK, async (view, page) => {
      assert.equal(await marked(page).locator("time").textContent(), "14:30");
      await view.pro("showAt", at(850));
      await page.waitForFunction(
        () => document.querySelector(".timeline .ui-virtual").scrollTop > 0,
      );
      const time = await marked(page).locator("time").textContent();
      assert.ok(time <= "14:10" && time >= "14:08", time);
      const row = await marked(page).boundingBox();
      const box = await page.locator(".timeline .ui-virtual").boundingBox();
      assert.ok(row.y >= box.y && row.y + row.height <= box.y + box.height);
      await view.pro("showAt", null);
      await page.waitForFunction(
        () => document.querySelector(".timeline .ui-virtual").scrollTop === 0,
      );
    }));

  test("a click moves the line to the event and selects it, the arrows go on from there", () =>
    listed(ASK, async (view, page) => {
      const third = rows(page).nth(2);
      const [time] = await third.locator("time").allTextContents();
      await third.click();
      const { at: shown, selected } = await chosen(page);
      assert.equal(selected.kind, "event");
      assert.equal(await clock(page), time);
      assert.equal(await marked(page).locator("time").textContent(), time);
      await page.keyboard.press("ArrowDown");
      const next = await chosen(page);
      assert.ok(next.at <= shown && next.selected.id !== selected.id);
      await page.keyboard.press("ArrowUp");
      assert.deepEqual((await chosen(page)).selected, selected);
      await page.keyboard.press("Home");
      const { at: first } = await chosen(page);
      await page.keyboard.press("End");
      assert.equal((await chosen(page)).at, null);
      assert.ok(first < shown);
    }));

  test("goes through events of the same moment one by one", () =>
    listed(
      { ...ASK, answers: events([1, 2, 3, 4].map((id) => line(id, id === 1 ? 850 : 860))) },
      async (view, page) => {
        await page.getByRole("listbox").focus();
        const ids = [];
        for (let i = 0; i < 4; i++) {
          await page.keyboard.press("ArrowDown");
          ids.push((await chosen(page)).selected.id);
        }
        // The newest row is the one at now; from there it goes down.
        assert.deepEqual(ids, [3, 2, 1, 1]);
      },
    ));

  test("is filtered by agent and by kind, also when nothing is left", () =>
    listed(ASK, async (view, page) => {
      const choose = async (name, choice) => {
        await button(page, new RegExp(`^${name}:`)).click();
        await page.getByRole("menuitemcheckbox", { name: choice, exact: true }).click();
      };
      await choose("Agent", "Cursor");
      const own = await rows(page).count();
      assert.ok(own > 3);
      assert.equal(await rows(page).getByRole("img", { name: "Cursor" }).count(), own);
      await choose("Kind", "Read");
      assert.ok((await texts(page)).every(([, , kind]) => kind === "Read"));
      await choose("Kind", "Merge");
      assert.equal(await rows(page).count(), 0);
      assert.equal(await page.locator(".timeline-events-end").textContent(), "No such events");
      // The filter stays while the person looks at the tracks.
      await page.getByRole("tab", { name: "Timeline" }).click();
      await page.getByRole("tab", { name: "Events" }).click();
      await button(page, "Agent: Cursor").waitFor();
      await choose("Agent", "All agents");
      const [[, , kind]] = await texts(page);
      assert.equal(kind, "Merge");
    }));

  test("loads older events as it is scrolled and says where the record begins", () => {
    // The first page reaches back to the evening before, so nothing more is asked for by itself.
    const newest = Array.from({ length: 40 }, (_, i) => line(i + 100, i === 0 ? -60 : 800 + i));
    const older = Array.from({ length: 30 }, (_, i) => line(i + 1, 300 + i - 2 * DAY));
    return listed({ ...ASK, answers: pages(PROJECT, newest, older) }, async (view, page) => {
      const asked = async () =>
        (await view.calls("app.events")).filter(({ before }) => before !== undefined).length;
      const list = page.locator(".timeline .ui-virtual");
      const top = () => list.evaluate((box) => box.scrollTop);
      await list.evaluate((box) => box.scrollTo(0, 100));
      await page.waitForTimeout(100);
      assert.equal(await asked(), 0);
      await list.evaluate((box) => box.scrollTo(0, box.scrollHeight));
      const before = await top();
      await page.locator(".timeline-events-day", { hasText: "Dec 23" }).waitFor();
      assert.equal(await asked(), 1);
      assert.equal(await top(), before, "the list stays where it was");
      await list.evaluate((box) => box.scrollTo(0, box.scrollHeight));
      await page.getByText("The record begins here").waitFor();
      assert.equal(await rows(page).last().locator("time").textContent(), "05:00");
    });
  });

  test("stays where it is when something new comes above it, and shows it at the top", () =>
    listed(ASK, async (view, page) => {
      const list = page.locator(".timeline .ui-virtual");
      const add = (id) => view.happen([line(id, 871)]);
      await add(9001);
      await page.getByText("src/9001.mjs").waitFor();
      assert.equal(await list.evaluate((box) => box.scrollTop), 0);
      await list.evaluate((box) => box.scrollTo(0, 260));
      const seen = async () => {
        const { y } = await list.boundingBox();
        return page.evaluate(
          (at) => document.elementFromPoint(300, at).closest(".timeline-event").textContent,
          y + 13,
        );
      };
      const before = await seen();
      await add(9002);
      await page.waitForFunction(
        () => document.querySelector(".timeline .ui-virtual").scrollTop === 286,
      );
      assert.equal(await seen(), before);
    }));
});

describe("the states", { concurrency: 4 }, () => {
  test("nothing yet: both tabs say so", () =>
    inWindow({ address: "pro:empty" }, async (view, page) => {
      const words = "Work shows up here as it happens";
      assert.equal(await page.locator(".timeline-empty").textContent(), words);
      await page.getByRole("tab", { name: "Events" }).click();
      assert.equal(await page.locator(".timeline-events-end").textContent(), words);
    }));

  test("a conversation that ended with its work in progress has stopped", () =>
    inWindow({ address: "pro:ended" }, async (view, page) => {
      const head = track(page, "step:budget").getByRole("rowheader");
      assert.equal(await head.locator(".timeline-time").textContent(), "Stopped");
      assert.match(await head.getAttribute("aria-label"), /, Stopped$/);
    }));

  test("the events could not be read: why, and once more", () =>
    inWindow(
      { ...ASK, answers: { "app.events": { error: { message: "The journal is locked." } } } },
      async (view, page) => {
        const part = page.locator(".timeline");
        await part.getByText("The journal is locked.").waitFor();
        assert.equal(await part.getByRole("alert").count(), 0, "nobody pressed for it");
        await view.answer("app.events", events([line(1, 860)])["app.events"]);
        await part.getByRole("button", { name: "Try again" }).click();
        await track(page, "step:budget").waitFor();
      },
    ));

  test("a day that began before midnight shows where it turns", () =>
    inWindow(
      { ...ASK, answers: events([line(1, -30), line(2, 100), line(3, 860)]) },
      async (view, page) => {
        await view.pro("showAt", at(-20));
        await page.locator(".timeline-day", { hasText: "Dec 25" }).waitFor();
        assert.equal(await page.locator(".timeline-corner").textContent(), "Dec 24");
        assert.equal(await clock(page), "Dec 24 23:40");
        await view.pro("showAt", at(100));
        assert.equal(await page.locator(".timeline-corner").textContent(), "");
      },
    ));

  test("forty tracks scroll, with those that wait and run on top", () => {
    const steps = Array.from({ length: 40 }, (_, i) =>
      madeStep(`t${i}`, {
        state: i % 4 === 0 ? "doing" : "done",
        owners: [`codex/${i}`],
        started: at(700 + i),
        ended: i % 4 === 0 ? null : at(800 + i),
      }),
    );
    const all = steps.map(({ id }, i) =>
      line(i + 1, 700 + i, { step: id, call: `codex/${i}`, actor: "codex", until: at(701 + i) }),
    );
    return inWindow(
      {
        ...ASK,
        answers: events(all),
        change: (sample) => {
          sample.plans[PROJECT] = madePlan(steps, { workspace: PROJECT });
          sample.state.requests = [];
          sample.state.calls = steps
            .filter(({ state }) => state === "doing")
            .map(({ owners: [id] }) => madeCall(id, { project: PROJECT, state: "working" }));
        },
      },
      async (view, page) => {
        await page.locator("[data-track]").first().waitFor();
        const first = await page
          .locator("[data-track]")
          .evaluateAll((many) => many.map((one) => one.dataset.track));
        // Only what is on screen is on the page.
        assert.ok(first.length <= 7, `${first.length}`);
        assert.equal(first[0], "step:t0");
        assert.equal(first[1], "step:t4");
        assert.equal(await page.getByRole("grid").getAttribute("aria-rowcount"), "40");
        await page.locator(".timeline-list").evaluate((box) => box.scrollTo(0, box.scrollHeight));
        await track(page, "step:t1").waitFor();
      },
    );
  });

  test("while the host is away the time stands still", () =>
    inWindow(ASK, async (view, page) => {
      await view.send({ type: "host", host: { state: "away" } });
      await page.clock.setFixedTime(NOW + 600_000);
      await page.waitForTimeout(1200);
      assert.equal(await clock(page), "14:31");
      assert.equal(await page.locator(".timeline-line-time").textContent(), "14:31");
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await page.waitForFunction(
        () => document.querySelector(".timeline-clock").textContent === "14:41",
      );
    }));
});
