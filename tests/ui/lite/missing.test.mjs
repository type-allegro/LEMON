// What Lite says when something is missing or unusual (docs/desktop.md 8.4, 8.7, 11.1, 11.8, 11.9 and
// 14.2): no conversation, no agent, no plan, one step, 400 of them, a plan that is finished or gone.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dice, invented, plan as planOf, step } from "../map/plans.ts";
import { conversation, instructed, long, names80 } from "./table.ts";
import {
  MINUTE,
  PROJECT,
  alter,
  block,
  face,
  goTo,
  momentOf,
  places,
  rest,
  stepOf,
  windows,
} from "./window.mjs";

const inWindow = windows();
const NARROW = { width: 480, height: 640 };
const header = (page) => page.locator(".lite-head");
const line = (page) => page.locator(".lite-line");
const only =
  (plan) =>
  ({ plans, state }) => {
    plans[PROJECT] = plan;
    state.requests = [];
  };

describe("the start", { concurrency: 4 }, () => {
  const none = (connected) => (sample) => {
    sample.agents = sample.agents?.map((agent) => ({ ...agent, connected })) ?? [];
  };

  test("says how a conversation calls LEMON, and copies the command", () =>
    inWindow({ address: "lite:start" }, async (view, page) => {
      const card = page.locator(".lite-start");
      assert.match(await card.innerText(), /Call LEMON from your conversation/);
      assert.equal(await page.locator(".lite-panel").count(), 0);
      await card.getByRole("button").first().click();
      assert.equal((await view.acts("copy")).length, 1);
    }));

  test("without a connected agent it leads to the settings of the agents", () =>
    inWindow({ address: "lite:start", change: none("no") }, async (_view, page) => {
      await page.getByRole("button", { name: "Connect an agent" }).click();
      const settings = page.getByRole("dialog", { name: "Settings" });
      await settings.getByRole("region", { name: "Agents" }).waitFor();
    }));

  test("an agent that is not connected has the way there in the place of its command", () => {
    const change = (sample) => {
      sample.agents.find(({ agent }) => agent === "codex").connected = "no";
    };
    return inWindow({ address: "lite:start", change }, async (_view, page) => {
      const card = page.locator(".ui-call");
      assert.deepEqual(await card.locator("code").allInnerTexts(), ["/lemon app"]);
      await card.getByRole("button", { name: "Connect Codex" }).click();
      const settings = page.getByRole("dialog", { name: "Settings" });
      await settings.getByRole("region", { name: "Agents" }).waitFor();
    });
  });

  test("a state that cannot be read is said once, by the line of the window", () =>
    inWindow({ address: "lite:ask", host: { state: "starting" } }, async (view, page) => {
      await view.answer("app.state", { error: { message: "The list cannot be read." } });
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await page.locator(".ui-notice").filter({ hasText: "The list cannot be read." }).waitFor();
      assert.equal(await page.getByText("The list cannot be read.").count(), 1);
      assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 1);
      // Not the start either: whether a conversation called is not known.
      assert.equal(await page.locator(".lite-start").count(), 0);
    }));

  test("without a host the ground stands there, and nothing turns that will not come", async () => {
    for (const host of [
      { state: "failed", reason: "silent" },
      { state: "away" },
      { state: "starting" },
    ])
      await inWindow({ address: "lite:start", host }, async (view, page) => {
        await page.locator(".ui-notice").waitFor();
        // The word comes after 300 ms, so that an answer that comes at once has none before it.
        await page.waitForTimeout(600);
        assert.equal(await page.getByText("Loading…").count(), 0, host.state);
        assert.equal(await page.locator(".lite").innerText(), "", host.state);
        const ground = await page.locator(".lite-bare").evaluate((one) => {
          const { backgroundImage, height } = getComputedStyle(one);
          return { grid: backgroundImage.includes("gradient"), height: Number.parseFloat(height) };
        });
        assert.ok(ground.grid && ground.height > 700, JSON.stringify(ground));
        await view.answer("app.state", { never: true });
        await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
        await page.getByText("Loading…").waitFor();
      });
  });

  test("the first call takes its place", () =>
    inWindow({ address: "lite:start" }, async (view, page) => {
      const { projects } = await page.evaluate(() => window.harness.sample.state);
      assert.deepEqual(projects, []);
      const project = { id: PROJECT, name: "first", waiting: 0, called: 1, above: null };
      await view.put({ projects: [project] });
      await view.send({ type: "show", project: PROJECT, call: null, request: null });
      await page.locator(".lite-map").waitFor();
      assert.equal(await page.locator(".lite-start").count(), 0);
    }));
});

