// Draws what the calculations answer beside the approved screens (docs/design/app) at the same size
// and writes the pictures to out/codemap/. It looks at the drawn page too: a name that is wider than
// the room it was given would run over its neighbour, and only a browser knows the real widths.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { layoutCode } from "../../../ui/pro/map/calc/code.ts";
import { callLines } from "../../../ui/pro/map/calc/calls.ts";
import { layout } from "../../../ui/pro/map/calc/files.ts";
import { marksOf } from "../../../ui/pro/map/calc/marks.ts";
import { layoutNames } from "../../../ui/pro/map/calc/names.ts";
import { reachOf, reachUses } from "../../../ui/pro/map/calc/reach.ts";
import { fit, scaleOf } from "../../../ui/pro/map/calc/view.ts";
import * as S from "./sample.mjs";
import { code, files, names, page } from "./page.mjs";

const root = new URL("../../../", import.meta.url);
const out = new URL("out/codemap/", root);
const base = new URL("docs/design/app", root).href;
const WIDE = { w: 1800, h: 1100 };
const live = { base, now: S.at("14:31") };
const seen = (layers, more) => marksOf({ layers: new Set(layers), ...more });

const filesOf = (input, uses, options) => {
  const drawn = layout(input);
  return files(drawn, callLines(drawn, uses), options);
};
const expense = (marks, more = {}) => ({
  ...S.EXPENSE,
  graph: S.expense(),
  marks,
  run: S.RUN,
  ...more,
});

/** Each picture: the screen it stands beside, its size and what is drawn. */
const PICTURES = {
  ask: () => {
    const marks = seen(["activity", "changes"], {
      activity: S.NOW,
      next: S.NEXT,
      changes: S.CHANGED,
    });
    return filesOf(expense(marks), S.CALLS, live);
  },
  calm: () => {
    const marks = seen(["activity", "changes"], { activity: S.CALM, changes: S.CHANGED_LATER });
    // No request is open and the screen shows no white lines.
    return filesOf(expense(marks), [], { base, now: S.at("14:35") });
  },
  reach: () => {
    const reach = reachOf(S.IMPACT, S.USED);
    const marks = seen(["reach"], { reach });
    return filesOf(expense(marks, { selected: reach.start }), reachUses(reach), live);
  },
  rewind: () => {
    const marks = seen(["activity", "changes"], {
      activity: S.AGO,
      later: new Map([["src/budget.mjs", S.at("14:24")]]),
    });
    const run = { ...S.RUN, at: S.at("10:30") };
    return filesOf(expense(marks, { run }), [], { base, now: S.at("14:10") });
  },
  code: () => code(layoutCode({ files: S.SHEETS, uses: S.CALLS, room: S.ROOM }), live),
  far: () => {
    const marks = seen(["activity"], { activity: S.SHOP_WORK });
    return names(layoutNames({ ...S.SHOP_INPUT, marks }), live);
  },
};
/** Without a screen of its own: this repository, the names of the small project, many changes. */
const MORE = {
  "repository-files": () => ({
    room: WIDE,
    level: "files",
    drawing: files(layout(S.REPOSITORY), [], live),
  }),
  "repository-names": () => ({
    room: S.ROOM,
    level: "names",
    drawing: names(layoutNames(S.REPOSITORY), live),
  }),
  "expense-names": () => {
    const marks = seen(["activity"], { activity: S.NOW });
    return { room: S.ROOM, level: "names", drawing: names(layoutNames(expense(marks)), live) };
  },
  "many-changes": () => ({
    room: WIDE,
    level: "code",
    drawing: code(
      layoutCode({ files: S.MANY_SHEETS, uses: S.MANY_CALLS, room: { w: 1300, h: 800 } }),
      live,
    ),
  }),
};

let browser;
before(async () => {
  mkdirSync(out, { recursive: true });
  browser = await chromium.launch();
});
after(() => browser?.close());

const file = (name) => fileURLToPath(new URL(name, out));

async function shoot(name, room, content, width = room.w) {
  writeFileSync(file(`${name}.html`), content);
  const tab = await browser.newPage({ viewport: { width, height: room.h } });
  await tab.goto(pathToFileURL(file(`${name}.html`)).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.screenshot({ path: file(`${name}.png`) });
  /** What is wider than its room or runs over what stands beside it, in the page as it is drawn. */
  const wrong = await tab.evaluate(() => {
    const wide = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return (
        range.getBoundingClientRect().width / (el.getBoundingClientRect().width / el.offsetWidth)
      );
    };
    const out = [];
    for (const row of document.querySelectorAll(".node .r")) {
      const [text, aside] = [row.querySelector(".name"), row.querySelector(":scope > span")];
      if (!text) continue;
      if (text.scrollWidth > text.clientWidth + 1) out.push(`cut: ${text.textContent}`);
      if (aside && aside.getBoundingClientRect().right > row.getBoundingClientRect().right)
        out.push(`beside: ${text.textContent}`);
    }
    for (const el of document.querySelectorAll(
      ".fn, .node header code, .card .line, .frame > code",
    )) {
      const host = el.matches(".fn") ? el : el.parentElement;
      const room = host.offsetWidth - (el.matches(".fn") ? 0 : 7);
      if (wide(el) > room) out.push(`wide: ${el.textContent}`);
    }
    return out;
  });
  await tab.close();
  return wrong;
}

for (const [view, draw] of Object.entries(PICTURES))
  test(`${view} stands beside its approved screen`, async () => {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await tab.goto(`${base}/screens/index.html?mode=pro&view=${view}&lang=en`);
    await tab.evaluate(() => document.fonts.ready);
    const map = await tab.locator(".map").boundingBox();
    assert.deepEqual([map.width, map.height], [S.ROOM.w, S.ROOM.h]);
    const draft = await tab.screenshot({ clip: map });
    await tab.close();
    const drawing = draw();
    // The large draft is of the same width, and shows the first two rows of its frames.
    const content = page({
      base,
      room: S.ROOM,
      theme: "light",
      drawing,
      view: { x: 0, y: 0, scale: 1 },
      draft: `data:image/png;base64,${draft.toString("base64")}`,
    });
    assert.deepEqual(await shoot(view, S.ROOM, content, 2 * S.ROOM.w + 16), []);
  });

for (const [name, make] of Object.entries(MORE))
  test(`${name} is drawn whole`, async () => {
    const { room, level, drawing } = make();
    const whole = fit(level, { x: 0, y: 0, ...drawing.size }, room);
    const view = { x: whole.x, y: whole.y, scale: scaleOf(whole) };
    const content = page({ base, room, theme: "light", drawing, view });
    assert.deepEqual(await shoot(name, room, content), []);
  });
