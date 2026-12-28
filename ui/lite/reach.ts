// From block to block with the keyboard (docs/desktop.md 15.4): to the right and to the left along the
// lines, up and down to what stands there.
import type { Block, Layout } from "./map/shape.ts";

const middle = (block: Block): number => block.y + block.height / 2;

/** The block an arrow key goes to from another one; null when there is none that way. */
export function reach(map: Layout, from: string, key: string): string | null {
  const { blocks, lines } = map;
  if (key === "Home") return blocks[0]?.id ?? null;
  if (key === "End") return blocks.at(-1)?.id ?? null;
  const here = blocks.find((block) => block.id === from);
  if (!here) return null;
  const nearest = (list: readonly Block[], far: (block: Block) => number): string | null =>
    list.reduce<Block | null>((best, one) => (best && far(best) <= far(one) ? best : one), null)
      ?.id ?? null;

  if (key === "ArrowRight" || key === "ArrowLeft") {
    const ends = lines.flatMap((line) =>
      key === "ArrowRight"
        ? line.from === from
          ? [line.to]
          : []
        : line.to === from
          ? [line.from]
          : [],
    );
    return nearest(
      blocks.filter((block) => ends.includes(block.id)),
      (block) => Math.abs(middle(block) - middle(here)),
    );
  }
  if (key !== "ArrowDown" && key !== "ArrowUp") return null;
  const way = key === "ArrowDown" ? 1 : -1;
  const there = blocks.filter((block) => (middle(block) - middle(here)) * way > 0);
  const same = there.filter((block) => block.x === here.x);
  // In its own column first. Elsewhere the row counts more than the column.
  return nearest(
    same.length > 0 ? same : there,
    (block) => Math.abs(middle(block) - middle(here)) * 4 + Math.abs(block.x - here.x),
  );
}
