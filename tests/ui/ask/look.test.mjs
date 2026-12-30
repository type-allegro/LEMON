// The view of a request as it stands in the window: in both languages and both kinds of brightness and
// at every width each text can be read, and what is drawn is what the scene says.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { clipsOf } from "../../../ui/scene/clips.ts";
import { sceneNow } from "../../../ui/scene/scene.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { storyOf } from "../story/host.ts";
import { button, changed, choose, DANGER, DEP, ROOT, root, row, withAsk } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Every text can be read, and nothing is wider than the window. */
async function canBeRead(page) {
  assert.deepEqual(await measure(page, { within: ROOT, quiet: ":disabled" }), []);
  assert.deepEqual(await measureControls(page, { within: ROOT }), []);
  const wide = await page
    .locator(`${ROOT}, .tl-ask-view`)
    .evaluateAll((all) => all.map((one) => one.scrollWidth - one.clientWidth));
  assert.ok(Math.max(...wide) <= 1, `It is wider than the window: ${wide}`);
}

/** Boxes of the view that may not lie on each other: the pieces, the answers, the end and the names. */
async function nothingOverlaps(page) {
  const over = await page.evaluate(() => {
    const all = [
      ...document.querySelectorAll(
        ".tl-ask-card, .tl-ask .tl-clip, .tl-ask-answers > *, .tl-ask-end > span, .tl-ask-name",
      ),
    ].map((one) => [one.className || one.tagName, one.getBoundingClientRect()]);
    return all.flatMap(([name, a], i) =>
      all.slice(i + 1).flatMap(([other, b]) => {
        const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return wide > 1 && high > 1 ? [`${name} on ${other}`] : [];
      }),
    );
  });
  assert.deepEqual(over, []);
}

describe("the view of a request can be read", { concurrency: 6 }, () => {
  for (const language of ["en", "ko"])
    for (const theme of ["light", "dark"])
      for (const width of [1440, 1180, 900, 600])
        test(`${width} px, ${language}, ${theme}`, () =>
          withAsk(
            harness,
            { language, theme, size: { width, height: 900 } },
            async (_view, page) => {
              await canBeRead(page);
              await nothingOverlaps(page);
            },
          ));

  for (const [width, height] of [
    [1920, 1080],
    [1440, 560],
    [900, 560],
    [360, 640],
  ])
    test(`${width} x ${height}`, () =>
      withAsk(harness, { size: { width, height } }, async (_view, page) => {
        await canBeRead(page);
        await nothingOverlaps(page);
        // What does not fit is reached by scrolling.
        const last = root(page).getByRole("textbox");
        await last.scrollIntoViewIfNeeded();
        const [box, bar] = [await last.boundingBox(), await page.locator(".tl-foot").boundingBox()];
        assert.ok(box.y + box.height <= bar.y + 1, "The last answer is hidden by the bar");
      }));

  for (const width of [1440, 900, 600])
    test(`with the rules, ${width} px`, () =>
      withAsk(harness, { size: { width, height: 900 } }, async (_view, page) => {
        await button(page, "Always allow").click();
        await root(page).getByRole("radio").first().waitFor();
        await canBeRead(page);
        await nothingOverlaps(page);
      }));

  for (const width of [1440, 900, 600])
    test(`a command that cannot be undone, ${width} px`, () =>
      withAsk(
        harness,
        { scene: "pro-danger", size: { width, height: 900 } },
        async (_view, page) => {
          await canBeRead(page);
          await nothingOverlaps(page);
        },
      ));

  for (const width of [1180, 600])
    test(`without the host, ${width} px`, () =>
      withAsk(harness, { size: { width, height: 900 } }, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        await root(page).getByText("No updates since 14:31").waitFor();
        await canBeRead(page);
        await nothingOverlaps(page);
      }));
});

// ---- what is drawn -----------------------------------------------------------------------------

