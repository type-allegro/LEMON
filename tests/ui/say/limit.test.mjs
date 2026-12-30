// A conversation whose turn ended at a usage limit, in the message bar of the canvas and in the tab
// `Conversation` of the timeline (docs/inside.md section 10): its word, the sentence of its agent, and the
// notification at the end of the limit.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled } from "../canvas/window.mjs";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { CLAUDE, CODEX, nowAt, reached, SENTENCES } from "../story/limit.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const DAY = 24 * 60;
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
const SAID = {
  en: {
    ...{ word: "Usage limit reached", cancel: "Cancel" },
    tell: (time) => `Tell me at ${time}`,
    told: (time) => `LEMON tells you at ${time}`,
    over: (time) => `The limit ended at ${time}`,
    far: (time) => `The limit ends at ${time}`,
    ...{ tomorrow: "Dec 26 17:00", later: "Jan 6, 2027 14:31" },
  },
  ko: {
    ...{ word: "사용량 한도 도달", cancel: "취소" },
    tell: (time) => `${time}에 알림 받기`,
    told: (time) => `LEMON이 ${time}에 알립니다`,
    over: (time) => `한도가 ${time}에 풀렸습니다`,
    far: (time) => `한도가 ${time}에 풀립니다`,
    ...{ tomorrow: "12월 26일 17:00", later: "2027년 1월 6일 14:31" },
  },
};
const WIDE = { width: 1440, height: 900 };

/** The two screens: where the conversation is shown, and where its standing is said in a word. */
const SCREENS = {
  canvas: {
    scene: "lite-now",
    small: { width: 360, height: 720 },
    place: ".cv-say:not(.cv-say-leaves)",
    async open(page) {
      await page.keyboard.press("Control+l");
    },
    word: (page) => page.locator(".cv-say:not(.cv-say-leaves) > header"),
  },
  timeline: {
    scene: "pro-now",
    small: { width: 360, height: 720 },
    place: ".tl-talk",
    open: (page) =>
      page.evaluate(async () => {
        const { useTimeline } = await window.harness.app.timeline();
        const page = innerWidth < 720 ? "talk" : null;
        useTimeline.getState().set({ call: null, right: "talk", tab: "time", at: null, page });
      }),
    word: (page) => page.locator(".tl-talk-head"),
  },
};

