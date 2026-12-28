// Opens every whole window of tests/ui/table.ts once in each language and gives its tree, for the
// tests of what a screen reader is given (docs/desktop.md sections 11.2 and 15.4).
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "../build.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import type { Language } from "../sample.ts";
import { TABLE, wholeNames, type Shot } from "../table.ts";
import { readTree, written, type Top } from "./tree.ts";

export const OUT = join(ROOT, "out", "access");

/** Every whole window, each once. */
export const WINDOWS: readonly Shot[] = wholeNames.map((name) =>
  TABLE.find((shot) => shot.name === name)!,
);

export async function openShot(
  harness: Harness,
  shot: Shot,
  more: OpenOptions = {},
): Promise<View> {
  const view = await harness.open({
    ...shot.open,
    ...{ address: shot.address ?? shot.draft, ...(shot.size && { size: shot.size }) },
    ...more,
  });
  await shot.before?.(view);
  return view;
}

/** Until two trees say the same: a part of the window may come a moment later. */
export async function settledTree(view: View): Promise<Top> {
  let last = "";
  for (let i = 0; ; i += 1) {
    const top = await readTree(view.page);
    const now = written(top);
    if (now === last || i === 8) return top;
    last = now;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** The tree of a window, also written below `out/access/` for a person to read. */
export async function treeOf(
  harness: Harness,
  shot: Shot,
  language: Language,
): Promise<{ top: Top; view: View }> {
  const view = await openShot(harness, shot, { language });
  const top = await settledTree(view);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, `${shot.name}-${language}.txt`), written(top));
  return { top, view };
}