describe("a conversation without a plan", { concurrency: 4 }, () => {
  test("shows what it was asked for, the last one in progress, and no percentage", () =>
    inWindow({ address: "lite:free", change: conversation("working") }, async (view, page) => {
      await instructed(view);
      const texts = await page.locator("[data-block]").allInnerTexts();
      assert.equal(texts.length, 3);
      assert.match(texts[0], /Open the photo\s*done/);
      // What is done now has no name of a file: the block is about the instruction (11.2).
      assert.match(
        texts[2],
        /Find the amount[\s\S]*in progress[\s\S]*Changing files[\s\S]*Claude Code[\s\S]*5 min/,
      );
      assert.ok(!texts.join().includes("total.mjs"));
      assert.match(await header(page).innerText(), /^Read receipts\s+No plan$/);
      assert.equal(await page.getByRole("progressbar").count(), 0);
      assert.equal(await page.locator(".lite-goal").count(), 0);
      const asked = await view.calls("app.events");
      assert.deepEqual(asked.slice(-2), [
        { project: PROJECT, kinds: ["prompt"], limit: 50 },
        { project: PROJECT, kinds: ["read", "edit", "check", "run"], limit: 50 },
      ]);
    }));

  test("waits for the person's word on the result of a copy, whatever its agent did last", async () => {
    // Where several agents worked at it, none of their conversations waits.
    for (const [state, size] of [["waiting"], ["idle"], ["waiting", NARROW], ["idle", NARROW]])
      await inWindow(
        { address: "lite:free", size, change: conversation(state) },
        async (view, page) => {
          await instructed(view);
          const { calls, now } = await page.evaluate(() => {
            const { state, now } = window.harness.sample;
            return { calls: state.calls, now };
          });
          const [asked] = momentOf("lite:apply").state.requests;
          const { run } = asked.detail;
          const requests = [{ ...asked, step: null, agent: "claude-code", at: now - 2 * MINUTE }];
          await view.put({ requests, calls: calls.map((call) => ({ ...call, run })) });
          const block = page.locator(".lite-block.lite-waiting");
          await block.waitFor();
          const text = await block.innerText();
          // Its minutes count from the request. The narrow list has no line for what is asked.
          const says = size ? /Waiting$/ : /Asks to apply to main\s*Waiting\s*2 min$/;
          assert.match(text, /^Find the amount/);
          assert.match(text, says);
          assert.ok(!/Changing files|in progress|done/.test(text), text);
        },
      );
  });

  test("says that the agent did not finish an instruction, and gives it no check", async () => {
    for (const size of [undefined, NARROW])
      await inWindow(
        { address: "lite:free", size, change: conversation("idle") },
        async (view, page) => {
          await instructed(view, [1, 3]);
          const rows = page.locator(".lite-block");
          const texts = await rows.allInnerTexts();
          assert.match(texts[0], /Open the photo[\s\S]*Stopped/);
          assert.match(texts[1], /Read the text\s*done/);
          assert.match(texts[2], /Find the amount[\s\S]*Stopped/);
          assert.ok(!/done|in progress|min/.test(texts[0] + texts[2]), texts.join(" | "));
          const checks = await rows.evaluateAll((all) =>
            all.map((one) => one.querySelectorAll(".lucide-check").length),
          );
          assert.deepEqual(checks, [0, 1, 0]);
          if (size) return;
          const says = await rows.last().getByRole("button").getAttribute("aria-label");
          assert.equal(says, "Find the amount, Claude Code, Stopped");
        },
      );
  });

  test("shows an instruction that comes after its conversation began to work", () =>
    inWindow({ address: "lite:free", change: conversation("working") }, async (view, page) => {
      await page.locator(".lite-none").waitFor();
      assert.equal(await page.locator("[data-block]").count(), 0);
      // Nothing of the conversation's state is another one when the host has read what was typed.
      await instructed(view);
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      assert.deepEqual(
        calls.map((call) => call.state),
        ["working"],
      );
      await view.put({ calls: calls.map((call) => ({ ...call, state: "idle" })) });
      await page.waitForFunction(() => !document.querySelector(".lite-doing"));
      assert.equal(await page.locator("[data-block]").count(), 3);
    }));

  test("says why the instructions could not be read, and asks again", () =>
    inWindow({ address: "lite:free", change: conversation("working") }, async (view, page) => {
      const again = page.locator(".lite-unread").getByRole("button", { name: "Try again" });
      await again.waitFor();
      assert.match(await page.locator(".lite-unread").innerText(), /no answer to app\.events/);
      await view.answer("app.events", { result: { seq: 1, events: [], more: false } });
      await again.click();
      await page.locator(".lite-unread").waitFor({ state: "detached" });
    }));

  test("a project with a plan is not asked for its instructions", () =>
    inWindow({ address: "lite:run" }, async (view) => {
      assert.equal((await view.calls("app.events")).length, 0);
    }));

  test("becomes the map of the plan when one is reported", () =>
    inWindow({ address: "lite:free", change: conversation("working") }, async (view, page) => {
      await instructed(view);
      const made = planOf("Receipts", [{ id: "f" }], [step("s", "f", 0, { name: "Read one" })]);
      await view.put({}, { [PROJECT]: made });
      await block(page, "s").waitFor();
      assert.equal(await page.locator("[data-block]").count(), 1);
      assert.match(await header(page).innerText(), /^Receipts/);
    }));

  test("a project in which nothing runs any more keeps its plan, and one without a plan says so", () =>
    inWindow(
      { address: "lite:run", change: ({ state }) => void (state.calls = []) },
      async (view, page) => {
        assert.equal(await page.locator("[data-block]").count(), 14);
        await view.answer("app.events", { result: { seq: 1, events: [], more: false } });
        await view.put({}, { [PROJECT]: null });
        await page.locator(".lite-none").waitFor();
        assert.equal((await header(page).innerText()).trim(), "No plan");
      },
    ));
});

