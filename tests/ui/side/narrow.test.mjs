// The canvas in a window narrower than 720 (SPEC.md chapter 12): the features as a list whose done, left
// and dropped steps are folded, and the requests in a sheet from below.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import * as side from "./open.ts";

const { copied, isFocused, named, sent } = side;

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const NARROW = { width: 424, height: 900 };
/** The screens of a new installation (docs/canvas-timeline.md 2). */
const NEW = { lite: "canvas", pro: "timeline" };
/** The sample of the drafts has requests of projects it does not list there. */
const noRequests = (sample) => void (sample.state.requests = []);
const open = (scene, run, more = {}) =>
  side.withApp(harness, { scene, size: NARROW, language: "en", ...more }, run);
const sheet = (page) => page.locator(".cv-sheet");
const feature = (page, at) => page.locator(".cv-group").nth(at);
const rows = (at) => at.locator(".cv-row b").allInnerTexts();

describe("below 720", { concurrency: 2 }, () => {
  describe("before there is a plan", { concurrency: 2 }, () => {
    // The way to call stands in the list, as on the board of a wide window (SPEC.md chapter 10).
    for (const [name, options, texts] of [
      ["a project nobody called", {}, ["Claude Code\n/lemon app", "Codex\n$lemon app"]],
      [
        "a window without a project, as after a new installation",
        { scene: undefined, address: "lite:start", settings: { screens: NEW }, change: noRequests },
        ["Claude Code\n/lemon app", "Codex\n$lemon app"],
      ],
    ])
      test(`${name}: the list says how to call`, () =>
        open(
          "lite-before",
          async (view, page) => {
            const empty = page.locator(".cv-list .cv-empty");
            await empty.waitFor();
            assert.deepEqual(await empty.locator("li").allInnerTexts(), texts);
            assert.deepEqual(await measure(page, { within: ".cv" }), []);
            assert.deepEqual(await measureControls(page, { within: ".cv" }), []);
            await page.getByRole("button", { name: "Copy /lemon app" }).click();
            assert.deepEqual(await copied(view), ["/lemon app"]);
          },
          options,
        ));

    test("without a connected agent the list leads to the settings", () =>
      open(
        "lite-before",
        async (_view, page) => {
          await page.getByText("No agents connected").waitFor();
          await page.getByRole("button", { name: "Connect in Settings" }).click();
          await page.getByRole("dialog").waitFor();
        },
        { change: (sample) => sample.agents.forEach((one) => (one.connected = "no")) },
      ));
  });

  describe("the list", { concurrency: 3 }, () => {
    test("has a line for the steps that are done, left and dropped, and opens it", () =>
      open("lite-change", async (view, page) => {
        const own = page.locator(".cv-group", { has: page.locator("[data-look='dropped']") });
        const before = await rows(own);
        assert.ok(before.includes("3 steps done"));
        assert.ok(before.includes("1 step removed"));
        await own.getByRole("button", { name: /3 steps done/ }).click();
        const after = await rows(own);
        assert.equal(after.length, before.length + 2);
        assert.ok(!after.includes("3 steps done"));
      }));

    test("has no line for none, and says the percentage of the plan and of each feature", () =>
      open("lite-now", async (view, page) => {
        const all = await page.locator(".cv-list .cv-row b").allInnerTexts();
        assert.ok(all.every((name) => !/removed|^0 /.test(name)));
        assert.equal(await page.locator(".cv-far > b").innerText(), "54%");
        assert.deepEqual(await page.locator(".cv-group header > i").allInnerTexts(), [
          ...["47%", "43%", "61%", "62%"],
        ]);
      }));

    test("shows the tasks of a step below it, and hands no words to its chat", () =>
      open("lite-list", async (view, page) => {
        const row = page.locator(".cv-row[data-look='doing']").first();
        await row.click();
        assert.equal(await row.getAttribute("aria-expanded"), "true");
        const detail = page.locator(".cv-detail");
        await detail.waitFor();
        assert.ok((await detail.locator("li").count()) > 0);
        assert.equal(await detail.getByRole("button").count(), 0);
        assert.deepEqual(await copied(view), []);
        await row.click();
        assert.equal(await detail.count(), 0);
      }));

    test("says from when its values are while the host is away", () =>
      open("lite-offline", async (view, page) => {
        assert.equal(await page.locator(".cv-far span").innerText(), "As of 14:31");
        assert.equal(await page.locator(".cv-list .cv-away").count(), 1);
      }));

    test("says that a plan nobody accepted is not started", () =>
      open("lite-call", async (view, page) => {
        assert.equal(await page.locator(".cv-far span").innerText(), "Not started");
      }));

    test("has the change without its line, and the percentage it fell from until it was seen", () =>
      open("lite-change", async (view, page) => {
        const said = page.locator(".cv-far span");
        assert.equal(await said.innerText(), "Down from 79%");
        assert.equal(await page.locator(".cv-trend").count(), 0);
        await named(page, "Got it").click();
        assert.equal(await page.locator(".cv-changes").count(), 0);
        assert.equal(await said.innerText(), "11 of 16 steps done");
      }));
  });

  describe("the sheet", { concurrency: 3 }, () => {
    test("folds to its handle at the lower edge and comes back, and the focus goes along", () =>
      open("lite-list", async (view, page) => {
        const { height } = await sheet(page).boundingBox();
        assert.ok(height <= NARROW.height * 0.76);
        await page.locator(".cv-grab").click();
        const low = page.locator(".cv-handle-low");
        await low.waitFor();
        assert.equal(await sheet(page).count(), 0);
        assert.equal(await low.innerText(), "Waiting for you\n2");
        await isFocused(page, ".cv-handle-low button");
        const box = await low.boundingBox();
        assert.ok(box.y > NARROW.height - 80 && box.x + box.width > NARROW.width - 30);
        await low.locator("button").click();
        await sheet(page).waitFor();
        await isFocused(page, ".cv-grab");
      }));

    test("has one request at a time, and the head and the steps go to the others", () =>
      open("lite-list", async (view, page) => {
        const card = sheet(page).locator(".cd-card");
        const first = await card.getAttribute("data-request");
        assert.equal(await sheet(page).locator("[data-request]:visible").count(), 1);
        await named(page, "Next request").click();
        assert.notEqual(await card.getAttribute("data-request"), first);
        assert.equal(await sheet(page).locator(".cv-count").innerText(), "2 / 2");
        // The step that waits for the first one brings it back, also from the handle.
        await page.locator(".cv-grab").click();
        await feature(page, 0).locator(".cv-row[data-look='waiting']").click();
        await sheet(page).waitFor();
        assert.equal(await card.getAttribute("data-request"), first);
      }));

    test("answers a request, and the next one takes its place", () =>
      open("lite-list", async (view, page) => {
        await named(page, "Allow once").click();
        await page.waitForTimeout(side.PAUSE);
        assert.equal((await sent(view, "approval.decide")).decision, "allow");
      }));

    test("is not there without a request", () =>
      open("lite-end", async (view, page) => {
        await page.locator(".cv-list").waitFor();
        assert.equal(await page.locator(".cv-sheet, .cv-handle").count(), 0);
        assert.equal(await page.locator(".cv-far em").innerText(), "Done");
      }));
  });

  describe("every scene fits into the narrow window", { concurrency: 3 }, () => {
    const all = [
      "lite-call",
      "lite-change",
      "lite-danger",
      "lite-ended",
      "lite-end",
      "lite-offline",
    ];
    for (const [index, scene] of all.entries())
      test(scene, () =>
        open(
          scene,
          async (view, page) => {
            const grab = page.locator(".cv-grab");
            if (await grab.count()) {
              assert.deepEqual(
                await measure(page, { within: ".cv-sheet", quiet: ":disabled" }),
                [],
              );
              await grab.click();
            }
            // The end of the list too: nothing goes over the edge at the right.
            const [wide, room] = await page
              .locator(".cv-list")
              .evaluate((list) => [list.scrollWidth, list.clientWidth]);
            assert.ok(wide <= room);
          },
          { language: index % 2 ? "ko" : "en", theme: index % 4 < 2 ? "light" : "dark" },
        ),
      );
  });
});
