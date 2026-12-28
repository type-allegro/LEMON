// The Lite map as pictures: what the rules give, drawn with plain boxes, beside the approved drafts
// (docs/desktop.md 11 and 20.3). They are written to out/map/ to be looked at.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test, { after, before } from "node:test";
import { chromium } from "playwright";
import { depth, far } from "../../../ui/lite/map/far.ts";
import { free } from "../../../ui/lite/map/free.ts";
import { layout } from "../../../ui/lite/map/layout.ts";
import { move } from "../../../ui/lite/map/move.ts";
import { FILE, readAll } from "./draft.mjs";
import { FOLDER, pictures } from "./pictures.mjs";
import { DRAFT_SIZE, SCREENS, TURNS, dice, invented, shop, view } from "./plans.ts";

let browser;
before(async () => void (browser = await chromium.launch()));
after(() => browser.close());

const names = (plan) =>
  Object.fromEntries([...plan.steps, ...plan.features].map((item) => [item.id, item.name]));

async function draw(list) {
  assert.deepEqual(await pictures(browser, list), []);
  for (const { name } of list) assert.ok(existsSync(new URL(name + ".png", FOLDER)), name);
}

test("the numbers the unit tests compare with are those the drafts show", async () => {
  const held = JSON.parse(readFileSync(FILE, "utf8"));
  const [english, korean] = await Promise.all(["en", "ko"].map((lang) => readAll(browser, lang)));
  assert.deepEqual(english, held);
  // The places do not depend on the language.
  const places = ({ blocks, goal, headings, reasons, lines }) => ({
    ...{ blocks: blocks.map((block) => block.slice(1)), goal, lines },
    ...{ headings: headings.map((h) => h.slice(1)), reasons: reasons.map((r) => r.slice(1)) },
  });
  for (const name of Object.keys(held))
    assert.deepEqual(places(korean[name]), places(english[name]), name);
});

test("the sample beside the drafts", async () => {
  const screens = Object.entries(SCREENS).map(([name, { address, plan, view: seen }]) => ({
    ...{ name, address, map: layout(plan, seen), names: names(plan) },
    ...DRAFT_SIZE,
  }));
  const large = {
    name: "far",
    address: "view=far",
    map: far(shop(), view()),
    names: names(shop()),
  };
  const way = { name: "free", address: "view=free", map: free(TURNS, view()), names: {} };
  await draw([...screens, { ...large, ...DRAFT_SIZE }, { ...way, ...DRAFT_SIZE }]);
});

test("a change on its way, and plans the drafts do not have", async () => {
  const moment = (name) => layout(SCREENS[name].plan, SCREENS[name].view);
  const steps = [0.1, 0.3, 0.6].map((t) => ({
    ...{ name: "move-" + t, map: move(moment("at871"), moment("ask"), t) },
    ...{ names: names(SCREENS.ask.plan), ...DRAFT_SIZE },
  }));
  const size = { width: 1920, height: 1040 };
  const made = [11, 106, 195, 251].map((seed) => {
    const plan = invented(dice(seed), 40);
    const near = layout(plan, view(size));
    const map = depth(near.fit, null) === "far" ? far(plan, view(size)) : near;
    return { name: `plan-${seed}-${map.kind}`, map, names: names(plan), ...size };
  });
  await draw([...steps, ...made]);
});
