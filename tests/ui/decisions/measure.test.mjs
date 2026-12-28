// Every screen of this part can be read and used: contrast, size, nothing cut, covered or off the
// screen, a name and a visible focus for each control (docs/desktop.md sections 15.3 and 15.4).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { at } from "../drafts.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { MANY, told, withOlder } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SMALL = { width: 480, height: 640 };
const NONE = { ...told([]), "approval.rules": { result: { rules: [] } } };
const many = { answers: told(MANY) };
const SCREENS = {
  table: [".decisions", {}, (view) => view.pro("openDecisions", 4)],
  "long and replaced": [".decisions", many, (view) => view.pro("openDecisions", 2)],
  empty: [".decisions", { answers: NONE }, (view) => view.pro("openDecisions")],
  "table, narrow": [".decisions", { size: SMALL }, (view) => view.pro("openDecisions")],
  properties: [".decisions-properties", {}, (view) => view.pro("selectDecision", 4)],
  "properties, long": [".decisions-properties", many, (view) => view.pro("selectDecision", 1)],
  "properties, narrow": [
    ...[".decisions-properties", { size: SMALL }, (view) => view.pro("selectDecision", 4)],
  ],
  "own words": [
    ...[".decisions-properties", {}],
    async (view) => {
      await view.pro("selectDecision", 4);
      await view.page.getByRole("button", { name: /^(Change|바꾸기)…$/ }).click();
    },
  ],
  "changed after": [".pro-panel-side", {}, (view) => view.pro("showAt", at(850))],
  plans: [".ui-dialog", { change: withOlder }, (view) => view.pro("openDialog", { kind: "plans" })],
  "plans, narrow": [
    ...[".ui-dialog", { change: withOlder, size: SMALL }],
    (view) => view.pro("openDialog", { kind: "plans" }),
  ],
};

for (const [name, [within, options, before]] of Object.entries(SCREENS))
  for (const [language, theme] of [
    ["en", "dark"],
    ["ko", "light"],
    ["en", "light"],
    ["ko", "dark"],
  ])
    test(`${name}, ${language}, ${theme}`, { concurrency: 4 }, async () => {
      const view = await harness.open({ address: "pro:ask", language, theme, ...options });
      await before(view);
      await view.page.locator(within).waitFor();
      assert.deepEqual(await measure(view.page, { within }), []);
      assert.deepEqual(await measureControls(view.page, { within }), []);
      assert.deepEqual(view.problems, []);
      await view.close();
    });
