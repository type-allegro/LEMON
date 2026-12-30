// The line under the title bar, versions that do not fit and the question before the window closes
// (docs/desktop.md sections 4.5, 5.9, 10.3, 14).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { planner } from "../lite/table.ts";
import { measure, measureControls } from "../measure.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const inWindow = async (options, run) => {
  const view = await harness.open(options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const LINE = ".app-main > .ui-notice";
const line = (page) => page.locator(LINE);
const away = { type: "host", host: { state: "away" } };
const ready = { type: "host", host: { state: "ready", version: "1.0.0" } };
/** Keeps every sentence a screen reader gets. */
const listen = (page) =>
  page.evaluate(() => {
    window.said = [];
    const live = document.querySelector(".window > [aria-live]");
    new MutationObserver(() => live.textContent && window.said.push(live.textContent)).observe(
      live,
      { childList: true, characterData: true, subtree: true },
    );
  });
const untrusted = ({ agents }) => {
  agents.find(({ agent }) => agent === "codex").trust = "needed";
};

const SENT = { "session.send": { result: {} } };
const asksToStart = (sample) => {
  sample.state.calls = [planner(sample, "waiting")];
};

describe("the line", { concurrency: 5 }, () => {
  test("one stands there at a time: the host, the hook, then the conversation", () =>
    inWindow({ address: "lite:ended", change: untrusted }, async (view, page) => {
      await line(page).filter({ hasText: "Codex does not run LEMON’s hook yet" }).waitFor();
      await view.send(away);
      await line(page).filter({ hasText: "Reconnecting…" }).waitFor();
      assert.equal(await line(page).count(), 1);
      await view.send(ready);
      await line(page).filter({ hasText: "Codex does not run" }).waitFor();
      const agents = await page.evaluate(() => structuredClone(window.harness.sample.agents));
      for (const one of agents) one.trust = "ok";
      await view.send({ type: "agents", agents });
      await line(page).filter({ hasText: "Claude Code’s conversation has ended" }).waitFor();
      assert.equal(await line(page).count(), 1);
    }));

  test("the conversation that ended goes on, and the text that is written keeps the focus", () =>
    inWindow(
      {
        ...{ address: "lite:ended", part: "window" },
        answers: { "session.resume": { error: { message: "The folder is gone." } } },
      },
      async (view, page) => {
        const { session } = await page.evaluate(() =>
          window.harness.sample.state.calls.find(({ ended }) => ended),
        );
        const field = page.getByRole("textbox", { name: "Answer" });
        await field.fill("half");
        await button(page, "Go on here").click();
        await page.keyboard.type(" written");
        assert.equal(await field.inputValue(), "half written");
        await line(page).filter({ hasText: "The folder is gone." }).waitFor();
        // A second press of a double click counts for nothing.
        await page.waitForTimeout(750);
        await view.answer("session.resume", { result: {} });
        await button(page, "Go on here").press("Enter");
        await line(page).filter({ hasText: "The folder is gone." }).waitFor({ state: "detached" });
        assert.ok(await button(page, "Go on here").isDisabled(), "until the conversation goes on");
        const asked = await view.calls("session.resume");
        assert.deepEqual(
          asked.map((one) => one.session),
          [session, session],
        );
        assert.deepEqual(await view.acts("copy"), []);
      },
    ));

  test("a conversation LEMON cannot go on with says why, and has no button", () => {
    const why = { code: "session.refused.cursor", args: {}, text: "In its own words." };
    const never = ({ state }) => {
      for (const call of state.calls) call.reach = { ...call.reach, send: "never", why };
    };
    return inWindow({ address: "lite:ended", change: never }, async (_view, page) => {
      await line(page).filter({ hasText: "Cursor takes messages in its own chat." }).waitFor();
      assert.equal(await button(page, "Go on here").count(), 0);
    });
  });

  test("what was closed stays closed in the other mode, until the conversation ends again", () =>
    inWindow({ address: "lite:ended" }, async (view, page) => {
      await line(page).waitFor();
      const content = page.locator(".app-place");
      const top = (await content.boundingBox()).y;
      await button(page, "Hide").click();
      await line(page).waitFor({ state: "detached" });
      assert.ok((await content.boundingBox()).y < top, "the content moves up again");
      await page.getByRole("radio", { name: "Pro" }).check({ force: true });
      await page.waitForFunction(() => document.documentElement.dataset.mode === "pro");
      assert.equal(await line(page).count(), 0);
      const calls = await page.evaluate(() => structuredClone(window.harness.sample.state.calls));
      const again = calls.find(({ ended }) => ended);
      again.ended.at += 60_000;
      await view.put({ calls });
      await line(page).filter({ hasText: "has ended" }).waitFor();
    }));

  test("a new conversation in the same terminal is called with the command of its agent", () =>
    inWindow({ address: "pro:cleared" }, async (view, page) => {
      const told = line(page).filter({ hasText: "A new conversation began in Claude Code" });
      await told.waitFor();
      // The words are typed in that conversation, and no button copies them (docs/inside.md 1, rule 1).
      assert.match(await told.innerText(), /Type \/lemon app there to connect it/);
      assert.equal(await told.getByRole("button", { name: /Copy/ }).count(), 0);
      assert.equal(await button(page, "Hide").count(), 1);
    }));

  test("a project whose conversations connect by themselves has no line about a new one", () => {
    const joins = ({ state }) => {
      for (const project of state.projects) project.joins = true;
    };
    return inWindow({ address: "pro:cleared", change: joins }, async (_view, page) => {
      await page.locator(".app-main > :not(.ui-notice)").first().waitFor();
      await page.waitForTimeout(300);
      // It is followed from its first hook: nobody has to type anything for it.
      assert.equal(await line(page).filter({ hasText: "A new conversation began" }).count(), 0);
    });
  });

  test("a plan whose button went with the turn is started in the conversation", () =>
    inWindow({ address: "lite:plan", change: asksToStart, answers: SENT }, async (view, page) => {
      const start = page.getByRole("button", { name: "Start", exact: true });
      const plan = line(page).filter({ hasText: "The plan has not started yet" });
      await start.waitFor();
      assert.equal(await line(page).count(), 0);
      const state = await page.evaluate(() => structuredClone(window.harness.sample.state));
      const [call] = state.calls;
      const [request] = state.requests;
      const text = { code: "ask.ended.turn", args: {}, text: "The turn ended" };
      request.state = "ended";
      request.ended = { at: state.now, how: "gone", by: "agent", text };
      const reach = { ...call.reach, by: "hooks", send: "takes" };
      await view.put({ calls: [{ ...call, state: "idle", reach }], requests: [request] });
      await plan.waitFor();
      // What happens in the terminal is said in a narrow window too.
      const where = page.getByText("Claude Code goes on in LEMON, not in its terminal");
      for (const width of [480, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await where.isVisible(), `${width} px`);
      }
      assert.equal(await start.count(), 1, "that of the line, not of the request that ended");
      await line(page).getByRole("button", { name: "Start" }).click();
      const [{ session, text: words }] = await view.calls("session.send");
      assert.deepEqual([session, words], [call.session, "Start the plan"]);
      assert.deepEqual(await view.acts("copy"), []);
      assert.ok(await button(page, "Starting…").isDisabled(), "until the agent is at it");
      // The agent goes on with it.
      await view.put({ calls: [{ ...call, state: "working" }] });
      await plan.waitFor({ state: "detached" });
    }));

  test("a plan whose conversation takes no message says why, and has no button", () => {
    const why = { code: "session.refused.cursor", args: {}, text: "In its own words." };
    const never = (sample) => {
      asksToStart(sample);
      const [call] = sample.state.calls;
      sample.state.calls = [
        { ...call, state: "idle", reach: { ...call.reach, send: "never", why } },
      ];
      sample.state.requests = [];
    };
    return inWindow({ address: "lite:plan", change: never }, async (_view, page) => {
      const plan = line(page).filter({ hasText: "The plan has not started yet" });
      await plan.filter({ hasText: "Cursor takes messages in its own chat." }).waitFor();
      assert.deepEqual(
        await plan
          .getByRole("button")
          .evaluateAll((all) => all.map((one) => one.ariaLabel ?? one.innerText)),
        ["Hide"],
      );
    });
  });

  test("the hook can be closed by who works with another agent, and is told when it is needed again", () =>
    inWindow({ address: "lite:ended", change: untrusted }, async (view, page) => {
      const hook = line(page).filter({ hasText: "Codex does not run LEMON’s hook yet" });
      await hook.filter({ hasText: "Type /hooks in Codex and trust the hook" }).waitFor();
      assert.equal(await page.getByRole("button", { name: /^Copy/ }).count(), 0);
      await button(page, "Hide").click();
      await line(page).filter({ hasText: "Claude Code’s conversation has ended" }).waitFor();
      const trust = async (state) => {
        const agents = await page.evaluate(() => structuredClone(window.harness.sample.agents));
        for (const one of agents) one.trust = state;
        await view.send({ type: "agents", agents });
      };
      await trust("needed");
      await page.waitForTimeout(300);
      assert.equal(await hook.count(), 0, "nothing changed since it was closed");
      await trust("ok");
      await trust("needed");
      await hook.waitFor();
    }));

  const at = Date.parse("2026-12-25T07:00:00Z");
  const path = `/home/person/.local/share/lemonade/journal.sqlite.damaged-${at}`;
  const kept = {
    code: "records.kept",
    args: { path, at },
    text: "LEMON could not read its records and began new ones.",
  };
  const full = {
    code: "records.full",
    args: {},
    text: "The disk is full. LEMON cannot keep what happens now.",
  };
  const saying =
    (records, closed = 0) =>
    (sample) => {
      untrusted(sample);
      sample.settings.keptClosed = closed;
      sample.state.records = records;
    };

  test("a full disk is said for as long as it is so, after the host and before the others", () =>
    inWindow({ address: "lite:ended", change: saying(full) }, async (view, page) => {
      await line(page).filter({ hasText: "The disk is full" }).waitFor();
      assert.equal(await line(page).count(), 1);
      assert.equal(await button(page, "Hide").count(), 0);
      await view.send(away);
      await line(page).filter({ hasText: "Reconnecting…" }).waitFor();
      await view.send(ready);
      await line(page).filter({ hasText: "The disk is full" }).waitFor();
      await view.put({ records: null });
      await line(page).filter({ hasText: "Codex does not run" }).waitFor();
    }));

  test("a store that was kept is told with its place, shown, and closed for good", () =>
    inWindow({ address: "lite:ended", change: saying(kept) }, async (view, page) => {
      await line(page).filter({ hasText: path }).waitFor();
      await button(page, "Show the old file").click();
      assert.deepEqual(await view.acts("data"), [{ do: "data" }]);
      await button(page, "Hide").click();
      await line(page).filter({ hasText: "Codex does not run" }).waitFor();
      assert.deepEqual(await view.acts("settings"), [
        { do: "settings", change: { keptClosed: at } },
      ]);
      const newer = { ...kept, args: { path: `${path}9`, at: at + 1 } };
      await view.put({ records: newer });
      await line(page)
        .filter({ hasText: `${path}9` })
        .waitFor();
    }));

  test("a store whose notice was closed before is not told after a new start", () =>
    inWindow({ address: "lite:ended", change: saying(kept, at) }, async (_view, page) => {
      await line(page).filter({ hasText: "Codex does not run" }).waitFor();
    }));

  for (const [name, records] of Object.entries({ kept, full }))
    test(`${name}: everything can be read and reached, in both widths`, async () => {
      for (const width of [1440, 480])
        for (const [language, theme] of [
          ["en", "light"],
          ["ko", "dark"],
        ])
          await inWindow(
            {
              address: "lite:ended",
              change: saying(records),
              size: { width, height: 640 },
              language,
              theme,
            },
            async (_view, page) => {
              await line(page)
                .filter({ hasText: name === "kept" ? path : /full|가득/ })
                .waitFor();
              const { height } = await line(page).boundingBox();
              assert.ok(width > 480 ? height === 36 : height < 120, `${height}`);
              const within = LINE;
              assert.deepEqual(await measure(page, { within }), []);
              assert.deepEqual(await measureControls(page, { within }), []);
            },
          );
    });

  test("in a narrow window the path stands below what happened, and is told with it", () =>
    inWindow(
      { address: "lite:ended", change: saying(kept), size: { width: 480, height: 640 } },
      async (_view, page) => {
        const why = line(page).locator(".ui-notice-why");
        await why.filter({ hasText: path }).waitFor();
        const look = (one) =>
          one.evaluate((all) => {
            const { top, bottom } = all.getBoundingClientRect();
            return { top, bottom, weight: Number(getComputedStyle(all).fontWeight) };
          });
        const [said, below] = await Promise.all([look(line(page).locator("b")), look(why)]);
        assert.ok(below.top >= said.bottom, `${below.top}, ${said.bottom}`);
        assert.ok(below.weight < said.weight, `${below.weight}, ${said.weight}`);
        const told = page.locator("[aria-live]").filter({ hasText: path });
        await told.first().waitFor({ state: "attached" });
        assert.match(await told.first().textContent(), /new|start/i);
      },
    ));

  test("the screen of a host that stopped says from when it is", () =>
    inWindow({ address: "lite:ask", language: "ko" }, async (view, page) => {
      await view.send(away);
      await line(page).filter({ hasText: "중지되었습니다" }).waitFor();
      // 24 hours in both languages (15.1).
      assert.match(await line(page).innerText(), /(^|\s)14:31의 화면입니다/);
      await view.send({ type: "look", language: "en", dark: false });
      await line(page).filter({ hasText: "stopped" }).waitFor();
      assert.match(await line(page).innerText(), /at 14:31\./);
    }));

  test("it is behind an open dialog, for the keys, a screen reader and the eye", () =>
    inWindow({ address: "lite:ended" }, async (view, page) => {
      await line(page).waitFor();
      await button(page, "Settings").click();
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.waitFor();
      const isOutside = () =>
        page.evaluate(
          () => !document.querySelector('[role="dialog"]').contains(document.activeElement),
        );
      for (const key of ["Tab", "Shift+Tab", "F6"])
        for (let i = 0; i < 25; i++) {
          await page.keyboard.press(key);
          assert.equal(await isOutside(), false, `${key} ${i}`);
        }
      // Nor is it there for a screen reader: only a new line is said, once (15.4).
      assert.equal(await page.getByRole("button", { name: "Hide" }).count(), 0);
      assert.equal(await line(page).evaluate((one) => !!one.closest('[aria-hidden="true"]')), true);
      const covers = await line(page).evaluate((one) => {
        const { x, y, width, height } = one.getBoundingClientRect();
        const top = document.elementFromPoint(x + width / 2, y + height / 2);
        return !one.contains(top);
      });
      assert.ok(covers);
      await listen(page);
      await view.send(away);
      await page.waitForFunction(() => window.said.length > 0);
      assert.match((await page.evaluate(() => window.said)).join(), /Reconnecting/);

      // Closed, both reach it again.
      await view.send(ready);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      const hide = page.getByRole("button", { name: "Hide" });
      await hide.waitFor();
      const isThere = () => hide.evaluate((one) => one === document.activeElement);
      for (let i = 0; i < 40 && !(await isThere()); i++) await page.keyboard.press("Tab");
      assert.ok(await isThere());
    }));

  test("a screen reader hears a line once, and the language does not make it another one", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      await listen(page);
      await view.send({
        type: "agents",
        agents: await page.evaluate(() => {
          const agents = structuredClone(window.harness.sample.agents);
          agents.find(({ agent }) => agent === "codex").trust = "needed";
          return agents;
        }),
      });
      await page.waitForFunction(() => window.said.length > 0);
      await view.put({});
      await view.send({ type: "look", language: "ko", dark: false });
      await line(page).filter({ hasText: "훅" }).waitFor();
      await page.waitForTimeout(1500);
      assert.deepEqual(await page.evaluate(() => window.said), [
        "Codex does not run LEMON’s hook yet Type /hooks in Codex and trust the hook",
      ]);
    }));

  test("in the first setup only what is broken is said", () =>
    inWindow(
      { address: "setup:mode:lite", change: untrusted, host: { state: "starting" } },
      async (view, page) => {
        await page.locator(".setup-cards").waitFor();
        assert.equal(await line(page).count(), 0);
        await view.send({ type: "host", host: { state: "failed", reason: "missing" } });
        await line(page).filter({ hasText: "background program is missing" }).waitFor();
      },
    ));

  for (const view of ["ended", "cleared", "trust", "stopped"])
    test(`${view}: everything can be read and reached, in both widths`, async () => {
      for (const [width, language, theme] of [
        [1440, "en", "light"],
        [480, "ko", "dark"],
        [480, "en", "light"],
      ])
        await inWindow(
          { address: `lite:${view}`, size: { width, height: 640 }, language, theme },
          async (opened, page) => {
            if (view === "stopped") {
              await opened.send(away);
              await line(page)
                .filter({ hasText: /stopped|중지/ })
                .waitFor();
            }
            await line(page).waitFor();
            const { height } = await line(page).boundingBox();
            assert.ok(width > 480 ? height === 36 : height < 90, `${height}`);
            const within = LINE;
            assert.deepEqual(await measure(page, { within }), []);
            assert.deepEqual(await measureControls(page, { within }), []);
          },
        );
    });
});

