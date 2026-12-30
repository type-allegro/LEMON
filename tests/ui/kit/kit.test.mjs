// The parts that the canvas and the timeline share, in both looks and themes and both languages: every
// part draws, a button answers a click and its key, and nothing is cut (docs/desktop.md section 15.3).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openKit } from "./page.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const LOOKS = ["canvas", "timeline"];
const THEMES = ["light", "dark"];
const LANGUAGES = ["en", "ko"];
const STATES = ["todo", "doing", "waiting", "done", "stopped", "dropped"];
/** A part of each kind, by its class. */
const PARTS = [
  ".kit-sti",
  ".kit-ag",
  ".kit-ags",
  ".kit-ico",
  ".kit-src",
  ".kit-pm",
  ".kit-btn",
  ".kit-toggle",
  ".kit-code",
  ".kit-cl-add",
  ".kit-cl-del",
  ".kit-cl-gap",
  ".kit-cl-more",
];

/**
 * The colours of the reference (ui/kit/tokens.css) miss 4.5 to 1 by a little for numbers and comments
 * on an added or removed line in the light theme (4.3 to 4.48). The page has one such word, the number
 * on a removed line. The colours are not the parts' to change.
 */
const isKnown = ({ kind, what }, theme, look) =>
  kind === "contrast" && what === "25" && theme === "light" && look === "canvas";