describe("the header", { concurrency: 4 }, () => {
  test("says why the value fell, in the words of the change", () =>
    inWindow({ address: "lite:grow" }, async (view, page) => {
      assert.equal(await line(page).innerText(), "Was 79%, the plan grew");
      await alter(view, (plan) => void (plan.percent.was = null));
      await line(page).waitFor({ state: "detached" });
    }));

  test("a finished plan is done, and says who works on", () =>
    inWindow({ address: "lite:done" }, async (view, page) => {
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const all = (state) => calls.map((call) => ({ ...call, state }));
      await view.put({ calls: all("idle") });
      await line(page).waitFor({ state: "detached" });
      assert.match(await header(page).innerText(), /100%\s*done/);
      const works = all("idle").map((call, i) => (i === 0 ? { ...call, state: "working" } : call));
      await view.put({ calls: works });
      await line(page).waitFor();
      assert.match(await line(page).innerText(), /^Still at work: \w+/);
      // Its result waits for the person, and the agent is through.
      const [asked] = momentOf("lite:apply").state.requests;
      const { run } = asked.detail;
      const through = works.map((call, i) => (i === 0 ? { ...call, state: "waiting", run } : call));
      await view.put({ calls: through, requests: [{ ...asked, step: null }] });
      await line(page).waitFor({ state: "detached" });
    }));

  test("a plan that takes the place of another one says so for a minute", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      const now = await page.evaluate(() => Date.now());
      await face(page, "a2").click();
      await alter(view, (plan) => Object.assign(plan, { id: "p-new", title: "Version 0.5" }));
      await line(page).waitFor();
      assert.equal(await line(page).innerText(), "New plan, in place of “Version 0.4”");
      // What the person opened belonged to the other plan.
      assert.equal(await page.locator(".lite-opened").count(), 0);
      await page.clock.setFixedTime(now + MINUTE + 1);
      await line(page).waitFor({ state: "detached" });
    }));

  test("the first lines that are still being read are said, with how far", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      assert.equal(await page.locator(".lite-reading").count(), 0);
      await view.put({ calls: calls.map((call, i) => ({ ...call, reading: i ? null : 0.4 })) });
      const bar = page.getByRole("progressbar", { name: "Reading the conversation, 40%" });
      await bar.waitFor();
      await view.put({ calls });
      await bar.waitFor({ state: "detached" });
    }));

  test("the percentage is the host's, also when the sizes do not add up", () => {
    const made = planOf(
      "Odd",
      [{ id: "f" }],
      [step("s", "f", 0, { state: "done" }), step("t", "f", 1)],
    );
    made.percent = { ...made.percent, value: 7 };
    made.features[0].percent = 93;
    return inWindow({ address: "lite:run", change: only(made) }, async (_view, page) => {
      assert.match(await header(page).innerText(), /7%/);
      assert.match(await page.locator(".lite-heading").innerText(), /93%/);
    });
  });
});

