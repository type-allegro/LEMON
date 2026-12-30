// What repairs a settings file that could not be written, the view that opens one, and `End it` at an
// older host that stays (docs/inside.md section 10, `Repairs (37)`; docs/desktop.md 4.8 and 14.3). The
// bridge of the tests answers: no file of this computer is read, and no process is ended.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness, sizeOf } from "../harness.ts";
import { LINE_END, TEXT_START, UNDO } from "../keys.ts";
import { measure, measureControls } from "../measure.ts";
import {
  BROKEN,
  button,
  connectCodex,
  connectInSetup,
  failedFiles,
  openSettings,
  PART,
  REPAIRED,
  SETTINGS,
  SETUP_REPAIRED,
  stepButton,
} from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const FIXED = BROKEN.text.replace("[mcp_servers.docs\n", "[mcp_servers.docs]\n");
const OURS = "\n# LEMON\n";

/**
 * The main process with one settings file. It writes only what was read last, as the real one does
 * (desktop/connect/repair.ts), and Connect adds its entries once the file can be read.
 */
async function withFile(page, text) {
  await page.evaluate(
    ({ text, ours, broken, line }) => {
      const files = (window.files = { text, saved: [], writable: [] });
      const hashOf = (one) => [...one].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
      const hash = () => hashOf(files.text).toString(16).padStart(64, "0");
      const real = window.lemonade.act;
      const no = (kind, message) => ({ ok: false, error: { kind, message, code: null } });
      const connected = () => {
        const isRead = !files.text.includes(broken);
        if (isRead && !files.text.endsWith(ours)) files.text += ours;
        const agents = structuredClone(window.harness.sample.agents);
        for (const one of agents)
          if (one.agent === "codex") one.connected = isRead ? "yes" : "part";
        const failed = isRead
          ? []
          : [
              {
                ...{ agent: "codex", path: "~/.codex/config.toml", repair: "open" },
                ...{ reason: "LEMON cannot read this file.", line },
              },
            ];
        return { ok: true, result: { agents, failed } };
      };
      window.lemonade.act = async (action) => {
        const reply = await real(action);
        if (action.do === "agentFile")
          return { ok: true, result: { text: files.text, hash: hash() } };
        if (action.do === "agentFileSave") {
          if (action.was !== hash()) return no("stale", "This file changed after it was opened.");
          files.text = action.text;
          files.saved.push(action.text);
          return { ok: true, result: { hash: hash() } };
        }
        return action.do === "connect" ? connected() : reply;
      };
    },
    { text, ours: OURS, broken: "[mcp_servers.docs\n", line: BROKEN.line },
  );
}

