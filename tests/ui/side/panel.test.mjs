// The panel beside the canvas (docs/canvas-timeline.md section 12, SPEC.md 7.2 and 7.6): it folds, a
// request stands wide and is answered, and what is news goes when the person saw it or with the time.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import * as side from "./open.ts";

const { choose, chosen, copied, handle, isFocused, named, panel, sent } = side;

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (scene, run, more = {}) =>
  side.withSide(harness, { scene, language: "en", ...more }, run);
const headings = (page) =>
  panel(page)
    .locator(".cv-head h2, .cv-card h3, .cv-from b")
    .evaluateAll((all) => all.map((one) => one.textContent));
/** Changes the state of the host as it does, with the news of it. */
const change = async (view, make) => {
  const state = await view.page.evaluate(() => window.harness.sample.state);
  await view.put(make(state));
  await view.page.waitForTimeout(50);
};

describe("beside the canvas", { concurrency: 2 }, () => {
  describe("the panel", { concurrency: 3 }, () => {
    test("folds to its handle at the same place and comes back, and the focus goes along", () =>
      open("lite-now", async (view, page) => {
        const before = await panel(page).boundingBox();
        await named(page, "Collapse panel").click();
        await handle(page).waitFor();
        assert.equal(await panel(page).count(), 0);
        assert.equal(await handle(page).innerText(), "Waiting for you\n2");
        await isFocused(page, ".cv-handle button");
        const small = await handle(page).boundingBox();
        assert.ok(Math.abs(small.x + small.width - (before.x + before.width)) <= 2);
        assert.ok(Math.abs(small.y - before.y) <= 2);
        await page.keyboard.press("Enter");
        await panel(page).waitFor();
        await isFocused(page, ".cv-panel [aria-label='Collapse panel']");
      }));

    test("is not there when nothing waits, went wrong or changed", () =>
      open("lite-end", async (view, page) => {
        await panel(page).waitFor();
        await change(view, () => ({ requests: [] }));
        assert.equal(await page.locator(".cv-panel, .cv-handle").count(), 0);
      }));

    test("has the requests of its project, and those of others below under their name", () =>
      open("lite-now", async (view, page) => {
        const ids = await panel(page)
          .locator("[data-request]")
          .evaluateAll((all) => all.map((one) => one.dataset.request));
        const all = await page.evaluate(() => window.harness.sample.state.requests);
        const mine = all.filter(({ project }) => project === "w-expense-cli");
        const byAge = mine.toSorted((a, b) => a.at - b.at).map(({ id }) => id);
        assert.deepEqual(ids.slice(0, 2), byAge);
        assert.deepEqual(await headings(page), ["Waiting for you", "Requests from shop-web"]);
        // A press goes to that project and opens the request there.
        await panel(page).locator(".cv-from button").click();
        const [project, request] = await page.evaluate(() => {
          const { project, request } = window.useView.getState();
          return [project, request];
        });
        const other = all.find(({ id }) => id === request);
        assert.equal(project, other.project);
        assert.notEqual(project, "w-expense-cli");
      }));

    test("tells the board which request is under the pointer", () =>
      open("lite-now", async (view, page) => {
        await panel(page).locator(".cd-card h2, .cd-card h3").first().hover();
        const first = await panel(page).locator(".cd-card").first().getAttribute("data-request");
        assert.equal(await chosen(page, "hot"), first);
        await panel(page).locator(".cv-head h2").hover();
        assert.equal(await chosen(page, "hot"), null);
      }));
  });

  describe("a wide request", { concurrency: 3 }, () => {
    // Every request has a card of its own, and the wide one stands alone.
    const shown = (page) => panel(page).locator(".cd-card").first().getAttribute("data-request");
    const count = (page) => panel(page).locator(".cv-count").innerText();

    test("goes to the next and the previous one and round at the ends", () =>
      open("lite-now", async (view, page) => {
        const first = await shown(page);
        await choose(page, { wide: first });
        await page.locator(".cv-panel-wide").waitFor();
        assert.equal(await count(page), "1 / 2");
        await named(page, "Next request").click();
        const second = await shown(page);
        assert.notEqual(second, first);
        assert.equal(await count(page), "2 / 2");
        assert.equal(await chosen(page, "wide"), second);
        await named(page, "Next request").click();
        assert.equal(await shown(page), first);
        await named(page, "Previous request").click();
        assert.equal(await shown(page), second);
        // It has the whole panel.
        assert.deepEqual(await headings(page), ["Waiting for you"]);
      }));

    test("becomes small with its button and with Esc", () =>
      open("lite-now", async (view, page) => {
        for (const smaller of [
          () => named(page, "Collapse").click(),
          () => page.keyboard.press("Escape"),
        ]) {
          await choose(page, { wide: await shown(page) });
          await page.locator(".cv-panel-wide").waitFor();
          await smaller();
          await page.locator(".cv-panel:not(.cv-panel-wide)").waitFor();
          assert.equal(await chosen(page, "wide"), null);
        }
      }));

    test("is opened by the title of its card", () =>
      open("lite-now", async (view, page) => {
        await panel(page).locator(".cd-card [aria-expanded='false']").first().click();
        await page.locator(".cv-panel-wide").waitFor();
        assert.equal(await chosen(page, "wide"), await shown(page));
      }));

    test("that is gone leaves the panel as it was", () =>
      open("lite-now", async (view, page) => {
        const first = await shown(page);
        await choose(page, { wide: first });
        await page.locator(".cv-panel-wide").waitFor();
        await change(view, ({ requests }) => ({
          requests: requests.filter(({ project }) => project !== "w-expense-cli"),
        }));
        await page.locator(".cv-panel:not(.cv-panel-wide)").waitFor();
        assert.equal(await chosen(page, "wide"), null);
      }));
  });

  describe("a request", { concurrency: 3 }, () => {
    test("is allowed once in the panel, and the host is asked for that", () =>
      open("lite-now", async (view, page) => {
        const id = await panel(page).locator(".cd-card").first().getAttribute("data-request");
        await named(page, "Allow once").click();
        await page.waitForTimeout(side.PAUSE);
        const params = await sent(view, "approval.decide");
        assert.equal(params.decision, "allow");
        assert.ok(Object.values(params).includes(id));
      }));

    test("that cannot be undone is denied with its key", () =>
      open("lite-danger", async (view, page) => {
        await page.keyboard.press("Alt+D");
        await page.waitForTimeout(side.PAUSE);
        const calls = await view.calls("approval.decide");
        const typing = await page.locator(".cv-panel textarea").count();
        // The key denies, or asks for the reason first: it never allows.
        assert.ok(calls.every(({ decision }) => decision === "deny"));
        assert.ok(calls.length + typing > 0);
      }));
  });

  describe("a change of the plan", { concurrency: 3 }, () => {
    const isThere = async (page) => (await headings(page)).includes("Down from 79% to 75%");

    test("says what came and went and why, and what it does to the end", () =>
      open("lite-change", async (view, page) => {
        const kinds = await page.locator(".cv-changes em").allInnerTexts();
        assert.deepEqual(kinds, ["Added", "Added", "Removed"]);
        assert.equal(await page.locator(".cv-changes span").count(), 3);
        const why = await page.locator(".cv-why").innerText();
        assert.match(why, /because work was added.*later, from 14:53 to 14:56/);
        // The line begins with the plan and ends below the value it fell from.
        const [d, before, after] = await page.evaluate(() => [
          document.querySelector(".cv-trend-way").getAttribute("d"),
          Number(document.querySelector(".cv-trend-before").getAttribute("cy")),
          Number(document.querySelector(".cv-trend-after").getAttribute("cy")),
        ]);
        assert.ok(d.split("L").length > 5);
        assert.ok(after > before);
      }));

    test("goes when the person saw it, and stays away", () =>
      open("lite-change", async (view, page) => {
        assert.ok(await isThere(page));
        await named(page, "Got it").click();
        assert.deepEqual(await headings(page), ["Other projects", "Requests from shop-web"]);
        await named(page, "Collapse panel").click();
        await handle(page).locator("button").click();
        assert.equal(await isThere(page), false);
      }));

    test("goes by itself after five minutes", () =>
      open("lite-change", async (view, page) => {
        assert.ok(await isThere(page));
        const now = await page.evaluate(() => Date.now());
        await page.clock.setFixedTime(now + 6 * 60_000);
        await page.clock.runFor(61_000);
        await page.waitForFunction(() => !document.querySelector(".cv-changes"));
      }));
  });

  describe("what went wrong", { concurrency: 3 }, () => {
    test("a chat that ended goes on in LEMON", () =>
      open(
        "lite-ended",
        async (view, page) => {
          assert.deepEqual((await headings(page)).slice(0, 2), [
            "Stopped work",
            "Chat ended at 14:52",
          ]);
          assert.equal(await page.locator(".cv-command").count(), 0);
          await named(page, "Go on here").click();
          const { session } = await sent(view, "session.resume");
          const calls = await page.evaluate(() => window.harness.sample.state.calls);
          assert.ok(calls.some((call) => call.ended && call.session === session));
          assert.deepEqual(await copied(view), []);
        },
        { answers: { "session.resume": { result: {} } } },
      ));

    /** No message reaches the conversations, and those of the project connect by themselves or not. */
    const cannotGoOn =
      (joins) =>
      ({ state }) => {
        for (const call of state.calls) call.reach = { ...call.reach, send: "never" };
        for (const project of state.projects) project.joins = joins;
      };

    test("a chat that LEMON cannot go on with is followed by a new one, which connects by itself", () =>
      open(
        "lite-ended",
        async (view, page) => {
          const said = await page.locator(".cv-trouble p").innerText();
          assert.match(said, /A new chat in the same folder connects by itself/);
          // Nothing has to be typed for it, so no command stands there.
          assert.equal(await page.locator(".cv-command").count(), 0);
          assert.equal(await named(page, "Go on here").count(), 0);
          assert.equal(await page.locator(".cv-trouble").getByRole("button").count(), 0);
          assert.deepEqual(await copied(view), []);
        },
        { change: cannotGoOn(true) },
      ));

    test("where conversations are called by hand, the new one is called with the command of its agent", () =>
      open(
        "lite-ended",
        async (view, page) => {
          assert.match(await page.locator(".cv-trouble p").innerText(), /from a new chat/);
          assert.equal(await page.locator(".cv-command").innerText(), "/lemon app");
          assert.equal(await named(page, "Go on here").count(), 0);
          // The words are typed in that conversation, and no button copies them (docs/inside.md 1).
          assert.equal(await page.locator(".cv-trouble").getByRole("button").count(), 0);
          assert.deepEqual(await copied(view), []);
        },
        { change: cannotGoOn(false) },
      ));

    test("a host that is away says since when, and is called again", () =>
      side.withApp(harness, { scene: "lite-offline", language: "en" }, async (view, page) => {
        assert.equal(await page.locator(".cv-away b").innerText(), "No updates since 14:31");
        assert.equal(await named(page, "Allow once").isDisabled(), true);
        const before = (await view.acts("start")).length;
        await named(page, "Reconnect now").click();
        assert.equal((await view.acts("start")).length, before + 1);
        await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
        await page.waitForFunction(() => !document.querySelector(".cv-away"));
      }));
  });
});