describe("the size of a plan", { concurrency: 3 }, () => {
  test("a feature that is one step of the same name says it once", () => {
    const names = ["Read dates", "Export dates", "Settle up"];
    const made = planOf(
      "Dates",
      names.map((name, i) => ({ id: "f" + i, name })),
      names.map((name, i) => step("s" + i, "f" + i, i, { name })),
    );
    return inWindow({ address: "lite:run", change: only(made) }, async (_view, page) => {
      const list = page.getByRole("list", { name: "Dates" });
      assert.deepEqual(await list.locator("[data-block] .lite-name").allInnerTexts(), names);
      assert.equal(await page.locator(".lite-heading").count(), 0);
    });
  });

  test("one step stands at its place, not in the middle and not larger", () => {
    const made = planOf("Small", [{ id: "f", name: "One" }], [step("s", "f", 0, { name: "Only" })]);
    return inWindow({ address: "lite:run", change: only(made) }, async (_view, page) => {
      const { s } = await places(page);
      assert.deepEqual([s.x, s.width, s.height], [60, 180, 40]);
      assert.equal(await page.locator(".lite-goal").count(), 1);
    });
  });

  test("a plan of which every step was dropped says that nothing is left", () => {
    const reason = { kind: "dropped", text: "not needed", at: 0, conversation: "claude/1" };
    const made = planOf("None", [{ id: "f" }], [step("s", "f", 0, { state: "dropped", reason })]);
    return inWindow({ address: "lite:run", change: only(made) }, async (_view, page) => {
      assert.match(await header(page).innerText(), /No steps left/);
    });
  });

  test("400 steps are features first, all in view, and each leads to its steps", () => {
    let made;
    for (let seed = 1; made?.steps.length !== 400; seed++) made = invented(dice(seed), 400);
    return inWindow({ address: "lite:run", change: only(made) }, async (_view, page) => {
      assert.equal(await page.locator('.lite-world[data-kind="far"]').count(), 1);
      const all = Object.entries(await places(page));
      assert.ok(all.length > 0 && all.length <= made.features.length);
      const [[first]] = all;
      await face(page, first).click();
      await page.locator('.lite-world[data-kind="near"]').waitFor({ state: "attached" });
      await rest(page);
      assert.ok((await page.locator("[data-block]").count()) > 300);
    });
  });
});

describe("below 760 px", { concurrency: 4 }, () => {
  test("the features are a list with what is being done, the requests stand below, without a map", () =>
    inWindow({ address: "lite:small" }, async (_view, page) => {
      assert.equal(await page.locator(".lite-map").count(), 0);
      const rows = await page.locator(".lite-row").allInnerTexts();
      assert.equal(rows.length, 4);
      assert.match(rows[0], /Monthly limits[\s\S]*Waiting[\s\S]*47%/);
      assert.match(rows[1], /Usage guide[\s\S]*Shorten the examples[\s\S]*43%/);
      const list = await page.locator(".lite-narrow").boundingBox();
      const asks = await page.locator(".lite-asks").boundingBox();
      assert.ok(asks.y >= list.y + list.height - 1);
      assert.equal(asks.width, 480);
    }));

  test("759 is narrow and 760 is not, and the way between is free", () =>
    inWindow({ address: "lite:ask", size: { width: 760, height: 700 } }, async (_view, page) => {
      await page.locator(".lite-map").waitFor();
      await page.setViewportSize({ width: 759, height: 700 });
      await page.locator(".lite-narrow").waitFor();
      assert.equal(await page.locator(".lite-map").count(), 0);
      await page.setViewportSize({ width: 760, height: 700 });
      await page.locator(".lite-map").waitFor();
      await rest(page);
    }));

  test("an open request can be answered in the smallest window, whatever the plan", () => {
    const made = invented(dice(11), 200);
    return inWindow(
      { address: "lite:small", size: NARROW, change: ({ plans }) => void (plans[PROJECT] = made) },
      async (_view, page) => {
        const asks = await page.locator(".lite-asks").boundingBox();
        assert.ok(asks.height >= 200, `${asks.height} px are left for the request`);
        assert.ok(asks.y + asks.height <= NARROW.height + 0.5);
      },
    );
  });

  test("a finished plan and one without steps have their words here too", () =>
    inWindow({ address: "lite:done", size: NARROW }, async (view, page) => {
      assert.match(await header(page).innerText(), /100%\s*done/);
      await view.answer("app.events", { result: { seq: 1, events: [], more: false } });
      await view.put({}, { [PROJECT]: null });
      await page.locator(".lite-none").waitFor();
    }));
});