const withKit = async (options, run) => {
  const view = await openKit(harness, options);
  try {
    await run(view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const sheet = (page, look) => page.locator(`[data-look="${look}"]`);
const styleOf = (element, name) =>
  element.evaluate((one, name) => getComputedStyle(one).getPropertyValue(name), name);

for (const theme of THEMES)
  for (const language of LANGUAGES)
    describe(`${language}, ${theme}`, () => {
      for (const look of LOOKS)
        test(`every part is drawn in the ${look} look and nothing is cut`, () =>
          withKit({ theme, language }, async (page) => {
            for (const part of PARTS) {
              const box = await sheet(page, look).locator(part).first().boundingBox();
              assert.ok(box && box.width > 0 && box.height > 0, `${part} is not drawn`);
            }
            const within = `[data-look="${look}"]`;
            // A button that cannot be pressed is dimmed on purpose.
            const found = await measure(page, { within, quiet: ":disabled" });
            assert.deepEqual(
              found.filter((one) => !isKnown(one, theme, look)),
              [],
            );
            assert.deepEqual(await measureControls(page, { within }), []);
          }));
    });

describe("the states and the words", () => {
  const WORDS = {
    en: {
      states: ["To do", "In progress", "Waiting", "Done", "Stopped", "Removed"],
      sources: ["Estimate", "Agent said", "Verified"],
      agents: ["Claude", "Codex", "Cursor", "You"],
      time: { clock: "14:31", passed: "3 min", count: "5 min" },
    },
    ko: {
      states: ["할 일", "진행 중", "답 대기", "완료", "중지됨", "제외"],
      sources: ["추정", "에이전트 메시지", "확인됨"],
      agents: ["Claude", "Codex", "Cursor", "나"],
      time: { clock: "14:31", passed: "3분째", count: "5분" },
    },
  };
  for (const [language, words] of Object.entries(WORDS))
    test(language, () =>
      withKit({ language }, async (page) => {
        const lite = sheet(page, "canvas");
        for (const [i, name] of words.states.entries())
          assert.equal(
            await lite
              .locator(`.kit-sti[data-state="${STATES[i]}"]`)
              .first()
              .getAttribute("aria-label"),
            name,
          );
        assert.deepEqual(await lite.locator(".kit-src").allTextContents(), words.sources);
        assert.deepEqual(
          await lite.locator(".sheet-name:has(> .kit-ag)").allTextContents(),
          words.agents,
        );
        for (const [kind, text] of Object.entries(words.time))
          assert.equal(await lite.locator(`[data-time="${kind}"]`).textContent(), text);
      }),
    );

  test("the classes of an agent give what stands inside its colour", () =>
    withKit({}, async (page) => {
      for (const look of LOOKS) {
        const one = sheet(page, look);
        const colour = (name) =>
          one.evaluate((element, name) => {
            const probe = element.appendChild(document.createElement("i"));
            probe.style.color = `var(${name})`;
            const found = getComputedStyle(probe).color;
            probe.remove();
            return found;
          }, name);
        for (const [agent, token] of [
          ["claude-code", "--cc"],
          ["codex", "--cx"],
          ["cursor", "--cu"],
          ["me", look === "canvas" ? "--me" : "--ink"],
        ]) {
          const ring = one.locator(`[data-of="${agent}"] .kit-sti-ring`);
          const wanted = look === "canvas" || agent !== "me" ? await colour(token) : null;
          if (wanted) assert.equal(await styleOf(ring, "stroke"), wanted, `${look} ${agent}`);
        }
      }
      // The look of Pro also has the ground and the words of an agent's labels.
      const chip = sheet(page, "timeline").locator(".sheet-chip.kit-of-codex");
      assert.notEqual(await styleOf(chip, "background-color"), "rgba(0, 0, 0, 0)");
    }));

  test("the ring of a step is as long as its part", () =>
    withKit({}, async (page) => {
      const rings = sheet(page, "canvas").locator('.kit-sti[width="24"] .kit-sti-ring');
      const lengths = await rings.evaluateAll((all) =>
        all.map((one) => {
          const [drawn, around] = one.getAttribute("stroke-dasharray").split(" ").map(Number);
          return Math.round((drawn / around) * 100) / 100;
        }),
      );
      // The mark of the sizes, then no part, none of it, a quarter, 62 % and all of it.
      assert.deepEqual(lengths, [0.62, 0.06, 0.06, 0.25, 0.62, 1]);
    }));
});

describe("the two looks and themes", () => {
  const colours = async (theme) => {
    const all = {};
    await withKit({ theme }, async (page) => {
      for (const look of LOOKS) {
        const one = sheet(page, look);
        all[look] = {
          ink: await styleOf(one, "color"),
          yellow: await styleOf(one.locator(".kit-btn-yellow").first(), "background-color"),
          waiting: await styleOf(one.locator(".kit-sti-wait").first(), "fill"),
          claude: await styleOf(one.locator(".kit-ag-claude-code").first(), "color"),
        };
      }
    });
    return all;
  };

  test("each takes its colours from its tokens", async () => {
    const light = await colours("light");
    const dark = await colours("dark");
    assert.equal(light.canvas.yellow, "rgb(255, 210, 63)");
    assert.equal(light.timeline.yellow, "rgb(255, 210, 31)");
    assert.equal(light.canvas.waiting, "rgb(255, 210, 63)");
    assert.equal(dark.timeline.waiting, "rgb(255, 210, 31)");
    assert.equal(light.canvas.claude, "rgb(217, 119, 87)");
    for (const look of LOOKS) assert.notEqual(light[look].ink, dark[look].ink, look);
    assert.notEqual(light.canvas.ink, light.timeline.ink);
  });
});

describe("a button", () => {
  const pressed = async (page, look) =>
    JSON.parse(await sheet(page, look).getAttribute("data-pressed"));

  for (const [look, key] of [
    ["canvas", "Alt+a"],
    ["timeline", "Alt+d"],
  ])
    test(`of the ${look} look answers a click, its key and Enter`, () =>
      withKit({}, async (page) => {
        const one = sheet(page, look);
        for (const name of ["main", "yellow", "dark", "plain"]) {
          await one.locator(`[data-try="${name}"]`).click();
          assert.equal((await pressed(page, look))[name], 1, name);
        }
        const main = one.locator('[data-try="main"]');
        assert.equal(
          await main.getAttribute("aria-keyshortcuts"),
          key.replace("+a", "+A").replace("+d", "+D"),
        );
        assert.equal(await main.locator("kbd").textContent(), key === "Alt+a" ? "Alt A" : "Alt D");
        await page.keyboard.press(key);
        assert.equal((await pressed(page, look)).main, 2);
        await main.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Space");
        assert.equal((await pressed(page, look)).main, 4);
      }));

  test("that is off answers nothing", () =>
    withKit({}, async (page) => {
      const off = sheet(page, "canvas").locator('[data-try="off"]');
      assert.equal(await off.isDisabled(), true);
      await off.click({ force: true });
      await off.dispatchEvent("click");
      assert.equal((await pressed(page, "canvas")).off, 0);
    }));
});

describe("a toggle", () => {
  for (const look of LOOKS)
    test(`of the ${look} look switches on and off by a click and by its keys`, () =>
      withKit({}, async (page) => {
        const first = sheet(page, look).getByRole("switch", { name: `First ${look}` });
        const checked = () => first.getAttribute("aria-checked");
        assert.equal(await checked(), "true");
        await first.click();
        assert.equal(await checked(), "false");
        await first.press("Space");
        assert.equal(await checked(), "true");
        await first.press("Enter");
        assert.equal(await checked(), "false");
        const off = sheet(page, look).getByRole("switch", { name: `Third ${look}` });
        assert.equal(await off.isDisabled(), true);
      }));
});

describe("a line of code that is too long", () => {
  test("ends with dots and says the whole at the pointer", () =>
    withKit({}, async (page) => {
      const line = page.locator("[data-long] .kit-cl-tx").first();
      const isCut = await line.evaluate((one) => one.scrollWidth > one.clientWidth);
      assert.equal(isCut, true);
      await line.hover();
      const tip = page.locator(".ui-tooltip");
      await tip.waitFor();
      assert.match(
        await tip.textContent(),
        /^const note = ".*does not fit in the narrow box\. ";$/,
      );
    }));
});
