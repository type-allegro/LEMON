// Which lines of a change are shown (`LM.repo.hunk` of the reference): the changed ones with a few
// around them, and a gap where lines are left out between them.
import type { CodeLine } from "../common/code/lines.ts";

/** `null`: lines are left out here. */
export type Shown = CodeLine | null;

/** `context`: how many unchanged lines stand above and below a change. */
export function around(lines: readonly Shown[], context: number): Shown[] {
  const keep = new Set<number>();
  lines.forEach((line, i) => {
    if (line && line.sign !== " ")
      for (let at = i - context; at <= i + context; at += 1) keep.add(at);
  });
  const shown: Shown[] = [];
  let left = false;
  lines.forEach((line, i) => {
    if (!keep.has(i)) {
      left = true;
      return;
    }
    if (left && shown.length > 0) shown.push(null);
    left = false;
    shown.push(line);
  });
  return shown;
}
