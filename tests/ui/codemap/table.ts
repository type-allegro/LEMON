// The map of Pro beside its drafts (tests/ui/shots.mjs): the row of tools and what is under it, at
// each moment that has a draft.
import { at } from "../drafts.ts";
import type { View } from "../harness.ts";
import { onMap } from "../pro/table.ts";
import type { Shot } from "../table.ts";

type Before = NonNullable<Shot["before"]>;

const only = async (view: View, ...on: string[]) => {
  for (const layer of ["activity", "changes", "reach", "checks"] as const)
    await view.pro("setLayer", layer, on.includes(layer));
};
const level = ({ page }: View, name: "names" | "code") =>
  page
    .locator(".pro-centre")
    .getByRole("radio")
    .nth(name === "names" ? 0 : 2)
    .click();

/** The host is away: the notice of the window comes, and what was there stays without colour. */
const away = (view: View) => view.send({ type: "host", host: { state: "away" } });

/** What the person did to get there from the sample as it opens. */
const toCode = async (view: View) => {
  await level(view, "code");
  await view.page.locator(".map-line mark").first().waitFor();
};
const toNames = (view: View) => level(view, "names");
const toChecks = async (view: View) => {
  await view.pro("selectFile", "src/report/totals.mjs");
  await only(view, "checks");
};

/** `.tools` and `.map` of a draft stand in one box, and so do they here. */
const canvas = (name: string, view: string, before?: Before): Shot => ({
  ...{ name: `codemap-${name}`, draft: `pro:${view}`, piece: ".map", of: ".map-canvas" },
  ...(before && { before }),
});

export const SHOTS: Shot[] = [
  { name: "codemap-tools", draft: "pro:ask", piece: ".tools", of: ".pro-centre .ui-tools" },
  canvas("ask", "ask"),
  canvas("calm", "calm"),
  canvas("far", "far"),
  canvas("code", "code", toCode),
  { name: "pro-code", draft: "pro:code", before: toCode },
  canvas("reach", "reach", async (view) => {
    await view.pro("showReach", "src/io/store.mjs");
    await only(view, "reach");
  }),
  canvas("menu", "menu", async (view) => {
    await onMap(view, "src/commands/list.mjs").click({ button: "right" });
    await view.page.getByRole("menuitem").first().press("ArrowRight");
  }),
  canvas("rewind", "rewind", (view) => view.pro("showAt", at(850))),
  canvas("names", "names", toNames),
  { name: "pro-names", draft: "pro:names", before: toNames },
  canvas("checks", "checks", toChecks),
  canvas("ended", "ended"),
  canvas("lost", "lost", away),
  canvas("work", "work"),
  { ...canvas("first", "first"), of: ".map-still" },
  { ...canvas("empty", "empty"), of: ".map-still" },
  { ...canvas("reading", "reading"), of: ".map-stage" },
];
