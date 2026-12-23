// How the session header's meta line gives way (section 6.4), and where the Stop menu opens.
//
// The meta line keeps one line by dropping whole parts, least important first, never by cutting
// every part to a few letters: how LEMON holds the session (`Driven by LEMON`), then the model,
// then the branch, then where it edits (`Direct in this folder`, `Isolated Run #n`), which is cut
// with `…` while it keeps at least `LEAST_EM`. In a line too narrow for the rest the tool goes,
// which the mark beside the title and the composer name too. The computer stays after it: of
// `~/code/expense-cli on desktop` the folder is cut with `…`, before the tool goes and again after
// it, then only `desktop` is left, and that goes last. The time always stays whole.
// A dropped part stays in the line's tooltip and for a screen reader (`.visually-hidden`'s way).

import { menuPlace } from "../approval/model";

/** The order in which the meta line's parts give way, first to go first; a part not named stays. */
export const META_RANK: Readonly<Record<string, number>> = {
  control: 1,
  model: 2,
  branch: 3,
  where: 4,
  tool: 5,
  // The computer: `Local`, or the folder on desktop with the name of the computer in it.
  host: 6,
  folder: 6,
};

/** The least a cut part keeps, in the line's em: fewer letters than this say nothing. */
export const LEAST_EM = 6;

export interface MetaPartSize {
  /** The whole width, the separator included. */
  width: number;
  /** Of META_RANK; null: the part stays. */
  rank: number | null;
  /** Of a folder on desktop: the width of what stays beside its folder, however short that is cut. */
  beside?: number;
  /** Of a folder on desktop: the width of the computer's name alone. */
  short?: number;
}

export interface MetaFit {
  /** The indexes of the parts that leave the line. */
  dropped: number[];
  /** The index of the one part cut with `…`, or null. */
  cut: number | null;
  /** The index of the folder on desktop of which only the computer's name is left, or null. */
  short: number | null;
}

/** How a line `room` pixels wide fits `parts`, given in its order; a cut part keeps `least`. */
export function fitMeta(parts: readonly MetaPartSize[], room: number, least: number): MetaFit {
  let total = parts.reduce((sum, part) => sum + part.width, 0);
  const fit: MetaFit = { dropped: [], cut: null, short: null };
  // Half a pixel of rounding is no overflow.
  const fits = (width: number) => width <= room + 0.5;
  if (fits(total)) return fit;
  const givers = parts
    .map((part, index) => ({ ...part, index }))
    .filter((part): part is typeof part & { rank: number } => part.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const folder = givers.find((part) => part.short !== undefined);
  const cuts = (part: (typeof givers)[number]) =>
    room - (total - part.width) - (part.beside ?? 0) >= least;
  for (const giver of givers) {
    // One part is cut: the folder on desktop, before the tool goes and in its own turn, or where
    // the session edits when the line has no folder.
    const cut = folder
      ? giver.rank >= META_RANK.tool!
        ? folder
        : null
      : giver.rank === META_RANK.where
        ? giver
        : null;
    if (cut && cuts(cut)) return { ...fit, cut: cut.index };
    if (giver === folder && fits(total - giver.width + giver.short!))
      return { ...fit, short: giver.index };
    fit.dropped.push(giver.index);
    total -= giver.width;
    if (fits(total)) return fit;
  }
  return fit;
}

/**
 * Fits the meta line `line` (`p.session-live-meta`) to its width: every part is measured whole,
 * then `data-fit` is set to `drop`, `cut` or `short` on the parts `fitMeta` names (webview.css).
 */
export function fitLine(line: HTMLElement): void {
  const parts = Array.from(line.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.classList.contains("session-meta-part"),
  );
  for (const part of parts) delete part.dataset.fit;
  const font = Number.parseFloat(getComputedStyle(line).fontSize) || 13;
  const widthOf = (element: Element | null) => element?.getBoundingClientRect().width ?? 0;
  const { dropped, cut, short } = fitMeta(
    parts.map((part) => {
      const width = widthOf(part);
      const size = { width, rank: part.dataset.rank ? Number(part.dataset.rank) : null };
      const folder = part.querySelector(".rm-folder");
      if (!folder) return size;
      const words = [...part.querySelectorAll(".rm-folder-words")];
      const beside = width - widthOf(folder);
      return {
        ...size,
        beside,
        short: beside - words.reduce((sum, word) => sum + widthOf(word), 0),
      };
    }),
    widthOf(line),
    LEAST_EM * font,
  );
  parts.forEach((part, index) => {
    if (dropped.includes(index)) part.dataset.fit = "drop";
    else if (index === cut) part.dataset.fit = "cut";
    else if (index === short) part.dataset.fit = "short";
  });
}

/** 4 px stay free between a menu and the window's edge. */
const EDGE = 4;

/**
 * Where the Stop menu `menu` opens in the top layer: under `anchor` (its summary), its end edge at
 * the summary's, or above it when there is no room below; kept inside the window `view`.
 */
export function stopMenuPlace(
  anchor: { top: number; bottom: number; left: number; right: number },
  menu: { width: number; height: number },
  view: { width: number; height: number },
  rtl = false,
): { top: number; left: number; maxHeight: number | null } {
  const place = menuPlace(anchor, menu.height + 3, { top: 0, bottom: view.height });
  const height = place.maxHeight === null ? menu.height : Math.max(0, place.maxHeight - 3);
  const top = place.side === "below" ? anchor.bottom + 3 : anchor.top - 3 - height;
  const start = rtl ? anchor.left : anchor.right - menu.width;
  const left = Math.min(Math.max(EDGE, start), Math.max(EDGE, view.width - menu.width - EDGE));
  return {
    top: Math.max(EDGE, top),
    left,
    maxHeight: place.maxHeight === null ? null : height,
  };
}
