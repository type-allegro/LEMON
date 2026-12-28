// The lines of a change as the drafts show them, and the whole text of the file around them: the window
// asks the host for both texts of a file and works the lines out by itself.
import type { ChangedPath } from "../../../shared/app.ts";
import type { DraftFile } from "../drafts.ts";

/** What stands above and below the lines a draft shows of a file. Farther away it has empty lines. */
const AROUND: Record<string, [before: string[], after: string[]]> = {
  "README.md": [
    ["# expense-cli", "", "Keeps your expenses in one file for each month.", ""],
    ["", "## Import"],
  ],
  "src/io/store.mjs": [
    [
      'import { readFile, writeFile } from "node:fs/promises";',
      "",
      "const fileOf = (key) => `data/${key}.json`;",
      "",
    ],
    [
      "  const list = await readMonth(key);",
      "  await writeFile(fileOf(key), JSON.stringify([...list, entry]));",
      "}",
    ],
  ],
  "src/commands/list.mjs": [
    [
      'import { readMonth } from "../io/store.mjs";',
      'import { table } from "../report/table.mjs";',
      "",
    ],
    [],
  ],
  "src/io/csv.mjs": [['const parts = (text) => text.split("/").map(Number);', ""], []],
  "src/core/dates.mjs": [
    ["export function monthKey(date) {", "  return date.slice(0, 7);", "}"],
    [],
  ],
  "src/core/money.mjs": [["// Amounts are whole cents.", ""], []],
  "src/report/totals.mjs": [
    ["  const total = rows.reduce((sum, row) => sum + row.cents, 0);"],
    ["}"],
  ],
  "test/list.test.mjs": [["});"], []],
  "test/csv.test.mjs": [["});"], []],
  "package.json": [
    ["{", '  "name": "expense-cli",', '  "version": "0.3.2",', '  "type": "module",'],
    ['   "bin": { "expense": "bin/cli.mjs" }', "}"],
  ],
};

/** The text of a file before and after the change a draft shows. */
export function textsOf({ p, from, isNew, d }: DraftFile): [base: string | null, head: string] {
  const [above, below] = AROUND[p] ?? [[], []];
  const base = [...Array<string>(Math.max(0, from - 1 - above.length)).fill(""), ...above];
  const head = [...base];
  for (const line of d) {
    const jump = line.startsWith("@") ? Number(line.slice(1)) : 0;
    if (jump) {
      const gap = Array<string>(jump - 1 - head.length).fill("");
      base.push(...gap);
      head.push(...gap);
    } else {
      if (!line.startsWith("+")) base.push(line.slice(1));
      if (!line.startsWith("-")) head.push(line.slice(1));
    }
  }
  const whole = (lines: string[]) => [...lines, ...below, ""].join("\n");
  return [isNew ? null : whole(base), whole(head)];
}

/** How the host sums a change up. */
export const countsOf = ({ p, d, isNew }: DraftFile): ChangedPath => ({
  path: p,
  status: isNew ? "added" : "modified",
  added: d.filter((text) => text.startsWith("+")).length,
  removed: d.filter((text) => text.startsWith("-")).length,
});
