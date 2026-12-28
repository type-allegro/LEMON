// The bar at the bottom of the workbench (docs/desktop.md sections 12.9, 12.11 and 14).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { at } from "../drafts.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { dayOf } from "./day.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the workbench, runs the test, and expects no error and no request to the outside. */
const inPro = async (address, options, run) => {
  const view = await harness.open({ address: `pro:${address}`, ...options });
  try {
    await run(view, view.page.locator(".status"));
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
/** Waits until the bar says this, part by part. What only a screen reader hears is left out. */
const says = async (bar, ...parts) => {
  const now = () =>
    bar.locator("> span").evaluateAll((all) =>
      all.map((one) =>
        [...one.childNodes]
          .filter((node) => !(node instanceof Element && node.matches(".ui-unseen, svg, i")))
          .map((node) => node.textContent.trim())
          .join(" "),
      ),
    );
  let said = [];
  for (let tries = 0; tries < 80; tries++) {
    said = await now();
    if (JSON.stringify(said) === JSON.stringify(parts)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(said, parts);
};
const EXPENSES = "w-expense-cli";
const event = (change) => ({
  ...dayOf(EXPENSES, "en", "ask").find((one) => one.event.kind === "check").event,
  ...change,
});

describe("what the bar says", { concurrency: 4 }, () => {
  test("the host, the last checks, the tasks, the requests and the tokens of today", () =>
    inPro("ask", {}, async (view, bar) => {
      await says(
        bar,
        ...["Host connected", "Checks 52/52 14:24", "Tasks 4", "Requests 2"],
        "Today 830k tokens",
      );
      const [asked] = await view.calls("usage.show");
      assert.deepEqual(asked, { workspace: EXPENSES, since: at(0) });
      assert.equal(await bar.getByText("Passed").count(), 1);
    }));

  test("the same in Korean, with its own short numbers", () =>
    inPro("far", { language: "ko" }, (_view, bar) =>
      says(bar, ...["호스트 연결됨", "검사 318/318 14:02", "작업 3", "요청 1", "오늘 120만 토큰"]),
    ));

  test("no checks and no tokens on a day without any", () =>
    inPro("first", {}, (_view, bar) => says(bar, "Host connected", "Tasks 0", "Requests 0")));

  test("checks that failed have another sign, and a word for a screen reader", () =>
    inPro("checks", {}, async (_view, bar) => {
      await says(
        bar,
        ...["Host connected", "Checks 52/53 14:33", "Tasks 3", "Requests 0"],
        "Today 830k tokens",
      );
      assert.equal(await bar.getByText("Failed").count(), 1);
      assert.equal(await bar.locator(".status-checks").getAttribute("data-ok"), "false");
    }));

  test("a check that an agent ran in its copy is not among them, one of the project is", () =>
    inPro("ask", {}, async (view, bar) => {
      const ended = { until: at(870.5), tests: { passed: 7, total: 9 }, ok: false };
      await view.happen([event({ ...ended, id: 900, at: at(870), call: "codex/csv" })]);
      await view.happen([event({ ...ended, id: 901, at: at(866), call: "codex/bench" })]);
      const texts = ["Tasks 4", "Requests 2", "Today 830k tokens"];
      await says(bar, "Host connected", "Checks 7/9 14:30", ...texts);
      await view.happen([
        event({ id: 901, at: at(866), until: at(867), call: "codex/bench", ok: true }),
      ]);
      await says(bar, "Host connected", "Checks 52/52 14:27", ...texts);
    }));

  test("a check that was not allowed, or that nobody told the end of, is not among them", () =>
    inPro("ask", {}, async (view, bar) => {
      const later = { until: at(870), tests: null };
      await view.happen([
        event({ ...later, id: 900, at: at(870), ok: false, denied: true }),
        event({ ...later, id: 901, at: at(870), ok: null }),
        // What came with them is there.
        event({ id: 902, at: at(866), until: at(867), ok: true }),
      ]);
      const texts = ["Tasks 4", "Requests 2", "Today 830k tokens"];
      await says(bar, "Host connected", "Checks 52/52 14:27", ...texts);
    }));

  test("at an earlier time everything is of that time, and now comes back", () =>
    inPro("calm", {}, async (view, bar) => {
      const now = [
        ...["Host connected", "Checks 53/53 14:33", "Tasks 3", "Requests 0"],
        "Today 830k tokens",
      ];
      await says(bar, ...now);
      await view.pro("showAt", at(850));
      await says(
        bar,
        ...["Host connected", "Checks 52/52 10:30", "Tasks 3", "Requests 0"],
        "Today 460k tokens",
      );
      // At 14:30 the install waited for an answer, and so did the choice of a version.
      await view.pro("showAt", at(870.5));
      await says(
        bar,
        ...["Host connected", "Checks 52/52 14:24", "Tasks 4", "Requests 2"],
        "Today 830k tokens",
      );
      await view.pro("showAt", null);
      await says(bar, ...now);
    }));

  test("tokens of another day have its name", () =>
    inPro("calm", {}, async (view, bar) => {
      await view.answer("usage.show", { result: { usage: { total: 940 }, bySession: [] } });
      await view.pro("showAt", at(850 - 24 * 60));
      await says(bar, "Host connected", "Tasks 0", "Requests 0", "Dec 24 940 tokens");
    }));

  test("a window of 480 px has no room for the tokens and asks for none", () =>
    inPro("small", {}, async (view, bar) => {
      await says(bar, "Host connected", "Checks 52/52 14:24", "Tasks 4", "Requests 2");
      assert.deepEqual(await view.calls("usage.show"), []);
    }));
});

describe("the host", { concurrency: 4 }, () => {
  test("goes away and comes back; what was there stays", () =>
    inPro("ask", {}, async (view, bar) => {
      const rest = ["Checks 52/52 14:24", "Tasks 4", "Requests 2", "Today 830k tokens"];
      await says(bar, "Host connected", ...rest);
      await view.send({ type: "host", host: { state: "away" } });
      await says(bar, "Connecting…", ...rest);
      await view.send({ type: "host", host: { state: "failed", reason: "silent" } });
      await says(bar, "Host stopped", ...rest);
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await says(bar, "Host connected", ...rest);
    }));

  test("is said to have stopped once it is away for five seconds", () =>
    inPro("ask", {}, async (view, bar) => {
      await view.send({ type: "host", host: { state: "away" } });
      await bar.getByText("Connecting…").waitFor();
      await bar.getByText("Host stopped").waitFor({ timeout: 7000 });
    }));
});

describe("Chromium’s sandbox", { concurrency: 4 }, () => {
  const about = (sandbox) => ({
    answers: { about: { result: { version: "0.1.0", licenses: "", sandbox, folder: "~/x" } } },
  });
  test("is named only when it is off, with the words of the settings", async () => {
    await inPro("ask", about(false), (_view, bar) =>
      bar.getByText("Chromium’s sandbox is off. This system does not allow it.").waitFor(),
    );
    await inPro("ask", about(true), async (view, bar) => {
      await bar.getByText("Today 830k tokens").waitFor();
      assert.equal((await view.acts("about")).length, 1);
      assert.equal(await bar.getByText("sandbox").count(), 0);
    });
  });

  test("in a narrow window the whole sentence comes with the focus", () =>
    inPro("small", { ...about(false), language: "ko" }, async (view, bar) => {
      const line = bar.locator(".status-sandbox");
      await line.waitFor();
      await view.page.keyboard.press("Tab");
      await line.evaluate((one) => one.focus({ focusVisible: true }));
      const words = "Chromium의 샌드박스가 꺼져 있습니다. 이 시스템이 허용하지 않습니다.";
      await view.page.locator(".ui-tooltip", { hasText: words }).waitFor();
      const [box, last] = await Promise.all([
        bar.boundingBox(),
        bar.locator("> span").last().boundingBox(),
      ]);
      assert.ok(last.x + last.width <= box.x + box.width);
    }));

  for (const [language, requests] of [
    ["en", "Requests 2"],
    ["ko", "요청 2"],
  ])
    test(`in a narrow window nothing else gives way to the sentence (${language})`, () =>
      inPro("small", { ...about(false), language }, async (_view, bar) => {
        await bar.locator(".status-sandbox").waitFor();
        await bar.getByText(requests, { exact: true }).waitFor();
        const parts = await bar.evaluate((all) => {
          const bar = all.getBoundingClientRect();
          return [...all.children].map((one) => {
            const { right, bottom } = one.getBoundingClientRect();
            return {
              text: one.textContent,
              // What finds no room beside the others goes to a line that nobody sees.
              isOut: right > bar.right || bottom > bar.bottom,
              isCut: one.scrollWidth > one.clientWidth,
            };
          });
        });
        assert.deepEqual(
          parts.filter(({ isOut }) => isOut),
          [],
        );
        const cut = parts.filter(({ isCut }) => isCut);
        assert.deepEqual(
          cut.filter(({ text }) => !/sandbox|샌드박스/.test(text)),
          [],
        );
      }));
});

test("the bar is not drawn again by what does not change it", () =>
  inPro("ask", {}, async (view, bar) => {
    await bar.getByText("Today 830k tokens").waitFor();
    await bar.evaluate((one) => {
      window.changes = 0;
      new MutationObserver((all) => (window.changes += all.length)).observe(one, {
        ...{ subtree: true, childList: true, characterData: true, attributes: true },
      });
    });
    await view.pro("selectFile", "src/budget.mjs");
    await view.happen([event({ id: 900, at: at(870.9), kind: "read", tests: null, call: null })]);
    await view.page.waitForFunction(
      () => window.harness.log.filter(({ method }) => method === "app.events").length === 2,
    );
    assert.equal(await view.page.evaluate(() => window.changes), 0);
  }));

describe("measured", { concurrency: 4 }, () => {
  for (const [address, language, theme] of [
    ["ask", "en", "light"],
    ["checks", "ko", "dark"],
    ["small", "ko", "light"],
    ["small", "en", "dark"],
  ])
    test(`${address}, ${language}, ${theme}`, () =>
      inPro(address, { language, theme }, async (view, bar) => {
        await bar.getByText(/14:/).waitFor();
        assert.deepEqual(await measure(view.page, { within: ".status" }), []);
        assert.deepEqual(await measureControls(view.page, { within: ".status" }), []);
      }));
});