describe("versions that do not fit", { concurrency: 4 }, () => {
  const other = (reason) => ({
    host: { state: "failed", reason, version: "0.2.0" },
    answers: {
      about: { result: { version: "0.1.0", licenses: "", sandbox: true, folder: "~/x" } },
    },
  });

  test("nothing of the last state is left when another version came", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (view, page) => {
      await page.getByRole("textbox", { name: "Answer" }).waitFor();
      await view.send({ type: "host", ...other("newerHost") });
      await page.getByRole("heading", { name: "Install the newer LEMON" }).waitFor();
      assert.equal(await page.getByRole("textbox", { name: "Answer" }).count(), 0);
      assert.equal(await page.getByRole("button", { name: /^Project: / }).count(), 0);
      assert.equal(await line(page).count(), 0);
      const asked = (await view.calls("app.state")).length;
      await view.send(ready);
      await page.getByRole("button", { name: /^Project: / }).waitFor();
      const calls = await view.calls("app.state");
      assert.ok(calls.length > asked);
      assert.equal(calls[asked].after ?? null, null, "everything is asked for again");
    }));

  test("Pro has nothing to find then and no buttons for panels", () =>
    inWindow({ address: "pro:ask", part: "window" }, async (view, page) => {
      const names = () =>
        page
          .locator(".ui-title")
          .getByRole("button")
          .evaluateAll((all) =>
            all
              .filter((one) => one.checkVisibility())
              .map((one) => one.ariaLabel ?? one.textContent),
          );
      const PANELS = /Files|Timeline|Requests|Find|Branch/;
      assert.ok((await names()).some((name) => PANELS.test(name)));
      const panels = () => page.evaluate(() => JSON.stringify(window.harness.log));
      await view.send({ type: "host", ...other("newerHost") });
      await page.getByRole("heading", { name: "Install the newer LEMON" }).waitFor();
      assert.deepEqual(
        (await names()).filter((name) => PANELS.test(name)),
        [],
      );
      assert.equal(await page.locator(".ui-find, .ui-title-panels, .ui-title .ui-rule").count(), 0);
      // Their keys are gone with them.
      const before = await panels();
      for (const key of ["Control+b", "Control+j", "Control+Alt+b", "Control+k"])
        await page.keyboard.press(key);
      assert.equal(await panels(), before);
      assert.equal(await page.getByRole("dialog").count(), 0);
      await view.send(ready);
      await page.locator(".ui-find").waitFor();
    }));

  test("a version that nobody said has no row", () => {
    const { host, ...rest } = other("newerHost");
    const { version: _, ...unsaid } = host;
    return inWindow({ address: "lite:start", host: unsaid, ...rest }, async (_view, page) => {
      const card = page.getByRole("main").getByRole("region");
      await card.getByText("0.1.0").waitFor();
      assert.deepEqual(await card.getByRole("term").allInnerTexts(), ["This window"]);
    });
  });

  // What the host or the window knows more than the reason takes the place of the usual sentence.
  test("an older host that does not end, and records of a newer one, are said as they are", async () => {
    const folder = "/home/person/.local/share/lemonade";
    const cases = [
      [
        "olderHost",
        { code: "versions.older.stays", args: { process: "lemonade-host serve" } },
        /asked to end and still runs[^]+End it/,
      ],
      [
        "newerHost",
        { code: "start.failed.newer", args: { folder } },
        /\/lemonade belong to a newer/,
      ],
    ];
    for (const [reason, why, sentence] of cases)
      await inWindow(
        { address: "lite:start", host: { state: "failed", reason, why: { ...why, text: "" } } },
        async (_view, page) => {
          const card = page.getByRole("main").getByRole("region");
          assert.match(await card.innerText(), sentence);
          assert.equal(await card.getByRole("paragraph").count(), 1);
        },
      );
  });

  for (const reason of ["newerHost", "olderHost"])
    test(`${reason}: both versions are named, and all of it can be read`, async () => {
      for (const [address, width, language, theme] of [
        ["lite:start", 1440, "en", "light"],
        ["pro:first", 1440, "ko", "dark"],
        ["lite:start", 480, "ko", "dark"],
        ["pro:first", 480, "en", "light"],
      ])
        await inWindow(
          { address, size: { width, height: 640 }, language, theme, ...other(reason) },
          async (_view, page) => {
            const card = page.getByRole("main").getByRole("region");
            await card.getByText("0.1.0").waitFor();
            assert.match(await card.innerText(), /0\.1\.0[\s\S]*0\.2\.0/);
            assert.deepEqual(await measure(page, { within: ".app-main" }), []);
            assert.deepEqual(await measureControls(page, { within: ".app-main" }), []);
          },
        );
    });
});

