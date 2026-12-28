// What the agents of a Run changed, each in its copy of the project (docs/desktop.md section 12.10), as
// a draft lists files.
import type { Tool } from "../../../shared/journal.ts";
import { drafts, type DraftFile } from "../drafts.ts";

export interface MadeCopy {
  /** The letter of the agent in its Run. */
  letter: string;
  tool: Tool;
  files: readonly DraftFile[];
}

/** The other result of the two the drafts compare: the same function, the month first. */
function monthFirst(file: DraftFile): DraftFile {
  const other = drafts.SIDES[1]!;
  const body = other.code.split("\n").map((text) => `+  ${text}`);
  return { ...file, why: other.says, d: [...file.d.slice(0, 2), ...body, file.d.at(-1)!] };
}

/** The change of the work that was started in the app (section 14.7). */
export const BY_MONTH: DraftFile = {
  p: "src/commands/list.mjs",
  why: ["Each month gets a heading with its sum.", "달마다 합계가 있는 제목 줄을 넣습니다."],
  from: 4,
  d: [
    " export async function list({ month, json }) {",
    "   const entries = await readMonth(month);",
    "-  console.log(json ? JSON.stringify(entries, null, 2) : table(entries));",
    "-}",
    "+  if (json) return console.log(JSON.stringify(entries, null, 2));",
    "+  for (const [name, rows] of byMonth(entries)) {",
    "+    const sum = rows.reduce((all, row) => all + row.cents, 0);",
    "+    console.log(`${name}  ${money(sum)}`);",
    "+    console.log(table(rows));",
    "+  }",
    "+}",
    "+",
    "+const byMonth = (entries) => Map.groupBy(entries, ({ date }) => date.slice(0, 7));",
  ],
};

export function copiesIn(run: string): MadeCopy[] {
  if (run === "run-list") return [{ letter: "a", tool: "claude-code", files: [BY_MONTH] }];
  if (run !== "run-csv") return [];
  const files = drafts.CHANGES.csv?.files ?? [];
  return [
    { letter: "a", tool: "codex", files },
    { letter: "b", tool: "claude-code", files: files.slice(0, 1).map(monthFirst) },
  ];
}