/** The scene of the story, worked out here from what the host says. */
function sceneOf(name) {
  const { sample, host } = storyOf(name, "en");
  const { requests, calls } = sample.state;
  const { project } = requests.find(({ id }) => id === DEP || id === DANGER);
  const isHere = (one) => one.project === project;
  const { events } = host.answer("app.events", { project, limit: 5000 }).result;
  const told = {
    ...{ project, plan: sample.plans[project], events, whole: true, changes: [] },
    calls: calls.filter(isHere),
    requests: requests.filter((one) => isHere(one) && one.state === "open"),
  };
  const scene = sceneNow(told, sample.now);
  return { scene, clips: clipsOf(told, scene) };
}
const clock = (at) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The pieces of a row: what each says, and where it stands. */
const piecesOf = (page, name) =>
  row(page, name)
    .locator("[data-look]")
    .evaluateAll((all) =>
      all.map((one) => {
        const { left, right, top, bottom } = one.getBoundingClientRect();
        const words = one.getAttribute("aria-label");
        return {
          look: one.dataset.look,
          role: one.getAttribute("role"),
          words,
          left,
          right,
          top,
          bottom,
        };
      }),
    );

describe("what is drawn is what the scene says", { concurrency: 6 }, () => {
  test("the request with its facts, and the steps that wait", () =>
    withAsk(harness, {}, async (_view, page) => {
      const { scene } = sceneOf("pro-ask");
      const { blocks, request } = scene.requests.find(({ id }) => id === DEP);
      const nameOf = (id) => scene.steps.find((step) => step.id === id).name;
      const card = root(page).getByRole("article", { name: "Install date-fns?" });
      assert.equal(await card.locator("code").first().innerText(), request.detail.command);
      assert.ok((await card.innerText()).includes(`“${request.detail.reason}”`));
      assert.match(await card.innerText(), /Claude Code, .+\n+paused 2 min/);
      const facts = await card
        .locator("dl > div")
        .evaluateAll((all) => all.map((one) => [...one.children].map((part) => part.textContent)));
      assert.deepEqual(facts, [
        ["Connects to", "registry.npmjs.org"],
        ["Files changed", request.detail.files.map(({ path }) => path).join(", ")],
        ["To undo", "Files yes, the package stays"],
        ["Steps waiting", `${nameOf(blocks[0])} and ${blocks.length - 1} more`],
      ]);
    }));

  test("the first row ends at the end of the answer, the second has nothing after now", () =>
    withAsk(harness, {}, async (_view, page) => {
      const { scene } = sceneOf("pro-ask");
      const { blocks, step, call } = scene.requests.find(({ id }) => id === DEP);
      const end = clock(scene.end.answered[DEP]);
      await row(page, "If you allow").getByText(`Ends ${end}`).waitFor();
      assert.equal(await row(page, "If you allow").locator(".tl-ask-end").innerText(), end);
      await row(page, "If you deny").getByText("No estimate received").waitFor();
      assert.equal(await row(page, "If you deny").locator(".tl-ask-end").count(), 0);

      const [allow, deny] = [
        await piecesOf(page, "If you allow"),
        await piecesOf(page, "If you deny"),
      ];
      const line = await page.locator(".tl-ask-now").boundingBox();
      const isAhead = ({ look }) => look === "ahead";
      // Each step that waits, by its name with its time, and none of the others.
      const expected = [step, ...blocks].map((id) => {
        const { begin, end } = scene.end.steps[id];
        const { name } = scene.steps.find((one) => one.id === id);
        return `${name}, Estimate, ${clock(begin)} ~ ${clock(end)}`;
      });
      assert.deepEqual(
        allow
          .filter(isAhead)
          .map(({ words }) => words)
          .sort(),
        expected.sort(),
      );
      for (const { left } of allow.filter(isAhead)) assert.ok(left >= line.x);
      // The same past in both, up to now.
      const past = allow.filter((one) => !isAhead(one));
      assert.deepEqual(
        deny.map(({ words }) => words),
        past.map(({ words }) => words),
      );
      for (const { right } of deny) assert.ok(right <= line.x + 1);
      assert.deepEqual(past.at(-1).look, "asks");
      // The last work of the conversation that asks is seen.
      const { clips } = sceneOf("pro-ask");
      const works = clips.done.filter((one) => one.call === call && one.kind === "work");
      const last = works.findLast(({ from, to }) => to - from >= 1000);
      assert.ok(
        past.some(({ words }) => words.endsWith(`${clock(last.from)} ~ ${clock(last.to)}`)),
      );
      // A press on a piece opens nothing here, so none is a button.
      assert.ok([...allow, ...deny].every(({ role }) => role === "img"));
    }));

  test("the answers begin with the first step to come", () =>
    withAsk(harness, { language: "ko" }, async (_view, page) => {
      const first = await page.locator('.tl-ask [data-look="ahead"]').first().boundingBox();
      for (const name of ["이번만 허용", "거부"]) {
        const one = await button(page, new RegExp(`^${name}`)).boundingBox();
        assert.ok(Math.abs(one.x - first.x) <= 1, `${name}: ${one.x}, ${first.x}`);
        assert.ok(one.y > first.y + first.height);
      }
    }));

  test("a plan without an end says so, and no line stands at it", () =>
    withAsk(
      harness,
      {
        change(sample) {
          // Nobody said how long a step takes, and none is done to tell it from.
          for (const plan of Object.values(sample.plans))
            for (const step of plan.steps)
              Object.assign(step, {
                minutes: null,
                ...(step.state === "done" && { started: null }),
              });
        },
      },
      async (_view, page) => {
        await row(page, "If you allow").getByText("End time unknown").waitFor();
        assert.equal(await page.locator(".tl-ask-end").count(), 0);
        await canBeRead(page);
      },
    ));

  test("what cannot be undone has its warning, and the end of its plan", () =>
    withAsk(harness, { scene: "pro-danger" }, async (_view, page) => {
      const { scene } = sceneOf("pro-danger");
      await root(page).getByText("Deletes 42 files").waitFor();
      await row(page, "If you allow")
        .getByText(`Ends ${clock(scene.end.answered[DANGER])}`)
        .waitFor();
    }));

  test("the bar names the agent when all estimates are its own, and none otherwise", () =>
    withAsk(harness, {}, async (view, page) => {
      const bar = root(page).locator(".tl-foot");
      assert.match(await bar.innerText(), /Times are the plan’s estimates\s+Estimate/);
      const { sample } = storyOf("pro-ask", "en");
      const [id, plan] = Object.entries(sample.plans).find(([, { steps }]) =>
        steps.some((step) => step.id === sceneOf("pro-ask").scene.requests[0].step),
      );
      const { call } = sceneOf("pro-ask").scene.requests.find((one) => one.id === DEP);
      const steps = plan.steps.map((step) => ({ ...step, by: { ...step.by, conversation: call } }));
      await view.put({}, { [id]: { ...plan, seq: plan.seq + 1, steps } });
      await bar.getByText("Times are Claude’s estimates").waitFor();
    }));

  test("in a narrow window the request is first, then each answer with what is to come", () =>
    withAsk(harness, { size: { width: 600, height: 900 } }, async (_view, page) => {
      const tops = [];
      for (const part of [".tl-ask-card", ".tl-ask-option >> nth=0", ".tl-ask-option >> nth=1"])
        tops.push((await page.locator(part).boundingBox()).y);
      assert.deepEqual(
        tops,
        [...tops].sort((a, b) => a - b),
      );
      assert.equal((await piecesOf(page, "If you allow")).length, 4);
      assert.equal((await piecesOf(page, "If you deny")).length, 0);
    }));

  test("the facts stand below the command in a window narrower than 1180 px", async () => {
    for (const [width, isBelow] of [
      [1180, false],
      [1179, true],
    ])
      await withAsk(harness, { size: { width, height: 900 } }, async (_view, page) => {
        const command = await page.locator(".tl-ask .cd-command").boundingBox();
        const facts = await page.locator(".tl-ask .cd-known").boundingBox();
        assert.equal(facts.y >= command.y + command.height, isBelow);
      });
  });

  test("a request without a conversation is that of its step", () =>
    withAsk(
      harness,
      { change: changed(DEP, (request) => (request.call = null)) },
      async (_view, page) => {
        const pieces = await piecesOf(page, "If you deny");
        assert.ok(pieces.some(({ look }) => look === "work"));
      },
    ));

  test("an earlier moment has what was done until then", () =>
    withAsk(harness, {}, async (_view, page) => {
      const { scene } = sceneOf("pro-ask");
      await choose(page, { at: scene.at - 20 * 60_000 });
      await page
        .locator(".tl-ask-now")
        .getByText(clock(scene.at - 20 * 60_000))
        .waitFor();
      for (const name of ["If you allow", "If you deny"]) {
        const pieces = await piecesOf(page, name);
        assert.ok(pieces.length > 0);
        assert.ok(pieces.every(({ look }) => look !== "ahead" && look !== "asks"));
      }
      await canBeRead(page);
      await nothingOverlaps(page);
    }));
});
