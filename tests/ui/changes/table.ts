// The changes of a day beside the drafts `changes`, `undo` and `apply` (tests/ui/shots.mjs), piece by
// piece: other parts of the window are drawn by others.
import type { RevertTarget } from "../../../shared/changes.ts";
import { at } from "../drafts.ts";
import type { View } from "../harness.ts";
import type { Shot } from "../table.ts";

export const budget = (view: View) =>
  view.pro("openChanges", "step:budget", "src/commands/add.mjs").then(() => settled(view));
/** Every text on screen is there. */
export const settled = ({ page }: View) =>
  page.waitForFunction(() => document.querySelectorAll(".code-view .ui-diff-line").length > 0);

export const apply = async (view: View) => {
  await view.pro("openDialog", { kind: "apply", run: "run-csv" });
  await view.page.locator(".ui-dialog .ui-button-answer:enabled").waitFor();
};
/** The two files of the task that lists as JSON. */
export const LISTED: RevertTarget = {
  kind: "files",
  scope: { task: "step:json", since: at(0) },
  paths: ["src/commands/list.mjs", "test/list.test.mjs"],
  tree: "",
};
export const undo = async (view: View) => {
  await view.pro("openDialog", { kind: "undo", target: LISTED });
  await view.page.locator(".ui-dialog .ui-button-main:enabled").waitFor();
};

export const SHOTS: Shot[] = [
  {
    name: "changes-sets",
    draft: "pro:changes",
    piece: ".sets",
    of: ".pro-panel-files",
    before: budget,
  },
  {
    name: "changes-tools",
    draft: "pro:changes",
    piece: ".tools",
    of: ".pro-centre .ui-tools",
    before: budget,
  },
  {
    name: "changes-lines",
    draft: "pro:changes",
    piece: ".diffs",
    of: ".code-view",
    before: budget,
  },
  {
    name: "changes-side",
    draft: "pro:changes",
    piece: ".insp",
    of: ".pro-panel-side",
    before: budget,
  },
  { name: "changes-apply", draft: "pro:apply", piece: ".dlg", of: ".ui-dialog", before: apply },
  { name: "changes-undo", draft: "pro:undo", piece: ".dlg", of: ".ui-dialog", before: undo },
];