async function withTalk(screen, { at, ...options }, run) {
  const { place, open } = SCREENS[screen];
  const view = await harness.open({ size: WIDE, ...at.options, ...options });
  try {
    await settled(view);
    await open(view.page);
    await view.page.locator(place).waitFor();
    await settled(view);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const limit = (page) => page.locator(".say-limit");
const end = (page) => page.locator(".say-limit-end");
const button = (page) => end(page).getByRole("button");
const field = (page, screen) => page.locator(SCREENS[screen].place).getByRole("textbox");
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const isFocused = (locator) => locator.evaluate((one) => one === document.activeElement);
const told = (view, reminders) => view.send({ type: "reminders", reminders });
/** The conversations as the host of the test tells them now. */
/** LEMON went on with it, so its name has a second mark. */
const IN_LEMON = { reach: { by: "lemon", send: "now", why: null, hold: null } };
const callsOf = (page) => page.evaluate(() => window.harness.sample.state.calls);
/** A second press this soon would be that of a double click. */
const PAUSE = 550;

/** Nothing is cut or covered, and the field below the sentence is in sight. */
async function isWhole(page, screen, size) {
  const { place } = SCREENS[screen];
  assert.deepEqual(await measure(page, { within: place, quiet: ":disabled" }), []);
  assert.deepEqual(await measureControls(page, { within: place }), []);
  const box = await field(page, screen).boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= size.height, `the field is at ${box.y}`);
  const block = await limit(page).boundingBox();
  assert.ok(block.y >= 0 && block.y + block.height <= box.y, "the limit stands above the field");
  assert.ok(block.x >= 0 && block.x + block.width <= size.width, "inside the window");
}

for (const [screen, { scene, small, word }] of Object.entries(SCREENS))
  describe(`a conversation at a usage limit, ${screen}`, { concurrency: 4 }, () => {
    for (const [language, theme] of LOOKS) {
      const says = SAID[language];
      const { cancel } = says;
      const STATES = [
        ["a time ahead", { until: 149 }, "", says.tell("17:00")],
        ["another day", { until: DAY + 149 }, "", says.tell(says.tomorrow)],
        ["a notification that is set", { until: 149 }, says.told("17:00"), cancel],
        ["a time that passed", { until: -31 }, says.over("14:00"), null],
        ["a time too far ahead", { until: 12 * DAY }, says.far(says.later), null],
      ];

      for (const size of [WIDE, small])
        test(`says it with each kind of end, ${language}, ${theme}, ${size.width}`, async () => {
          const first = reached(scene, { until: null });
          await withTalk(screen, { at: first, language, theme, size }, async (view, page) => {
            const says = async (name, sentence, press) => {
              await settled(view);
              assert.ok((await textOf(word(page))).includes(SAID[language].word), name);
              assert.equal(await limit(page).locator("header").innerText(), "Claude Code");
              const own = limit(page).locator(".say-limit-text");
              assert.equal(await own.innerText(), SENTENCES.short, name);
              if (sentence !== undefined)
                assert.equal(await end(page).getByRole("status").textContent(), sentence, name);
              assert.deepEqual(await button(page).allInnerTexts(), press ? [press] : [], name);
              await isWhole(page, screen, size);
            };
            await says("no time");
            assert.equal(await end(page).count(), 0);
            for (const [name, options, sentence, press] of STATES) {
              const { limit: next, reminders } = reached(scene, options);
              await told(view, press === cancel ? reminders : []);
              await view.put(nowAt(await callsOf(page), [CLAUDE], next));
              await end(page)
                .getByText(sentence || press, { exact: true })
                .waitFor();
              await says(name, sentence, press);
            }
          });
        });

      test(`a long sentence wraps, scrolls and leaves the field in sight, ${language}, ${theme}`, async () => {
        const at = reached(scene, { text: SENTENCES.long });
        for (const size of [WIDE, small])
          await withTalk(screen, { at, language, theme, size }, async (_view, page) => {
            const own = limit(page).locator(".say-limit-text");
            const box = await own.evaluate((one) => ({
              ...{ height: one.clientHeight, whole: one.scrollHeight, tab: one.tabIndex },
              ...{ width: one.clientWidth, wide: one.scrollWidth },
            }));
            assert.ok(box.whole > box.height && box.height <= 126, JSON.stringify(box));
            assert.ok(box.wide <= box.width, "it does not go on to the side");
            assert.equal(box.tab, 0, "the keys reach it");
            await own.focus();
            await page.keyboard.press("End");
            await page.waitForFunction(
              () => document.querySelector(".say-limit-text").scrollTop > 0,
            );
            await isWhole(page, screen, size);
          });
      });
    }

    test("its head has one line, and two with a second mark in a narrow window", async () => {
      for (const language of ["en", "ko"])
        for (const more of [{}, IN_LEMON]) {
          const at = reached(scene, { more });
          await withTalk(screen, { at, language, size: small }, async (_view, page) => {
            const { height } = await word(page).boundingBox();
            assert.ok(height <= (more === IN_LEMON ? 50 : 34), `${language}: ${height} high`);
            await isWhole(page, screen, small);
          });
        }
    });

    const { word: name, tell, told: tells, cancel } = SAID.en;

    test("Tell me sets the notification, Cancel takes it away, and the focus stays", () => {
      const at = reached(scene);
      return withTalk(screen, { at }, async (view, page) => {
        await button(page).focus();
        await page.keyboard.press("Enter");
        const wish = { do: "remind", call: CLAUDE };
        assert.deepEqual(await view.acts("remind"), [{ ...wish, at: at.until }]);
        await told(view, at.reminders);
        await end(page).getByText(tells("17:00")).waitFor();
        assert.ok(await isFocused(button(page)));
        assert.equal(await button(page).innerText(), cancel);
        await page.waitForTimeout(PAUSE);
        await page.keyboard.press("Enter");
        assert.deepEqual((await view.acts("remind")).at(-1), { ...wish, at: null });
        await told(view, []);
        await button(page)
          .filter({ hasText: tell("17:00") })
          .waitFor();
        assert.ok(await isFocused(button(page)));
        assert.equal(await end(page).getByRole("status").textContent(), "");
        // Nothing of all this went to the agent.
        for (const method of ["session.send", "session.continue", "session.resume"])
          assert.deepEqual(await view.calls(method), [], method);
      });
    });

    test("a double click sets it once and does not take it back", () => {
      const at = reached(scene);
      return withTalk(screen, { at }, async (view, page) => {
        await button(page).click();
        await told(view, at.reminders);
        await button(page).filter({ hasText: cancel }).click();
        assert.equal((await view.acts("remind")).length, 1);
      });
    });

    test("a refusal is said in its place, and goes with the next answer", () => {
      const refusal = {
        error: { message: "64 notifications wait already. Cancel one of them first." },
      };
      const at = reached(scene);
      const answers = { remind: refusal };
      return withTalk(screen, { at, answers }, async (view, page) => {
        await button(page).click();
        const alert = limit(page).getByRole("alert");
        await alert.waitFor();
        assert.equal(await alert.innerText(), refusal.error.message);
        assert.equal(await button(page).innerText(), tell("17:00"));
        await isWhole(page, screen, WIDE);
        await told(view, at.reminders);
        await alert.waitFor({ state: "detached" });
      });
    });

    test("only another conversation has a notification: this one offers its own", () =>
      withTalk(screen, { at: reached(scene) }, async (view, page) => {
        await told(view, [{ call: CODEX, at: reached(scene).until }]);
        await settled(view);
        assert.equal(await button(page).innerText(), tell("17:00"));
      }));

    test("the end that comes is said without a press", () => {
      const at = reached(scene, { until: 1 });
      return withTalk(screen, { at }, async (view, page) => {
        await told(view, at.reminders);
        await end(page).getByText(tells("14:32")).waitFor();
        await page.clock.setFixedTime(at.until + 1000);
        await told(view, []);
        await end(page).getByText(SAID.en.over("14:32")).waitFor();
        assert.equal(await button(page).count(), 0);
      });
    });

    test("while the host is away nothing new can be set, and what is set can be taken back", () => {
      const at = reached(scene);
      return withTalk(screen, { at }, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        await page.waitForFunction(() => document.querySelector(".say-limit-end button").disabled);
        await told(view, at.reminders);
        await button(page).filter({ hasText: cancel }).waitFor();
        assert.ok(await button(page).isEnabled());
      });
    });

    test("a conversation that goes on has neither the word nor the sentence", () =>
      withTalk(screen, { at: reached(scene) }, async (view, page) => {
        await limit(page).waitFor();
        await view.put(nowAt(await callsOf(page), [CLAUDE], null));
        await limit(page).waitFor({ state: "detached" });
        assert.ok(!(await textOf(word(page))).includes(name));
        assert.ok(await field(page, screen).isVisible());
      }));

    test("a screen reader is told the word, the agent, its sentence and what a press changed", () => {
      const at = reached(scene);
      return withTalk(screen, { at }, async (view, page) => {
        const region = page.getByRole("region", { name });
        const heard = await region.ariaSnapshot();
        assert.match(heard, /Claude/);
        assert.match(heard, /You’ve reached your 5-hour limit\./);
        assert.match(heard, /- status/);
        assert.match(heard, /button "Tell me at 17:00"/);
        await told(view, at.reminders);
        await region
          .getByRole("status")
          .filter({ hasText: tells("17:00") })
          .waitFor();
        assert.match(await region.ariaSnapshot(), /status: LEMON tells you at 17:00/);
      });
    });

    test("nothing of it is yellow or red", () =>
      withTalk(screen, { at: reached(scene) }, async (_view, page) => {
        const used = await limit(page).evaluate((own) => {
          const names = ["--yellow", "--yb", "--ybg", "--yt", "--red"];
          const known = names.filter((name) => getComputedStyle(own).getPropertyValue(name) !== "");
          const loud = known.map((name) => {
            const probe = document.createElement("i");
            probe.style.color = `var(${name})`;
            own.append(probe);
            const { color } = getComputedStyle(probe);
            probe.remove();
            return color;
          });
          return [own, ...own.querySelectorAll("*:not(header *)")].flatMap((one) => {
            const { color, backgroundColor, borderTopColor } = getComputedStyle(one);
            return [color, backgroundColor, borderTopColor].filter((colour) =>
              loud.includes(colour),
            );
          });
        });
        assert.deepEqual(used, []);
      }));
  });

test("the pill of the canvas says it behind its conversation, wide and in the narrowest window", async () => {
  for (const [language, { word }] of Object.entries(SAID))
    for (const [size, more] of [WIDE, SCREENS.canvas.small].flatMap((size) => [
      [size, {}],
      [size, IN_LEMON],
    ])) {
      const { options } = reached(size === WIDE ? "lite-now" : "lite-list", { more });
      const change = (sample) => {
        options.change(sample);
        // A narrow window has the way back to the requests in this place as long as one waits.
        sample.state.requests = [];
      };
      const view = await harness.open({ ...options, change, language, size });
      try {
        await settled(view);
        const pill = view.page.locator(".cv-follow");
        await pill.locator(".say-mark").getByText(word, { exact: true }).waitFor();
        assert.deepEqual(await measure(view.page, { within: ".cv-follow" }), []);
        const button = await pill.getByRole("button").last().boundingBox();
        assert.ok(button.x + button.width <= size.width - 16, "the button stays inside the window");
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    }
});