test("requests of another project stand in the panel, and mark nothing on this map", () =>
  inWindow(
    {
      address: "lite:run",
      change: ({ state, plans }) => {
        const id = stepOf(plans[PROJECT], "a2").id;
        state.requests = [
          {
            ...{ id: "r", kind: "question", via: "approval", project: "w-shop-web", session: 1 },
            ...{ call: "codex/x", agent: "codex", subagent: null, step: id, at: 0 },
            title: { code: "sample.text", args: {}, text: "Elsewhere?" },
            ...{ where: "both", can: ["answer"], offers: [], state: "open", ended: null },
            detail: {
              ...{ kind: "question", why: null },
              questions: [
                {
                  ...{ text: "Elsewhere?", header: null, several: false },
                  options: [{ label: "Yes", about: null }],
                },
              ],
            },
          },
        ];
      },
    },
    async (_view, page) => {
      await page.locator(".lite-panel").getByText("Elsewhere?").waitFor();
      assert.equal(await page.locator(".lite-waiting").count(), 0);
    },
  ));

describe("names of 80 characters", { concurrency: 3 }, () => {
  /** The text at the pointer over this element. */
  const tipOver = async (page, element) => {
    await page.mouse.move(0, 0);
    await page.locator(".ui-tooltip").waitFor({ state: "detached" });
    await element.hover();
    await page.locator(".ui-tooltip").waitFor();
    return page.locator(".ui-tooltip").innerText();
  };

  test("are cut in their place, and the pointer shows all of them", () =>
    inWindow({ address: "lite:ask", change: names80 }, async (_view, page) => {
      const { name, step, title } = await page.evaluate((id) => {
        const { state, plans } = window.harness.sample;
        return {
          name: state.projects.find((project) => project.id === id).name,
          step: plans[id].steps.find((step) => step.id === "ax").name,
          title: state.requests[0].title.text,
        };
      }, PROJECT);
      assert.ok(step.length >= 70 && title.length >= 70);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1440);
      assert.equal(await tipOver(page, face(page, "ax").locator(".lite-name")), step);
      const [card] = await page
        .locator(".lite-panel [data-tip-cut]")
        .filter({ hasText: step })
        .all();
      assert.equal(await tipOver(page, card), step);
      // The question itself is never cut: it takes the lines it needs.
      const heading = page.locator(".lite-panel").getByText(title);
      assert.ok(await heading.evaluate((one) => one.scrollWidth <= one.clientWidth));
      const pull = page.getByRole("button", { name: `Project: ${name}` });
      assert.ok((await pull.locator(".ui-cut").boundingBox()).width <= 232);
    }));

  test("leave the percentage of a feature in the narrow window", () =>
    inWindow({ address: "lite:small", change: names80 }, async (_view, page) => {
      const rows = page.locator(".lite-narrow > ul > li");
      assert.ok((await rows.count()) > 3);
      for (const row of await rows.all()) {
        const box = await row.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 480, JSON.stringify(box));
        const percent = await row.getByText(/^\d+%$/).boundingBox();
        assert.ok(percent.x + percent.width <= box.x + box.width, JSON.stringify(percent));
      }
    }));

  test("of a decision are read whole on the card", () =>
    inWindow({ address: "lite:plan", change: names80 }, async (_view, page) => {
      const [kept] = await page.evaluate(
        () => window.harness.sample.state.requests[0].detail.keeps,
      );
      assert.ok(kept.length >= 70);
      const line = page.locator(".lite-panel").getByText(kept);
      assert.ok(await line.evaluate((one) => one.scrollWidth <= one.clientWidth));
    }));
});

test("the longest names an agent may give leave nothing outside its place", () =>
  inWindow({ address: "lite:long", change: long }, async (view, page) => {
    await goTo(view, "lite:ask");
    await rest(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1440);
  }));
