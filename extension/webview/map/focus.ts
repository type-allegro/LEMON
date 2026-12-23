// Where the keyboard focus goes when the box that has it leaves the map (docs/extension.md section
// 12.8): `→` opened it, `←` closed the one around it, or the index was read again.
import type { FlowNode } from "../../src/shared/flow";

/** The boxes the map draws now: `order` is the order of Tab, `nodes` every node of the graph. */
export interface DrawnBoxes {
  nodes: ReadonlyMap<string, FlowNode>;
  order: readonly string[];
}

const trim = (path: string) => path.replace(/\/+$/, "");
const within = (path: string, folder: string) => folder !== "" && path.startsWith(`${folder}/`);

/**
 * The box that holds now what the box `id` held, or null when the map draws none. `was` are the
 * nodes of the map that still drew it. In this order: the box itself (a closed group), the first box
 * in what it opened into, the box around it that closed, the box whose folder it is in, the first
 * box in its folder, and the first box beside it in what is still open.
 */
export function heirOf(
  id: string,
  was: ReadonlyMap<string, FlowNode>,
  { nodes, order }: DrawnBoxes,
): string | null {
  const drawn = new Set(order);
  if (drawn.has(id)) return id;
  const inside = (box: string, around: string) => {
    const seen = new Set<string>();
    for (let at = nodes.get(box)?.parent ?? null; at && !seen.has(at);) {
      if (at === around) return true;
      seen.add(at);
      at = nodes.get(at)?.parent ?? null;
    }
    return false;
  };
  const firstIn = (around: string) => order.find((box) => inside(box, around));

  const opened = firstIn(id);
  if (opened) return opened;

  const around: string[] = [];
  for (let at = was.get(id)?.parent ?? null; at && !around.includes(at);) {
    around.push(at);
    at = was.get(at)?.parent ?? null;
  }
  const closed = around.find((box) => drawn.has(box));
  if (closed) return closed;

  const path = trim(was.get(id)?.path ?? "");
  const places = order
    .map((box) => nodes.get(box)!)
    .filter((n) => n.level !== "external")
    .map((n) => ({ id: n.id, path: trim(n.path) }));
  const holder = places
    .filter((p) => path !== "" && (p.path === path || within(path, p.path)))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (holder) return holder.id;
  const part = places.find((p) => within(p.path, path));
  if (part) return part.id;

  for (const box of around) {
    const beside = firstIn(box);
    if (beside) return beside;
  }
  return null;
}
