// The time board in the page: every scene in both languages and brightnesses, the places of the
// reference, the looks of a clip, the line of the moment, what a click does, and the three groupings.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { SCENES, time } from "../story/engine.ts";
import { openBoard } from "./page.ts";

/** Pages at the same time. The computer has other work too. */
const SOME = { concurrency: 3 };

let harness;
before(async () => void (harness = await openHarness()));
after(() => harness.close());

/** Opens a view, looks at it, and asks that the page had nothing to complain about. */
async function look(options, see) {
  const view = await openBoard(harness, options);
  try {
    await see(view.page, view);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const chosen = (page, ...keys) =>
  page.evaluate((keys) => {
    const all = window.timeline.getState();
    return Object.fromEntries(keys.map((key) => [key, all[key]]));
  }, keys);
const set = (page, change) =>
  page.evaluate((change) => {
    window.timeline.getState().set(change);
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, change);
const boxes = (page, selector) =>
  page.locator(selector).evaluateAll((all) =>
    all.map((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return [x, y, width, height].map((value) => Math.round(value * 10) / 10);
    }),
  );
const near = (is, asked, by = 0.6) =>
  asked.forEach((value, i) =>
    assert.ok(Math.abs(is[i] - value) <= by, `${JSON.stringify(is)} is ${JSON.stringify(asked)}`),
  );
const clip = (page, step, kind = "work") =>
  page.locator(`[data-clip][data-step="${step}"][data-look="${kind}"]`).first();
/** The place of a minute of the story, by what is seen. */
const placeOf = async (page, minute) => {
  const [line] = await boxes(page, ".tl-line");
  return line[0] + 1 + ((minute - 41) * 1238) / 50;
};

describe("the scenes", () => {
  const scenes = SCENES.filter((name) => name.startsWith("pro-") && name !== "pro-before");
  for (const language of ["ko", "en"])
    test(`have no error in ${language}, light and dark, in the workbench and wide`, async () => {
      const left = [...scenes];
      const work = async () => {
        for (let scene = left.shift(); scene; scene = left.shift())
          await look({ scene, language }, async (page) => {
            for (const theme of ["light", "dark"])
              for (const wide of [false, true]) {
                await page.evaluate((theme) => {
                  document.documentElement.dataset.theme = theme;
                }, theme);
                await set(page, { wide });
                const which = `${scene}, ${theme}${wide ? ", wide" : ""}`;
                assert.equal(
                  await page.evaluate(() => document.documentElement.dataset.theme),
                  theme,
                );
                assert.ok((await page.locator(".tl-head").count()) > 0, which);
                assert.equal(await page.locator(".tl-over").count(), wide ? 1 : 0, which);
                const texts = await page.locator(".page").innerText();
                assert.doesNotMatch(texts, /board\.|undefined|NaN|\{/, which);
              }
          });
      };
      await Promise.all(Array.from({ length: SOME.concurrency }, work));
    });

  test("say their own words in both languages", async () => {
    for (const [language, words] of [
      ["ko", ["저장", "테스트", "결정"]],
      ["en", ["Saves", "Tests", "Decisions"]],
    ])
      await look({ language }, async (page) =>
        assert.deepEqual(await page.locator(".tl-marks-label").allInnerTexts(), words),
      );
  });
});

describe("the places of the reference (SPEC.md chapter 17)", SOME, () => {
  test("in the workbench", () =>
    look({ language: "ko" }, async (page) => {
      near((await boxes(page, ".tl-clock"))[0], [178, 486, 1238, 24]);
      near((await boxes(page, ".tl-line"))[0], [746.5, 486, 2]);
      const heads = await boxes(page, ".tl-head");
      assert.deepEqual(
        heads.map(([, y]) => y),
        [518, 571, 624, 725],
      );
      near((await boxes(page, '[data-step="b1"]'))[0], [178, 518, 394.2, 43], 1);
      const marks = await boxes(page, ".tl-marks");
      near(marks[0], [0, 786, 1440, 86]);
    }));

  test("in the wide board, with the whole time in small", () =>
    look({ language: "ko", wide: true }, async (page) => {
      near((await boxes(page, ".tl-clock"))[0], [214, 252, 1202, 24]);
      assert.deepEqual(
        (await boxes(page, ".tl-head")).map(([, y, , height]) => [y, height]),
        [
          [310, 64],
          [414, 64],
          [518, 133],
          [691, 64],
        ],
      );
      near((await boxes(page, ".tl-over"))[0], [262, 62, 466, 95]);
      near((await boxes(page, ".tl-line"))[0].slice(1, 2), [60]);
      assert.equal(await page.locator(".tl-marks").count(), 0);
    }));

  test("in a narrow window", () =>
    look({ size: { width: 996, height: 900 } }, async (page) => {
      near((await boxes(page, ".tl-clock"))[0], [132, 486, 840, 24]);
      near((await boxes(page, ".tl-head"))[0].slice(2, 3), [96]);
    }));
});

describe("the looks of a clip", SOME, () => {
  const styleOf = (one, ...names) =>
    one.evaluate((element, names) => {
      const style = getComputedStyle(element);
      return names.map((name) => style[name]);
    }, names);

  test("what was done, what goes on, and the patterns of it", () =>
    look({}, async (page) => {
      const done = clip(page, "b1");
      assert.deepEqual(await styleOf(done, "borderTopRightRadius"), ["4px"]);
      const on = clip(page, "d1");
      assert.deepEqual(await styleOf(on, "borderTopLeftRadius", "borderTopRightRadius"), [
        "4px",
        "0px",
      ]);
      for (const name of ["dots", "even", "bars"])
        assert.ok((await done.locator(`.tl-pattern-${name}`).count()) > 0, name);
      const failed = page.locator(".tl-pattern-failed");
      assert.equal(await failed.count(), 1);
      assert.match((await styleOf(failed, "backgroundImage"))[0], /rgb\(211, 42, 28\)/);
    }));

  test("the two that wait are yellow and have their numbers, and end at now", () =>
    look({}, async (page) => {
      const asks = page.locator('[data-look="asks"]');
      const numbers = (await asks.allInnerTexts()).filter((text) => text !== "");
      assert.deepEqual(numbers, ["1", "2"]);
      const [line] = await boxes(page, ".tl-line");
      for (const [x, , width] of await boxes(page, '[data-look="asks"]'))
        near([x + width], [line[0] + 1 - 2], 1);
      assert.deepEqual(await styleOf(asks.first(), "backgroundColor"), ["rgb(255, 210, 31)"]);
    }));

  test("a wait that is over is hatched", () =>
    look({ scene: "pro-change" }, async (page) => {
      const [image] = await styleOf(page.locator('[data-look="asked"]').first(), "backgroundImage");
      assert.match(image, /repeating-linear-gradient/);
      assert.equal(await page.locator('[data-look="asks"]').count(), 0);
    }));

  test("what is expected: to do, held by a request, new and dropped", async () => {
    await look({}, async (page) => {
      const held = page.locator('[data-look="ahead"].tl-clip-held');
      assert.ok((await held.count()) >= 4);
      const [line] = await boxes(page, ".tl-line");
      for (const [x] of await boxes(page, '[data-look="ahead"]'))
        assert.ok(x > line[0] + 2 + 5, "apart from the line of now");
    });
    await look({ scene: "pro-change" }, async (page) => {
      const fresh = page.locator(".tl-clip-new");
      assert.equal(await fresh.count(), 2);
      assert.deepEqual(await styleOf(fresh.first(), "borderTopStyle", "borderTopWidth"), [
        "solid",
        "2px",
      ]);
      const gone = page.locator('[data-look="dropped"] .tl-clipname');
      assert.match((await styleOf(gone, "textDecorationLine"))[0], /line-through/);
    });
  });

  test("a conversation that ended has a bar with its time", () =>
    look({ scene: "pro-ended" }, async (page) =>
      assert.deepEqual(await page.locator(".tl-end").allInnerTexts(), ["14:52"]),
    ));

  test("in the wide board they say how long, whose question it is and when the plan is done", async () => {
    await look({ language: "ko", wide: true }, async (page) => {
      assert.ok((await page.locator(".tl-clipnote").allInnerTexts()).includes("약 5분"));
      assert.equal(await page.locator(".tl-flag").count(), 2);
      assert.deepEqual(await page.locator(".tl-done").allInnerTexts(), ["0.4 완료"]);
    });
    // Right after the plan changed both ends stand there with their times.
    await look({ scene: "pro-change", wide: true }, async (page) => {
      const ends = await page.locator(".tl-done").allInnerTexts();
      assert.equal(ends.length, 2);
      for (const end of ends) assert.match(end, /^\d\d:\d\d$/);
      assert.equal(await page.locator(".tl-done-before").count(), 1);
    });
  });

  test("while the host is away nothing is expected, and the line goes on", () =>
    look({ scene: "pro-offline", language: "ko" }, async (page) => {
      assert.equal(await page.locator('[data-look="ahead"]').count(), 0);
      assert.equal(await page.locator(".tl-silent").innerText(), "14:31 이후 응답 없음");
      assert.equal(await page.locator(".tl-line").innerText(), "14:34");
      const [line] = await boxes(page, ".tl-line");
      const [yellow] = await boxes(page, '[data-look="asks"]');
      near([line[0] + 1 - (yellow[0] + yellow[2] + 2)], [(3 * 1238) / 50], 1.5);
    }));
});

describe("the line of the moment", SOME, () => {
  test("is dragged to an earlier moment and back to now", () =>
    look({ language: "ko" }, async (page) => {
      const [line] = await boxes(page, ".tl-line");
      const y = line[1] + 12;
      const target = await placeOf(page, 28);
      await page.mouse.move(line[0] + 1, y);
      await page.mouse.down();
      await page.mouse.move(target + 40, y, { steps: 4 });
      await page.mouse.move(target, y, { steps: 2 });
      await page.mouse.up();
      const { at, from } = await chosen(page, "at", "from");
      assert.ok(Math.abs(at - time(28)) < 5_000, new Date(at).toISOString());
      assert.notEqual(from, null, "the board stands still");
      assert.equal(await page.locator(".tl-line").innerText(), "14:18");
      // What comes after it is pale, nothing is expected, and the real now has its own line.
      assert.ok((await page.locator(".tl-clip.tl-clip-pale").count()) > 0);
      assert.equal(await page.locator('[data-look="ahead"]').count(), 0);
      assert.equal(await page.locator(".tl-real").innerText(), "14:31 지금");
      assert.equal(await clip(page, "b1").evaluate((one) => getComputedStyle(one).opacity), "1");

      await page.locator(".tl-real span").click();
      assert.deepEqual(await chosen(page, "at", "from", "playing"), {
        ...{ at: null, from: null, playing: false },
      });
      assert.equal(await page.locator(".tl-real").count(), 0);
    }));

  test("goes back to now when it is dragged there", () =>
    look({ chosen: { at: time(28) } }, async (page) => {
      const [line] = await boxes(page, ".tl-line");
      await page.mouse.move(line[0] + 1, line[1] + 12);
      await page.mouse.down();
      await page.mouse.move(1400, line[1] + 12, { steps: 4 });
      await page.mouse.up();
      assert.deepEqual(await chosen(page, "at", "from"), { at: null, from: null });
    }));

  test("goes where the ruler is pressed", () =>
    look({}, async (page) => {
      await page.mouse.click(await placeOf(page, 20), 498);
      const { at } = await chosen(page, "at");
      assert.ok(Math.abs(at - time(20)) < 5_000);
    }));

  test("goes by the keys: a minute, the next event, the start and now", () =>
    look({}, async (page) => {
      const line = page.locator(".tl-line");
      await line.focus();
      await page.keyboard.press("Shift+ArrowLeft");
      assert.equal((await chosen(page, "at")).at, time(40));
      await page.keyboard.press("ArrowLeft");
      const { at } = await chosen(page, "at");
      assert.ok(at < time(40) && at >= time(38), new Date(at).toISOString());
      await page.keyboard.press("Home");
      assert.equal((await chosen(page, "at")).at, time(0));
      assert.ok(await line.isVisible(), "the board came along");
      await line.focus();
      await page.keyboard.press("End");
      assert.deepEqual(await chosen(page, "at", "from"), { at: null, from: null });
    }));

  test("is seen when the moment was chosen before the board was there", () =>
    look({ chosen: { at: time(3), span: 15 } }, async (page) => {
      const [line] = await boxes(page, ".tl-line");
      const [ruler] = await boxes(page, ".tl-clock");
      assert.ok(line[0] >= ruler[0] - 1 && line[0] < ruler[0] + ruler[2]);
    }));

  test("is seen also when another part chose the moment", () =>
    look({}, async (page) => {
      await set(page, { at: time(3) });
      const [line] = await boxes(page, ".tl-line");
      const [ruler] = await boxes(page, ".tl-clock");
      assert.ok(line[0] >= ruler[0] - 1 && line[0] < ruler[0] + ruler[2]);
      await set(page, { at: null });
      assert.equal((await chosen(page, "from")).from, null);
    }));
});

describe("what is seen", SOME, () => {
  const middle = [800, 660];

  test("is dragged, and a drag opens nothing", () =>
    look({}, async (page) => {
      const [before] = await boxes(page, '[data-step="b1"]');
      await page.mouse.move(400, 540);
      await page.mouse.down();
      await page.mouse.move(500, 541, { steps: 5 });
      await page.mouse.up();
      const { from, step } = await chosen(page, "from", "step");
      assert.equal(step, null);
      near([(from - time(41)) / 60_000], [-23 - (100 * 50) / 1238], 0.1);
      const [now] = await boxes(page, '[data-step="b1"]');
      near([now[0] + now[2]], [before[0] + before[2] + 100], 1);
    }));

  test("is moved by the wheel, also sideways, and by Shift", () =>
    look({ chosen: { from: time(10) } }, async (page) => {
      await page.mouse.move(...middle);
      const minutes = async () => ((await chosen(page, "from")).from - time(0)) / 60_000;
      await page.mouse.wheel(1238 / 50, 0);
      await page.waitForTimeout(80);
      near([await minutes()], [11], 0.05);
      await page.mouse.wheel(0, 1238 / 50);
      await page.waitForTimeout(80);
      near([await minutes()], [12], 0.05);
      await page.keyboard.down("Shift");
      await page.mouse.wheel(0, 1238 / 50);
      await page.waitForTimeout(80);
      await page.keyboard.up("Shift");
      near([await minutes()], [13], 0.05);
    }));

  test("is zoomed round the pointer with Ctrl, from 15 minutes to 6 hours", () =>
    look({ chosen: { from: time(10) } }, async (page) => {
      const under = async () => {
        const { from, span } = await chosen(page, "from", "span");
        return (from - time(0)) / 60_000 + ((middle[0] - 178) / 1238) * span;
      };
      const before = await under();
      await page.mouse.move(...middle);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(80);
      assert.ok((await chosen(page, "span")).span < 50);
      near([await under()], [before], 0.05);
      for (const [turn, span] of [
        [-3000, 15],
        [6000, 360],
      ]) {
        await page.mouse.wheel(0, turn);
        await page.waitForTimeout(80);
        assert.equal((await chosen(page, "span")).span, span);
      }
      await page.keyboard.up("Control");
    }));

  test("is set by the bar of the zoom, which goes on following", () =>
    look({ language: "ko" }, async (page) => {
      await page.getByRole("button", { name: "작게" }).click();
      assert.deepEqual(await chosen(page, "span", "from"), { span: 62.5, from: null });
      await page.getByRole("button", { name: "크게" }).click();
      const slider = page.getByRole("slider", { name: "보이는 시간" });
      assert.equal(await slider.getAttribute("aria-valuetext"), "50분");
      await slider.click({ position: { x: 1, y: 10 } });
      assert.ok((await chosen(page, "span")).span > 340);
      assert.match(await page.locator(".tl-zoom b").innerText(), /시간$/);
    }));

  test("is everything with `Show all`, and what is pressed in the whole time in small", () =>
    look({ wide: true, language: "ko" }, async (page) => {
      await page.getByRole("button", { name: "전체 보기" }).click();
      const { from, span } = await chosen(page, "from", "span");
      assert.equal(from, time(0));
      near([span], [65], 1.5);
      await set(page, { span: 20 });
      const [x, y, width] = (await boxes(page, ".tl-over"))[0];
      await page.mouse.click(x + width / 2, y + 40);
      near([((await chosen(page, "from")).from - time(0)) / 60_000 + 10], [32.7], 1.5);
      await page.mouse.click(x + 1, y + 40);
      assert.equal((await chosen(page, "from")).from, time(0));
    }));
});

describe("a click", SOME, () => {
  test("on a clip opens its step, and twice the step in detail", () =>
    look({}, async (page) => {
      await clip(page, "b1").click();
      assert.deepEqual(await chosen(page, "step", "right", "page"), {
        ...{ step: "b1", right: "step", page: null },
      });
      assert.match(await clip(page, "b1").getAttribute("class"), /tl-clip-chosen/);
      await clip(page, "s1").dblclick();
      assert.deepEqual(await chosen(page, "step", "page"), { step: "s1", page: "step" });
    }));

  test("on a clip by the keys does the same", () =>
    look({}, async (page) => {
      await clip(page, "b1").focus();
      await page.keyboard.press("Enter");
      assert.equal((await chosen(page, "step")).step, "b1");
    }));

  test("on a save shows its moment and its file, on a check its moment", () =>
    look({}, async (page) => {
      const save = page.locator('[data-mark="save"]').nth(3);
      const [at, file] = await save.evaluate(({ dataset }) => [Number(dataset.at), dataset.file]);
      await save.click();
      assert.deepEqual(await chosen(page, "at", "file", "tree"), { at, file, tree: "files" });
      await set(page, { at: null });
      const check = page.locator('[data-mark="check"]').first();
      const then = await check.evaluate(({ dataset }) => Number(dataset.at));
      await check.click();
      assert.equal((await chosen(page, "at")).at, then);
      // The rows below end at the moment that is shown.
      const last = await page
        .locator("[data-mark]")
        .evaluateAll((all) => Math.max(...all.map(({ dataset }) => Number(dataset.at))));
      assert.equal(last, then);
    }));

  test("on a decision tells the frame which one, and takes it back", async () => {
    let known;
    await look({}, async (page) => {
      known = await page
        .locator('[data-mark="decision"]')
        .evaluateAll((all) => all.map(({ dataset }) => Number(dataset.at)));
    });
    const decisions = known.map((created, i) => ({
      ...{ id: 41 + i, number: i + 1, workspace: "w-expense-cli", key: "k", value: "v" },
      ...{ status: "assumption", actor: "claude-code", session: null, episode: null, event: null },
      ...{ rationale: null, paths: [], supersedes: null, replacedBy: null, created },
      ...{ confirmed: null, seq: 1 },
    }));
    const answers = { "journal.decisions": { result: { decisions } } };
    await look({ answers }, async (page) => {
      const own = page.locator('[data-mark="decision"][data-decision]').first();
      const id = await own.getAttribute("data-decision");
      await own.click();
      assert.deepEqual(await chosen(page, "decision", "at"), { decision: id, at: null });
      assert.equal(await own.getAttribute("aria-pressed"), "true");
      await own.click();
      assert.equal((await chosen(page, "decision")).decision, null);
    });
  });
});

describe("the rows", SOME, () => {
  const heads = (page) =>
    page
      .locator(".tl-head")
      .evaluateAll((all) =>
        all.map((one) => [...one.children].map(({ textContent }) => textContent)),
      );

  test("by feature have a name and a percentage", () =>
    look({ language: "ko" }, async (page) =>
      assert.deepEqual(await heads(page), [
        ["월 예산 한도", "47%"],
        ["사용 설명", "43%"],
        ["CSV 가져오기", "61%"],
        ["보고서 속도", "62%"],
      ]),
    ));

  test("a name that is longer than its column stays on one line and is whole in the row", () => {
    const LONG = "Give every price of the list two decimals";
    const change = (sample) =>
      Object.values(sample.plans).forEach((plan) => plan && (plan.features[0].name = LONG));
    return look({ language: "en", change }, async (page) => {
      const head = page.locator(".tl-head").first();
      assert.equal(await head.locator("b").textContent(), LONG);
      const { name, row, line, isCut } = await head.evaluate((one) => {
        const name = one.querySelector("b");
        const box = (of) => of.getBoundingClientRect();
        return {
          name: [box(name).top, box(name).bottom],
          row: [box(one).top, box(one).bottom],
          line: parseFloat(getComputedStyle(name).lineHeight),
          isCut: name.scrollWidth > name.clientWidth,
        };
      });
      assert.ok(isCut, "the name is longer than its column");
      near([name[1] - name[0]], [line], 1);
      assert.ok(name[0] >= row[0] && name[1] <= row[1], JSON.stringify({ name, row }));
    });
  });

  test("by agent have a name and what it does", () =>
    look({ language: "ko", chosen: { group: "agent" } }, async (page) => {
      assert.deepEqual(
        (await heads(page)).map(([name]) => name),
        ["Claude Code", "Codex", "Cursor"],
      );
      assert.equal((await heads(page))[0][1], "답 대기");
    }));

  test("by file have a name and the lines that changed, and open the step with its file", () =>
    look({ chosen: { group: "file" } }, async (page) => {
      const all = await heads(page);
      assert.ok(all.some(([name]) => name === "csv.mjs"));
      for (const [, lines] of all) assert.match(lines, /^(?:\+\d+)?(?: ?−\d+)?$/);
      await page.locator("[data-clip]").first().click();
      const { file, step } = await chosen(page, "file", "step");
      assert.match(file, /\.m?js|\.md/);
      assert.notEqual(step, null);
    }));

  test("scroll when they do not fit, and the wheel is theirs then", () =>
    look({ chosen: { group: "file" }, size: { width: 1440, height: 560 } }, async (page) => {
      const rows = page.locator(".tl-rows");
      assert.match(await rows.getAttribute("class"), /tl-rows-scroll/);
      const [x, y, width, height] = (await boxes(page, ".tl-rows"))[0];
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.wheel(0, 60);
      await page.waitForTimeout(100);
      assert.ok((await rows.evaluate((one) => one.scrollTop)) > 0);
      assert.equal((await chosen(page, "from")).from, null);
    }));
});
