// How far a layout is from the draft it stands for. `draft.json` holds what the draft shows.
import type { Plan } from "../../../shared/plan.ts";
import type { Layout, Point } from "../../../ui/lite/map/shape.ts";

type Pair = [number, number];
export interface DraftPlaces {
  /** Name, look, filled part, then x, y, width and height. */
  blocks: [string, string, number | null, number, number, number, number][];
  goal: [string, number, number, number, number] | null;
  headings: [string, number, number][];
  reasons: [string, number, number][];
  lines: [boolean, ...Pair[]][];
}

/** What is not within `near` pixels, in words; empty when both show the same. */
export function differences(
  layout: Layout,
  names: ReadonlyMap<string, string>,
  draft: DraftPlaces,
  near = 6,
): string[] {
  const wrong: string[] = [];
  const close = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((n, i) => Math.abs(n - b[i]!) <= near);
  const place = (list: readonly number[]): string => list.join(" ");

  // Two steps of the sample have the same name: they are told apart by their place, so every block
  // of the draft takes the one that stands there.
  const blocks = [...layout.blocks];
  for (const [name, look, share, ...box] of draft.blocks) {
    const same = blocks.filter((b) => (names.get(b.id) ?? b.id) === name);
    const at = same.find((b) => close([b.x, b.y, b.width, b.height], box));
    if (!at) {
      const stand = same.map((b) => place([b.x, b.y, b.width, b.height]));
      wrong.push(name + ": " + (stand.join(" or ") || "missing") + " instead of " + place(box));
      continue;
    }
    blocks.splice(blocks.indexOf(at), 1);
    const is = at.look + (at.later ? " later" : "");
    if (is !== look) wrong.push(name + ": looks " + is + " instead of " + look);
    if (share !== null && Math.abs(at.share - share) > 0.001)
      wrong.push(name + ": filled " + at.share + " instead of " + share);
  }
  for (const block of blocks) wrong.push(block.id + ": not in the draft");

  const { goal } = layout;
  if (!goal !== !draft.goal) wrong.push("goal: only in one of the two");
  if (goal && draft.goal) {
    const [look, ...box] = draft.goal;
    if (!close([goal.x, goal.y, goal.width, goal.height], box))
      wrong.push("goal: " + place([goal.x, goal.y]) + " instead of " + place(box));
    if (goal.done !== (look === "done")) wrong.push("goal: done is " + goal.done);
  }

  const texts = (kind: string, mine: Point[], theirs: [string, number, number][]): void => {
    for (const [name, ...at] of theirs)
      if (!mine.some((p) => close([p.x, p.y], at)))
        wrong.push(kind + " " + name + ": nothing at " + place(at));
    if (mine.length !== theirs.length) wrong.push(kind + ": " + mine.length);
  };
  texts("heading", [...layout.headings], draft.headings);
  texts("reason", [...layout.reasons], draft.reasons);

  const lines = [...layout.lines];
  for (const [gone, ...points] of draft.lines) {
    const flat = points.flat();
    const same = (l: Layout["lines"][number]): boolean =>
      l.gone === gone &&
      close(
        l.points.flatMap((p) => [p.x, p.y]),
        flat,
      );
    const at = lines.findIndex(same);
    if (at < 0) wrong.push("line " + (gone ? "gone " : "ahead ") + place(flat) + ": missing");
    else lines.splice(at, 1);
  }
  for (const { from, to, gone, points } of lines)
    wrong.push(
      `line ${from} > ${to} ${gone ? "gone" : "ahead"} ` +
        points.map((p) => p.x + " " + p.y).join(" ") +
        ": not in the draft",
    );
  return wrong;
}

export const stepNames = (plan: Plan): Map<string, string> =>
  new Map([...plan.steps, ...plan.features].map((item) => [item.id, item.name]));