describe("closing", { concurrency: 4 }, () => {
  const closing = (running) => ({ type: "closing", running, unsaved: 0 });
  const dialog = (page) => page.getByRole("dialog");

  test("Close leaves the work running, and Enter is enough for it", () =>
    inWindow({ address: "lite:ask" }, async (view, page) => {
      await view.send(closing(1));
      await page.getByRole("dialog", { name: "One task you started here still runs" }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Close");
      await page.keyboard.press("Enter");
      assert.deepEqual(await view.acts("close"), [{ do: "close" }]);
    }));

  test("Stop them and close stops the work too, and is pressed once", () =>
    inWindow({ address: "pro:ask", answers: { close: { never: true } } }, async (view, page) => {
      await view.send(closing(3));
      await page.getByRole("dialog", { name: "3 tasks you started here still run" }).waitFor();
      const stop = button(page, "Stop them and close");
      await stop.click();
      await stop.click({ force: true });
      assert.deepEqual(await view.acts("close"), [{ do: "close", stop: true }]);
      assert.ok(
        await dialog(page).getByRole("button", { name: "Close", exact: true }).isDisabled(),
      );
    }));

  test("Escape stays in the window, tells nobody, and gives the focus back", () =>
    inWindow({ address: "lite:ask", part: "window" }, async (view, page) => {
      const field = page.getByRole("textbox", { name: "Answer" });
      await field.focus();
      await view.send(closing(1));
      await dialog(page).waitFor();
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Tab");
        assert.ok(await dialog(page).evaluate((box) => box.contains(document.activeElement)));
      }
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement.matches("textarea"));
      assert.deepEqual(await view.acts("close"), []);
      await view.send(closing(1));
      await dialog(page).waitFor();
    }));

  test("why it does not close is said", () =>
    inWindow(
      { address: "lite:ask", answers: { close: { error: { message: "It cannot stop." } } } },
      async (view, page) => {
        await view.send(closing(1));
        await button(page, "Stop it and close").click();
        await page.getByRole("alert").filter({ hasText: "It cannot stop." }).waitFor();
        assert.ok(await button(page, "Stop it and close").isEnabled());
      },
    ));

  test("all of it can be read, in both widths", async () => {
    for (const [width, language, theme] of [
      [1440, "en", "dark"],
      [480, "ko", "light"],
    ])
      await inWindow(
        { address: "pro:ask", size: { width, height: 640 }, language, theme },
        async (view, page) => {
          await view.send(closing(2));
          await dialog(page).waitFor();
          const within = "[role=dialog]";
          assert.deepEqual(await measure(page, { within }), []);
          assert.deepEqual(await measureControls(page, { within }), []);
        },
      );
  });
});