/** Opens the page of the agents, runs the test, and expects no error and no request outside. */
const inSettings = async (run) => {
  const view = await harness.open({ address: "lite:ask", ...PART });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
/** The file is open in its view. */
const inFile = (run, text = BROKEN.text) =>
  inSettings(async (view, page) => {
    await withFile(page, text);
    await openSettings(view, "agents");
    await button(view, /^Connect: Codex$/).click();
    await button(view, /^Open it: ~\/\.codex\/config\.toml$/).click();
    await file(page).waitFor();
    await run(view, page);
  });
const file = (page) => page.locator(".agent-file");
const field = (page) => page.locator(".agent-file textarea");
const box = (page) => page.locator(".agent-file-box");
const told = (page) => page.locator(".agent-file-line");
const press = (page, name) =>
  file(page).getByRole("button", { name, exact: true }).click({ timeout: 5000 });
const files = (page) => page.evaluate(() => window.files);
const focused = (page) =>
  page.evaluate(() => {
    const { tagName, className, textContent, ariaLabel } = document.activeElement;
    return tagName === "TEXTAREA" ? "field" : (ariaLabel ?? (textContent || className));
  });
const startEditing = async (page) => {
  await press(page, "Edit");
  await field(page).waitFor();
};

describe("a file that could not be written", AT_ONCE, () => {
  test("has the button of what repairs it, and one that nothing repairs is a sentence", () =>
    inSettings(async (view, page) => {
      await connectCodex(view, await failedFiles(view));
      const rows = await page
        .locator(".agent-problem")
        .evaluateAll((all) => all.map((one) => one.querySelector("button")?.innerText ?? null));
      assert.deepEqual(rows, ["Open it", "Make it writable", "Try again", null]);
      assert.match(await page.locator(".agent-problem").first().innerText(), /Line 14\./);
      const path = page.getByText("~/.codex-with-a-long-name").first();
      const isCut = await path.evaluate(
        (one) => one.parentElement.scrollWidth > one.parentElement.clientWidth,
      );
      assert.equal(isCut, true, "a long path ends with an ellipsis");
      await path.hover();
      const whole = "~/.codex-with-a-long-name-of-a-second-home/for-the-work/hooks.json";
      await page.locator(".ui-tooltip", { hasText: whole }).waitFor();
    }));

  test("Try again connects its agent again, and keeps the line until the answer", () =>
    inSettings(async (view, page) => {
      await connectCodex(view, await failedFiles(view));
      const before = (await view.acts("connect")).length;
      await view.answer("connect", { never: true });
      const again = button(view, /^Try again: /);
      await again.click();
      await again.click({ force: true });
      assert.equal(await again.getAttribute("aria-busy"), "true");
      assert.equal(await button(view, /^Open it: /).isDisabled(), true);
      const sent = (await view.acts("connect")).slice(before);
      assert.deepEqual(sent, [{ do: "connect", agents: ["codex"] }]);
    }));

  test("Make it writable names the file, and the focus goes on when its line is gone", () =>
    inSettings(async (view, page) => {
      await connectCodex(view, (await failedFiles(view)).slice(1, 2));
      const agents = await page.evaluate(() => window.harness.sample.agents);
      const yes = agents.map((one) => ({ ...one, connected: "yes" }));
      await view.answer("writable", { result: { agents: yes, failed: [] } });
      await button(view, /^Make it writable: /).focus();
      await page.keyboard.press("Enter");
      await button(view, /^Connect: Codex$/).waitFor({ state: "detached" });
      const wanted = { do: "writable", agent: "codex", path: "~/.codex/hooks.json" };
      assert.deepEqual(await view.acts("writable"), [wanted]);
      assert.equal(await page.locator(".agent-problem").count(), 0);
      assert.equal(await focused(page), "Disconnect: Codex");
    }));

  test("a refusal stands at the agent, and the line of the file stays", () =>
    inSettings(async (view, page) => {
      await connectCodex(view, await failedFiles(view));
      const message = "This file or its folder belongs to somebody else.";
      await view.answer("writable", { error: { kind: "unsupported", message } });
      await button(view, /^Make it writable: /).click();
      await page.getByRole("alert").getByText(message).waitFor();
      assert.equal(await page.locator(".agent-problem").count(), 4);
      await view.answer("agentFile", { error: { kind: "not_found", message: "Gone." } });
      await button(view, /^Open it: /).click();
      await page.getByRole("alert").getByText("Gone.").waitFor();
      assert.equal(await file(page).count(), 0);
    }));
});

describe("the view of a file", AT_ONCE, () => {
  test("opens at the line, which is marked and on screen, with the numbers of the lines", () => {
    const long = `${"# more\n".repeat(900)}${BROKEN.text}`;
    return inSettings(async (view, page) => {
      await view.answer("agentFile", { result: { text: long, hash: "0a".repeat(32) } });
      const [first] = await failedFiles(view);
      await connectCodex(view, [{ ...first, line: 914 }]);
      await button(view, /^Open it: /).click();
      await file(page).waitFor();
      assert.match(await told(page).innerText(), /Line 914\./);
      const { mark, view: seen } = await page.evaluate(() => {
        const at = (one) => document.querySelector(one).getBoundingClientRect();
        return { mark: at(".agent-file-mark"), view: at(".agent-file-box") };
      });
      assert.ok(mark.top > seen.top && mark.bottom < seen.bottom);
      // The number, the line and the mark stand at one height.
      const { top, bottom } = await page.evaluate(() => {
        const pre = document.querySelector(".agent-file pre").firstChild;
        const range = document.createRange();
        const start = pre.data.indexOf("[mcp_servers.docs");
        range.setStart(pre, start);
        range.setEnd(pre, start + 5);
        return range.getBoundingClientRect();
      });
      assert.ok(top >= mark.top - 1 && bottom <= mark.bottom + 1, `${top} ${mark.top}`);
      const numbers = await page.locator(".agent-file-numbers > div").allTextContents();
      assert.equal(numbers.join("\n").split("\n").length, long.split("\n").length);
    });
  });

  test("Save writes what was typed, connects the agent, and shows what Connect wrote", () =>
    inFile(async (view, page) => {
      assert.equal(await focused(page), "Text of config.toml");
      await startEditing(page);
      assert.equal(await focused(page), "field");
      const save = file(page).getByRole("button", { name: "Save" });
      assert.equal(await save.isDisabled(), true, "nothing is typed yet");
      // The caret is at the line where the reader stopped.
      await page.keyboard.press(LINE_END);
      await page.keyboard.type("]");
      assert.equal(await field(page).inputValue(), FIXED);
      await page.keyboard.press("Control+s");
      await told(page).getByText("Saved. Codex is connected.").waitFor();
      assert.deepEqual((await files(page)).saved, [FIXED]);
      await page.locator(".agent-file pre", { hasText: "# LEMON" }).waitFor();
      assert.equal(await page.locator(".agent-file-mark").count(), 0);
      assert.equal(await field(page).count(), 0);
      await press(page, "Back");
      await button(view, /^Disconnect: Codex$/).waitFor();
      assert.equal(await focused(page), "Disconnect: Codex");
      assert.equal(await page.locator(".agent-problem").count(), 0);
    }));

  test("a text that is still wrong is saved, and the view says so", () =>
    inFile(async (_view, page) => {
      await startEditing(page);
      await page.keyboard.type("# ");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Backspace");
      assert.equal(await file(page).getByRole("button", { name: "Save" }).isDisabled(), true);
      await page.keyboard.press(TEXT_START);
      await page.keyboard.type("# mine\n");
      await page.keyboard.press("Control+s");
      await field(page).waitFor({ state: "detached" });
      await told(page).getByText("LEMON cannot read this file.").waitFor();
      assert.equal((await files(page)).saved.length, 1);
      assert.equal(await box(page).evaluate((one) => one === document.activeElement), true);
    }));

  test("a file that changed meanwhile is refused, and Reload asks and shows it", () =>
    inFile(async (_view, page) => {
      await startEditing(page);
      await page.keyboard.type("# mine ");
      await page.evaluate(() => void (window.files.text = "theirs = true\n"));
      await page.keyboard.press("Control+s");
      await told(page).getByText("This file changed after it was opened.").waitFor();
      assert.match(await field(page).inputValue(), /# mine/);
      await press(page, "Reload");
      await told(page).getByText("Discard the changes to config.toml?").waitFor();
      assert.equal(await focused(page), "Keep editing");
      await press(page, "Keep editing");
      assert.match(await field(page).inputValue(), /# mine/);
      assert.equal(await focused(page), "field");
      await press(page, "Reload");
      await press(page, "Discard");
      await page.waitForFunction(
        () => document.querySelector(".agent-file textarea")?.value === "theirs = true\n",
      );
      assert.equal(await focused(page), "field");
      assert.deepEqual((await files(page)).saved, []);
    }));

  test("the keys: Tab writes, Ctrl Z takes back, Escape leaves the field and answers", () =>
    inFile(async (_view, page) => {
      await startEditing(page);
      await page.keyboard.press("Tab");
      assert.notEqual(await field(page).inputValue(), BROKEN.text);
      await page.keyboard.press(UNDO);
      assert.equal(await field(page).inputValue(), BROKEN.text);
      await page.keyboard.type("x");
      await page.keyboard.press("Escape");
      assert.equal(await box(page).evaluate((one) => one === document.activeElement), true);
      // The next one closes the settings, and is held for the text.
      await page.keyboard.press("Escape");
      await told(page).getByText("Discard the changes to config.toml?").waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await told(page).getByRole("group").count(), 0);
      assert.equal(await focused(page), "field");
      assert.match(await field(page).inputValue(), /x\[mcp_servers/);
    }));

  test("each way out asks once where something was typed, and none does otherwise", () =>
    inFile(async (view, page) => {
      const dialog = page.getByRole("dialog");
      await startEditing(page);
      await press(page, "Discard");
      assert.equal(await field(page).count(), 0);
      await startEditing(page);
      await page.keyboard.type("x");
      const ways = [
        () => press(page, "Back"),
        () => dialog.getByRole("button", { name: "Rules", exact: true }).click(),
        () => dialog.getByRole("button", { name: "Close", exact: true }).click(),
        () => page.keyboard.press("Control+,"),
      ];
      for (const way of ways) {
        await way();
        await press(page, "Keep editing");
        assert.match(await field(page).inputValue(), /x\[mcp_servers/);
      }
      await dialog.getByRole("button", { name: "Rules", exact: true }).click();
      await press(page, "Discard");
      await dialog.getByRole("region", { name: "Rules" }).waitFor();
      assert.equal(await file(page).count(), 0);
      await dialog.getByRole("button", { name: "Agents", exact: true }).click();
      await button(view, /^Open it: /).click();
      await file(page).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual((await files(page)).saved, []);
    }));

  test("a file of 1 MB opens and takes a key in time", () =>
    inFile(
      async (_view, page) => {
        const began = Date.now();
        await startEditing(page);
        await page.keyboard.type("abc");
        assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
        assert.match(await field(page).inputValue(), /abc/);
      },
      `${BROKEN.text}\n${"# a line of the file\n".repeat(48_000)}`,
    ));
});

describe("the first setup", AT_ONCE, () => {
  /** The step of the agents, before `Connect and open`. */
  const inSetup = async (run, options) => {
    const view = await harness.open({ address: "setup:agents:lite", ...options });
    try {
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
  /** Four files could not be written. `take`: which of them. */
  const inStep = (run, { take = [0, 4], ...options } = {}) =>
    inSetup(async (view, page) => {
      await connectInSetup(view, (await failedFiles(view)).slice(...take));
      await run(view, page);
    }, options);
  const openIt = async (view, page) => {
    await stepButton(view, /^Open it: /).click();
    await file(page).waitFor();
  };
  /** The file that cannot be read is open in the place of the step. */
  const inOpened = (run, options) =>
    inSetup(async (view, page) => {
      await withFile(page, BROKEN.text);
      await connectInSetup(view, []);
      await openIt(view, page);
      await run(view, page);
    }, options);
  const problems = (page) => page.locator(".setup-problems li");
  const isOver = async (view) =>
    (await view.acts("settings")).some(({ change }) => change.setup === true);
  /** Codex as the main process gives it when these files are left. */
  const answerWith = async (view, method, failed) => {
    const agents = await view.page.evaluate(() => window.harness.sample.agents);
    await view.answer(method, { result: { agents, failed } });
  };
  /** With Tab, as a person comes to it. */
  const tabTo = async (page, name) => {
    for (let i = 0; i < 40; i += 1) {
      if ((await focused(page)) === name) return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Tab does not come to ${name}`);
  };

  for (const mode of ["lite", "pro"])
    test(`${mode}: each file has the button that repairs it, and a long path is cut`, () =>
      inStep(
        async (view, page) => {
          const rows = await problems(page).evaluateAll((all) =>
            all.map((one) => one.querySelector("button")?.innerText ?? null),
          );
          assert.deepEqual(rows, ["Open it", "Make it writable", "Try again", null]);
          assert.match(await problems(page).first().innerText(), /Line 14\./);
          const main = await page.locator(".ui-button-main").allInnerTexts();
          assert.deepEqual(main, ["Open LEMON"]);
          const path = problems(page).nth(2).locator(".ui-cut");
          await page.setViewportSize({ width: 480, height: 700 });
          assert.ok(await path.evaluate((one) => one.scrollWidth > one.clientWidth));
          // A tip goes away when the page scrolls under the pointer.
          await path.scrollIntoViewIfNeeded();
          await page.waitForTimeout(100);
          await path.hover();
          const whole = "~/.codex-with-a-long-name-of-a-second-home/for-the-work/hooks.json";
          await page.locator(".ui-tooltip", { hasText: whole }).waitFor();
        },
        { address: `setup:agents:${mode}` },
      ));

  test("Try again and Make it writable ask for the one file, and the focus goes on to the next", () =>
    inStep(
      async (view, page) => {
        const [writable, again] = (await failedFiles(view)).slice(1, 3);
        await answerWith(view, "writable", [again]);
        await stepButton(view, /^Make it writable: /).focus();
        await page.keyboard.press("Enter");
        await stepButton(view, /^Make it writable: /).waitFor({ state: "detached" });
        assert.deepEqual(await view.acts("writable"), [
          { do: "writable", agent: "codex", path: writable.path },
        ]);
        assert.equal(await focused(page), `Try again: ${again.path}`);
        await answerWith(view, "connect", []);
        await page.keyboard.press("Enter");
        await problems(page).waitFor({ state: "detached" });
        assert.deepEqual((await view.acts("connect")).at(-1), { do: "connect", agents: ["codex"] });
        assert.equal(await focused(page), "Connect and open");
        assert.equal(await isOver(view), false);
        await page.keyboard.press("Enter");
        await page.locator(".setup").waitFor({ state: "detached" });
        assert.equal(await isOver(view), true);
      },
      { take: [1, 3] },
    ));

  test("a file that is tried again keeps its line, and the step does not say that all are", () =>
    inStep(async (view, page) => {
      await view.answer("connect", { never: true });
      const again = stepButton(view, /^Try again: /);
      await again.click();
      assert.equal(await again.getAttribute("aria-busy"), "true");
      assert.equal(await problems(page).count(), 4);
      assert.equal(await stepButton(view, /^Open it: /).isDisabled(), true);
      assert.equal(await stepButton(view, /^Try again$/).isDisabled(), true);
      assert.equal(await page.getByText("Connecting…").count(), 0);
    }));

  test("the reason of a refusal is in sight, and the line of the file stays", () =>
    inStep(async (view, page) => {
      const message = "This file or its folder belongs to somebody else.";
      await view.answer("writable", { error: { kind: "unsupported", message } });
      await stepButton(view, /^Make it writable: /).click();
      const said = page.getByRole("alert").getByText(message);
      await said.waitFor();
      const [line, list] = [
        await said.boundingBox(),
        await page.locator(".setup-problems").boundingBox(),
      ];
      assert.ok(line.y >= list.y && line.y + line.height <= list.y + list.height);
      assert.equal(await problems(page).count(), 4);
    }));

  test("a file is repaired with the keys alone, and Enter opens LEMON", () =>
    inOpened(async (view, page) => {
      // Back to the button that opened it, and in again.
      assert.equal(await focused(page), "Text of config.toml");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      assert.equal(await focused(page), "Back");
      await page.keyboard.press("Enter");
      await file(page).waitFor({ state: "detached" });
      assert.equal(await focused(page), "Open it: ~/.codex/config.toml");
      await page.keyboard.press("Enter");
      await file(page).waitFor();
      await page.keyboard.press("Shift+Tab");
      assert.equal(await focused(page), "Edit");
      await page.keyboard.press("Enter");
      await field(page).waitFor();
      // The caret is at the line where the reader stopped.
      await page.keyboard.press(LINE_END);
      await page.keyboard.type("]");
      await page.keyboard.press("Control+s");
      await page.getByRole("checkbox").first().waitFor();
      await problems(page).waitFor({ state: "detached" });
      assert.deepEqual((await files(page)).saved, [FIXED]);
      assert.deepEqual((await view.acts("connect")).at(-1), { do: "connect", agents: ["codex"] });
      assert.equal(await focused(page), "Connect and open");
      await page.keyboard.press("Enter");
      await page.locator(".setup").waitFor({ state: "detached" });
    }));

  test("a text that is still wrong is saved, and its line is there with the button", () =>
    inOpened(async (_view, page) => {
      await startEditing(page);
      await page.keyboard.press(TEXT_START);
      await page.keyboard.type("# mine\n");
      await page.keyboard.press("Control+s");
      await problems(page).getByText("LEMON cannot read this file.").waitFor();
      await page.waitForFunction(() => !document.querySelector("[aria-busy]"));
      assert.equal((await files(page)).saved.length, 1);
      assert.equal(await focused(page), "Open it: ~/.codex/config.toml");
    }));

  test("a file that changed meanwhile is refused, and Reload asks and shows it", () =>
    inOpened(async (_view, page) => {
      await startEditing(page);
      await page.keyboard.type("# mine ");
      await page.evaluate(() => void (window.files.text = "theirs = true\n"));
      await page.keyboard.press("Control+s");
      await told(page).getByText("This file changed after it was opened.").waitFor();
      assert.match(await field(page).inputValue(), /# mine/);
      await press(page, "Reload");
      await press(page, "Discard");
      await page.waitForFunction(
        () => document.querySelector(".agent-file textarea")?.value === "theirs = true\n",
      );
      assert.deepEqual((await files(page)).saved, []);
      assert.equal(await problems(page).count(), 0, "the step is not there yet");
    }));

  test("each way out asks once where something was typed, and Escape stays", () =>
    inOpened(async (view, page) => {
      const back = () => stepButton(view, /^Back: /).click();
      const onward = () => stepButton(view, /^Open LEMON$/).click();
      await startEditing(page);
      await page.keyboard.type("x");
      for (const way of [() => press(page, "Back"), back, onward]) {
        await way();
        await told(page).getByText("Discard the changes to config.toml?").waitFor();
        assert.equal(await focused(page), "Keep editing");
        await page.keyboard.press("Escape");
        assert.equal(await focused(page), "field");
        assert.match(await field(page).inputValue(), /x\[mcp_servers/);
      }
      assert.equal(await isOver(view), false);
      await back();
      await press(page, "Discard");
      await page.getByRole("radio", { name: /^Lite/ }).waitFor();
      assert.equal(await focused(page), "How much do you want to see?");
      await page.getByRole("button", { name: "Next", exact: true }).click();
      await openIt(view, page);
      // Nothing was typed: nothing is asked.
      await onward();
      await page.locator(".setup").waitFor({ state: "detached" });
      assert.equal(await isOver(view), true);
      assert.deepEqual((await files(page)).saved, []);
      await openSettings(view, "agents");
      assert.equal(await file(page).count(), 0);
    }));

  const placeInStep = (mode, size) =>
    inStep(
      async (view, page) => {
        const { text } = BROKEN;
        await view.answer("agentFile", { result: { text, hash: "0a".repeat(32) } });
        const place = async (name) => {
          const { x, y, width } = await stepButton(view, name).boundingBox();
          return [x, x + width, y].map(Math.round);
        };
        const [left, , top] = await place(/^Back$/);
        const [, right] = await place(/^Open LEMON$/);
        await openIt(view, page);
        const [nowLeft, , nowTop] = await place(/^Back: /);
        assert.deepEqual([nowLeft, nowTop], [left, top]);
        assert.equal((await place(/^Open LEMON$/))[1], right);
        const seen = await box(page).boundingBox();
        assert.ok(seen.height > 300, `${seen.height}`);
      },
      { address: `setup:agents:${mode}`, size },
    );
  test("what was refused and four files with their reasons are seen whole in its own window", async () => {
    for (const { name, draft, before } of SETUP_REPAIRED.filter((one) =>
      /-refused-.*-wide$/.test(one.name),
    ))
      await inSetup(
        async (view, page) => {
          await before(view);
          const hidden = await page
            .locator(".setup-problems")
            .evaluate((one) => one.scrollHeight - one.clientHeight);
          assert.equal(hidden, 0, name);
        },
        { address: draft },
      );
  });
  test("the buttons of the step stay at their place, and the text has the rest", async () => {
    for (const mode of ["lite", "pro"]) {
      await placeInStep(mode);
      await placeInStep(mode, { width: 1440, height: 900 });
    }
  });

  test("at 480 px the file is as high as the window, and scrolls in itself", () =>
    inOpened(
      async (_view, page) => {
        const foot = await page.locator(".setup-box > footer").boundingBox();
        assert.ok(foot.y + foot.height <= 900 && foot.y > 700, JSON.stringify(foot));
        const { scrolls, whole } = await page.evaluate(() => {
          const at = (one) => document.querySelector(one);
          return {
            scrolls: at(".agent-file-box").scrollHeight > at(".agent-file-box").clientHeight,
            whole: at(".setup").scrollHeight <= at(".setup").clientHeight,
          };
        });
        assert.deepEqual({ scrolls, whole }, { scrolls: true, whole: true });
      },
      { size: { width: 480, height: 900 } },
    ));

  test("a change of the language reaches the list and the file", () =>
    inOpened(async (view, page) => {
      await startEditing(page);
      await view.send({ type: "look", language: "ko", dark: false });
      await stepButton(view, /^저장/).waitFor();
      await press(page, "이전");
      await page.getByText("파일 1개를 쓰지 못했습니다.").waitFor();
      await stepButton(view, /^파일 열기: /).waitFor();
    }));
});

describe("an older host that stays", AT_ONCE, () => {
  const LEFT = {
    host: {
      ...{ state: "failed", reason: "olderHost", version: "0.0.9" },
      why: { code: "versions.older.stays", args: { process: "lemonade-host serve" }, text: "" },
    },
  };
  const atCard = async (options, run) => {
    const older = { result: { version: "0.0.9", process: 41208, running: 1 } };
    const answers = { ...SETTINGS.answers, olderHost: older, ...options.answers };
    const view = await harness.open({ address: "lite:start", ...LEFT, ...options, answers });
    try {
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
  const end = (page) => page.getByRole("button", { name: "End it", exact: true });
  const question = (page) => page.getByRole("dialog", { name: "End the older LEMON?" });

  test("is ended after one question, which names it and what ends with it", () =>
    atCard({ answers: { endHost: { result: null } } }, async (view, page) => {
      await end(page).click();
      await question(page).waitFor();
      const text = await question(page).innerText();
      assert.match(text, /LEMON 0\.0\.9, process 41208/);
      assert.match(text, /One task that was started in the app still runs there\./);
      assert.equal(await focused(page), "Cancel");
      await page.keyboard.press("Escape");
      await question(page).waitFor({ state: "detached" });
      assert.deepEqual(await view.acts("endHost"), []);
      // A dialog gives the focus back in the task after it is gone, and until then the page has it.
      await page.waitForFunction(() => document.activeElement !== document.body);
      assert.equal(await focused(page), "End it");
      await page.keyboard.press("Enter");
      await question(page).getByRole("button", { name: "End it" }).click();
      await question(page).waitFor({ state: "detached" });
      assert.deepEqual(await view.acts("endHost"), [{ do: "endHost" }]);
    }));

  test("a refusal stands in the question while the older one is there", () => {
    const message = "The system did not end process 41208.";
    const answers = { endHost: { error: { kind: "internal", message } } };
    return atCard({ answers }, async (_view, page) => {
      await end(page).click();
      await question(page).getByRole("button", { name: "End it" }).click();
      await question(page).getByRole("alert").getByText(message).waitFor();
    });
  });

  test("one that is not found is said in the card", () => {
    const answers = { olderHost: { error: { kind: "not_found", message: "Not found." } } };
    return atCard({ answers }, async (_view, page) => {
      await end(page).click();
      await page.getByRole("alert").getByText("Not found.").waitFor();
      assert.equal(await question(page).count(), 0);
      assert.deepEqual(await measure(page, { within: ".app-main" }), []);
      assert.deepEqual(await measureControls(page, { within: ".app-main" }), []);
    });
  });
});

/** The field of the file shows the focus by its caret alone, as the one of the timeline does. */
const measureButField = async (page, within) =>
  (await measureControls(page, { within })).filter(
    ({ kind, what }) => !(kind === "focus" && what.startsWith("textarea.")),
  );

// Each language and each theme once: letters are cut by a language, contrast is lost by a theme.
for (const look of [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
])
  describe(`can be read and reached: ${look.language}, ${look.theme}`, AT_ONCE, () => {
    for (const { name, draft, size = sizeOf(draft), open, before } of REPAIRED)
      test(name, async () => {
        const view = await harness.open({ address: draft, size, ...look, ...open });
        try {
          await before(view);
          const within = "[role=dialog]";
          assert.deepEqual(await measure(view.page, { within }), []);
          assert.deepEqual(await measureButField(view.page, within), []);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      });
    for (const { name, draft, size, open, before } of SETUP_REPAIRED)
      test(name, async () => {
        const view = await harness.open({ address: draft, size, ...look, ...open });
        try {
          await before(view);
          const within = ".app-main";
          // What is off while a file is tried again is dimmed on purpose.
          assert.deepEqual(await measure(view.page, { within, quiet: ":disabled" }), []);
          assert.deepEqual(await measureButField(view.page, within), []);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      });
  });
