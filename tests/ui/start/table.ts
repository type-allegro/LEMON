// The lines of this part for `tests/ui/table.ts`.
import type { View } from "../harness.ts";
import { dayOf } from "../pro/day.ts";
import type { Shot } from "../table.ts";

const CSV = { run: "run-csv", path: "src/io/csv.mjs" };
/** The track of the work that was started in the app. */
export const listTask = () =>
  dayOf("w-expense-cli", "en", "work").find(({ run }) => run === "run-list")!.track;

const find = async (view: View) => {
  await view.pro("setFinding", true);
  await view.page.getByRole("combobox").fill("store");
  await view.page.locator(".start-find mark").first().waitFor();
};
const task = (view: View) => view.pro("openDialog", { kind: "task" });
const compare = async (view: View) => {
  await view.pro("openCompare", CSV);
  await view.page.locator(".start-compare [role=row]").nth(3).waitFor();
};
const work = async (view: View) => {
  await view.pro("selectTask", listTask());
  await view.page.locator(".start-talk li").first().waitFor();
};
/** The least window. */
const SMALLEST = { width: 480, height: 640 };

export const SHOTS: Shot[] = [
  { name: "start-find", draft: "pro:find", piece: ".pal", of: ".start-find", before: find },
  { name: "start-task", draft: "pro:task", piece: ".dlg.task", of: ".start-task", before: task },
  { name: "start-nogit", draft: "pro:nogit", piece: ".dlg.task", of: ".start-task", before: task },
  {
    ...{ name: "start-two", draft: "pro:two", piece: ".pane.main, .work .pane:has(.cmp)" },
    ...{ of: ".pro-centre", before: compare },
  },
  { name: "start-two-bar", draft: "pro:two", piece: ".tools", of: ".ui-tools", before: compare },
  { name: "start-two-table", draft: "pro:two", piece: ".cmp", of: ".start-table", before: compare },
  {
    ...{ name: "start-work", draft: "pro:work", piece: ".insp .obj", of: ".ui-subject" },
    before: work,
  },
  { name: "start-talk", draft: "pro:work", piece: ".talk", of: ".start-talk", before: work },
  { name: "start-tell", draft: "pro:work", piece: ".tell", of: ".start-tell", before: work },
  {
    ...{ name: "start-find-480x640", draft: "pro:find", size: SMALLEST, piece: ".pal" },
    ...{ of: ".start-find", before: find },
  },
  {
    ...{ name: "start-task-480x640", draft: "pro:task", size: SMALLEST, piece: ".dlg.task" },
    ...{ of: ".start-task", before: task },
  },
];
