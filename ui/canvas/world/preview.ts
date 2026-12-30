// What a block shows of the work in it (docs/canvas-timeline.md section 12): the lines that were
// changed last, or the test that failed. The components ask the host for it (Reads.tsx).
import type { AppMethods, Call } from "../../../shared/app.ts";
import type { ChangeFileDetail, ChangeScope } from "../../../shared/changes.ts";
import type { Tool } from "../../../shared/journal.ts";
import { compareTexts } from "../../common/code/lines.ts";
import { around, type Shown } from "../../kit/around.ts";
import type { SceneStep } from "../../scene/types.ts";
import type { Last } from "./deeds.ts";

export interface Preview {
  kind: "lines" | "failed";
  lines: readonly { text: string; isGone: boolean }[];
}

/** So many lines at most: a block stays a block, and 200 % has the rest (SPEC.md 7.1, 7.4). */
const MOST = 3;

/** What to ask the host for. */
export interface Wanted {
  step: string;
  /** The file that was edited last. */
  path: string;
  /** Null for a step that is not being done: then only a test that failed is shown. */
  lines: {
    scope: ChangeScope;
    /** Whose version of the file it is, in a Run. */
    agent: Tool | null;
    /** The edit: the question goes out again after another one. */
    edit: number;
  } | null;
  /** The check that failed last, when none passed since. */
  failed: number | null;
}

export function wantedOf(
  { id, look, calls: owners }: SceneStep,
  last: Last | undefined,
  calls: readonly Call[],
): Wanted | null {
  const edit = last?.edit;
  const path = edit?.files.at(-1);
  if (!edit || path === undefined || look === "todo" || look === "dropped") return null;
  const failed = last?.check?.ok === false ? last.check.id : null;
  if (look !== "doing") return failed === null ? null : { step: id, path, lines: null, failed };
  const call = calls.find((one) => one.id === (edit.call ?? owners[0]));
  // Since the edit began, so that the two texts differ by what it did and nothing before it.
  const scope: ChangeScope = call?.run ? { run: call.run } : { task: `step:${id}`, since: edit.at };
  const agent = call?.run ? call.agent : null;
  return { step: id, path, lines: { scope, agent, edit: edit.id }, failed };
}

/** Lines without the space all of them begin with. */
function outdented(lines: Preview["lines"]): Preview["lines"] {
  const least = Math.min(...lines.map(({ text }) => text.length - text.trimStart().length));
  return lines.map(({ text, isGone }) => ({ text: text.slice(least).trimEnd(), isGone }));
}

/** The last lines of the last place that changed between two texts. */
export function linesChanged(before: string, after: string): Preview | null {
  const changed: Shown[] = around(compareTexts(before, after), 0);
  const place = changed.slice(changed.lastIndexOf(null) + 1);
  const lines = place
    .flatMap((line) => (line === null ? [] : [{ text: line.text, isGone: line.sign === "-" }]))
    .filter(({ text }) => text.trim() !== "")
    .slice(-MOST);
  return lines.length > 0 ? { kind: "lines", lines: outdented(lines) } : null;
}

export function linesOfFile(
  { baseText, headText, run }: ChangeFileDetail,
  agent: Tool | null,
): Preview | null {
  const part = agent && run?.parts.find(({ tool }) => tool === agent);
  return linesChanged(baseText ?? "", (part ? part.headText : headText) ?? "");
}

/** The first test that failed, with what its runner wrote about it. */
export function testFailed(found: AppMethods["check.failed"]["result"]): Preview | null {
  const test = found?.tests[0];
  if (!test) return null;
  const said = test.lines.filter((line) => line.trim() !== "" && line.trim() !== test.title);
  const lines = said.slice(0, MOST - 1).map((text) => ({ text, isGone: false }));
  const name = { text: test.title ?? test.path, isGone: false };
  return { kind: "failed", lines: [name, ...(lines.length > 0 ? outdented(lines) : [])] };
}
