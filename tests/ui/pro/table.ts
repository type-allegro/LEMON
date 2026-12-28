// The whole windows of the workbench for `tests/ui/table.ts`: what a person does until the window
// looks as in the draft of its moment. The parts of the workbench have the lines for their pieces and
// their states in tables of their own.
import { apply, budget, undo } from "../changes/table.ts";
import { at } from "../drafts.ts";
import type { View } from "../harness.ts";
import type { Shot } from "../table.ts";
import { dayOf } from "./day.ts";

const CSV = { run: "run-csv", path: "src/io/csv.mjs" };

const shot = (view: string, before: (view: View) => Promise<unknown>): Shot => ({
  name: `pro-${view}`,
  draft: `pro:${view}`,
  before,
});

const LAYERS = ["activity", "changes", "reach", "checks"] as const;
/** The map with these layers and no other. */
const only = async (view: View, ...on: (typeof LAYERS)[number][]) => {
  for (const layer of LAYERS) await view.pro("setLayer", layer, on.includes(layer));
};
/** What a file on the map answers to: `data-path`. */
export const onMap = ({ page }: View, path: string) =>
  page.locator(`.pro-centre [data-path="${path}"]`).first();

/** The track of the work that was started in the app. */
const listTask = () =>
  dayOf("w-expense-cli", "en", "work").find(({ run }) => run === "run-list")!.track;

type Before = (view: View) => Promise<unknown>;

const rewound: Before = (view) => view.pro("showAt", at(850));
const reached: Before = async (view) => {
  await view.pro("showReach", "src/io/store.mjs");
  await only(view, "reach");
};
const checked: Before = async (view) => {
  await view.pro("selectFile", "src/report/totals.mjs");
  await only(view, "checks");
};
const listed: Before = (view) => view.pro("selectTask", listTask());
const lost: Before = (view) => view.send({ type: "host", host: { state: "away" } });

/** The parts of the frame by themselves: their place in the draft and in the app. */
const PARTS = {
  tree: [".tree", ".pro-panel-files > .ui-region"],
  side: [".insp", ".pro-panel-side > .ui-region"],
  /** In a narrow window the tabs of the centre stand above it. */
  front: [".insp", ".pro-work > .ui-tab-panel"],
  status: [".status", ".status"],
} as const;
const piece = (part: keyof typeof PARTS, view: string, before?: Before): Shot => ({
  name: `pro-${part}-${view.replaceAll(":", "-")}`,
  draft: `pro:${view}`,
  piece: PARTS[part][0],
  of: PARTS[part][1],
  before,
});

const PIECES: Shot[] = [
  piece("tree", "ask"),
  piece("tree", "calm"),
  piece("tree", "first"),
  piece("tree", "far"),
  piece("tree", "work", listed),
  piece("tree", "reach", reached),
  piece("tree", "rewind", rewound),
  piece("tree", "checks", checked),
  piece("tree", "ended"),
  piece("tree", "long"),
  piece("tree", "lost", lost),
  piece("side", "ask"),
  piece("side", "calm"),
  piece("side", "reach", reached),
  piece("side", "checks", checked),
  piece("side", "first"),
  piece("side", "far"),
  piece("side", "ended"),
  piece("side", "long"),
  piece("side", "lost", lost),
  piece("front", "small"),
  piece("front", "ended:narrow"),
  piece("status", "ask"),
  piece("status", "calm"),
  piece("status", "first"),
  piece("status", "far"),
  piece("status", "small"),
  piece("status", "work"),
  piece("status", "rewind", rewound),
  piece("status", "checks", checked),
  piece("status", "lost", lost),
  piece("status", "ended"),
  piece("status", "ended:narrow"),
];

export const SHOTS: Shot[] = [
  shot("two", async (view) => {
    await view.openRequest(`${CSV.run}:${CSV.path}`);
    await view.pro("openCompare", CSV);
  }),
  shot("reach", reached),
  shot("menu", async (view) => {
    await onMap(view, "src/commands/list.mjs").click({ button: "right" });
    await view.page.getByRole("menuitem").first().press("ArrowRight");
  }),
  shot("pmenu", async ({ page }) => {
    await page.locator(".ui-title [aria-haspopup=menu]").first().click();
    await page.getByRole("menu").waitFor();
  }),
  shot("branch", async ({ page }) => {
    await page.locator(".ui-title [aria-haspopup=menu]").nth(1).click();
    await page.getByRole("menu").waitFor();
  }),
  shot("task", (view) => view.pro("openDialog", { kind: "task" })),
  shot("nogit", (view) => view.pro("openDialog", { kind: "task" })),
  shot("rewind", rewound),
  shot("changes", budget),
  shot("decisions", (view) => view.pro("openDecisions", 4)),
  shot("find", async (view) => {
    await view.pro("setFinding", true);
    await view.page.getByRole("combobox").fill("store");
    // The host is asked for the functions of the file, and they come after the rest.
    await view.page.locator(".start-find").getByText("readMonth").waitFor();
  }),
  shot("apply", apply),
  shot("undo", undo),
  shot("events", (view) => view.pro("chooseBottom", "events")),
  shot("work", listed),
  // States of chapter 14 without a draft of their own, beside the nearest one.
  { ...shot("talk", listed), draft: "pro:work", address: "pro:talk" },
  { ...shot("failed", listed), draft: "pro:work", address: "pro:failed" },
  { name: "pro-large", draft: "pro:reading", address: "pro:large" },
  shot("checks", checked),
  ...PIECES,
];
