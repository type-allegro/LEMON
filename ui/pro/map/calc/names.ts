// The level Names (docs/desktop.md section 12.3): the whole of a project at once, a card per folder
// in the frame of the folder above. A small project has its file names on the cards; one that would
// not fit so has a square for each file, as in the approved screen `far`.
import { isReachShown, sumOf, tintOf, weight, type Tint } from "./marks.ts";
import { shortenPath } from "./files.ts";
import { fill } from "./order.ts";
import { byName, fileName, leftOut, NO_MARKS, projectOf, type Folder } from "./project.ts";
import { CARD, CHAR, shorten } from "./sizes.ts";
import type { FileMark, Frame, MapInput, Marks, Rect, Size, Sum } from "./types.ts";

/** A file with its name on a card. */
export interface CardLine {
  path: string;
  label: string;
  mark: FileMark | null;
  /** From the top of the card. */
  y: number;
  /** The line below that says who works, null without one. */
  state: number | null;
}

/** The squares of a card, one per file in the order of `Card.files`, from left to right. */
export interface Squares {
  /** From the corner of the card to the first one. */
  x: number;
  y: number;
  perLine: number;
  count: number;
  /** Those that are not plain, by their number. */
  tints: { at: number; tint: Tint; path: string }[];
}

export interface Card extends Rect {
  id: string;
  kind: Folder["kind"];
  path: string;
  /**
   * The folder. Null while a file somebody works on stands in its place, and for a closed cluster,
   * whose frame has the name: there the card says how many files it holds (`sum.files`).
   */
  title: string | null;
  /** What the title leaves out, for the pointer (`Box.whole`). */
  whole: string | null;
  files: readonly string[];
  /** The name of the file somebody works on, or in a small project every file. */
  lines: CardLine[];
  /** Files with somebody at them that have no line of their own. */
  more: number;
  /** Null on a card with the names of all files. */
  squares: Squares | null;
  sum: Sum;
  /** Not touched by the reach that is shown. */
  dim: boolean;
}

export interface NamesLayout {
  bounds: Rect;
  frames: Frame[];
  cards: Card[];
  cardOf: ReadonlyMap<string, number>;
  form: "names" | "squares";
  /** How many frames stand side by side; the next layout keeps it (`NamesInput.across`). */
  across: number;
}

export interface NamesInput extends MapInput {
  across?: number;
}

/** More files with somebody at them than this are a number on the card. */
const NAMED = 3;
/** More squares than this do not fit on a few lines of a card. */
const WIDE = 78;
/** The frame of what lies directly in the project. */
const TOP = "/";

interface Group {
  id: string;
  path: string;
  title: string;
  folders: number[];
}

export function layoutNames(input: NamesInput): NamesLayout {
  const marks = input.marks ?? NO_MARKS;
  const { folders, frames, folderOf } = projectOf(input);
  const groups = new Map<string, Group>();
  folders.forEach((folder, i) => {
    // A closed cluster is a frame with one card, which has a square for each of its files.
    const id = folder.kind === "cluster" ? folder.id : (folder.frame ?? TOP);
    let group = groups.get(id);
    if (!group) {
      const own = { path: folder.path, title: folder.title ?? "" };
      const top = { path: "", title: input.project };
      const frame = folder.kind === "cluster" ? own : (frames.get(id) ?? top);
      groups.set(id, (group = { id, ...frame, folders: [] }));
    }
    group.folders.push(i);
  });
  const list = [...groups.values()].sort((a, b) => rank(a) - rank(b) || byName(a.path, b.path));
  for (const group of list)
    group.folders.sort((a, b) => {
      const [x, y] = [folders[a]!, folders[b]!];
      return cardRank(x) - cardRank(y) || byName(x.path, y.path) || byName(x.id, y.id);
    });

  const files = folders.reduce((sum, folder) => sum + folder.files.length, 0);
  // Only a project whose names have room on the canvas is worth the try.
  if (files * CARD.name * 130 < input.room.w * input.room.h) {
    const names = place(input, marks, folders, folderOf, list, "names");
    if (fits(names, input.room) >= 1) return names;
  }
  return place(input, marks, folders, folderOf, list, "squares");
}

/** What lies directly in the project comes last: its folders are the frames before it. */
const rank = (group: Group) => (group.id === TOP ? 1 : 0);
/** The files of the frame's own folder first, and the tests last. */
const cardRank = (folder: Folder) =>
  folder.kind === "tests" ? 2 : folder.title === null || folder.path === "" ? 0 : 1;

/** How large the whole can be drawn on the canvas; above 1 there is room left. */
const fits = ({ bounds }: { bounds: Size }, room: Size) =>
  Math.min(room.w / bounds.w, room.h / bounds.h);

function place(
  input: NamesInput,
  marks: Marks,
  folders: readonly Folder[],
  folderOf: ReadonlyMap<string, number>,
  groups: readonly Group[],
  form: NamesLayout["form"],
): NamesLayout {
  const reach = isReachShown(marks);
  // Each frame by itself, its cards from its own corner.
  const blocks = groups.map((group) => {
    const high = group.folders.reduce((sum, i) => sum + 24 + guess(folders[i]!, form), 0);
    // Wider than two cards as soon as the frame would be a tower.
    const span = Math.max(1, Math.round(Math.sqrt((high * 131) / 1.2) / (CARD.frame + CARD.gap)));
    const w = span * (CARD.frame + CARD.gap) - CARD.gap;
    const inner = w - 2 * (CARD.pad + 1);
    const alone = group.folders.length === 1;
    const beside = alone ? 1 : Math.max(2, Math.floor((inner + CARD.between) / 130));
    const cardW = (inner - CARD.between * (beside - 1)) / beside;
    const cards: Card[] = [];
    let y: number = CARD.title + 1;
    for (let i = 0; i < group.folders.length;) {
      // A card with very many squares has a line to itself, or it would be a tower.
      const wide = (at: number) => folders[at]!.files.length > WIDE;
      let next = i + 1;
      if (!wide(group.folders[i]!))
        while (next < i + beside && next < group.folders.length && !wide(group.folders[next]!))
          next++;
      const line = group.folders
        .slice(i, next)
        .map((at) => cardFor(folders[at]!, marks, form, wide(at) ? inner : cardW, reach));
      i = next;
      const h = Math.max(...line.map((card) => card.h));
      line.forEach((card, at) => {
        card.x = CARD.pad + 1 + at * (cardW + CARD.between);
        card.y = y;
        card.h = h;
        cards.push(card);
      });
      y += h + CARD.between;
    }
    return { group, cards, span, w, h: y - CARD.between + CARD.pad + 1, was: null };
  });
  // What takes several columns comes first, the largest before the others: after the small ones it
  // would begin below all of them. Those stay in the order of their names.
  blocks.sort((a, b) => (a.span > 1 || b.span > 1 ? b.span * b.h - a.span * a.h : 0));
  const widest = Math.max(1, ...blocks.map(({ span }) => span));
  const all = blocks.reduce((sum, { span }) => sum + span, 0);
  const top = () => CARD.top;
  const at = (across: number) => {
    const placed = fill(blocks, across, { gap: CARD.gap, top });
    const used = Math.max(1, ...placed.col.map((c, i) => c + blocks[i]!.span));
    return {
      placed,
      across,
      w: CARD.left + used * (CARD.frame + CARD.gap) - CARD.gap + CARD.right,
      h: placed.h + CARD.top,
    };
  };
  let best = at(Math.max(widest, Math.min(all, input.across ?? widest)));
  const score = (one: { w: number; h: number }) => fits({ bounds: one }, input.room);
  const before = input.across === undefined ? 0 : score(best) * 1.2;
  let most = Math.max(before, score(best));
  const end = Math.min(all, widest + 60);
  for (let across = widest; across <= end; across++) {
    const one = at(across);
    // A little smaller does not matter; frames that jump to other places do.
    if (score(one) > most + 1e-6) {
      best = one;
      most = score(one);
    } else if (one.w > input.room.w * 4 && score(one) < most / 2) break;
  }
  const cards: Card[] = [];
  const cardAt = new Map<string, number>();
  const frames = blocks.map(({ group, cards: own, w, h }, i): Frame => {
    const x = CARD.left + best.placed.col[i]! * (CARD.frame + CARD.gap);
    const y = best.placed.y[i]!;
    for (const card of own) {
      card.x += x;
      card.y += y;
      cardAt.set(card.id, cards.push(card) - 1);
    }
    const title = shortenPath(group.title, w - 20);
    return { id: group.id, path: group.path, title, whole: leftOut(title, group), x, y, w, h };
  });
  const cardOf = new Map<string, number>();
  for (const [path, i] of folderOf) cardOf.set(path, cardAt.get(folders[i]!.id)!);
  return {
    bounds: { x: 0, y: 0, w: best.w, h: best.h },
    frames,
    cards,
    cardOf,
    form,
    across: best.across,
  };
}

/** About how high the inside of a card is, before its width is known. */
const guess = (folder: Folder, form: NamesLayout["form"]) =>
  form === "names" && folder.kind === "folder"
    ? folder.files.length * CARD.name + CARD.name
    : Math.max(24, Math.ceil(folder.files.length / 13) * CARD.pitch + 14);

function cardFor(
  folder: Folder,
  marks: Marks,
  form: NamesLayout["form"],
  w: number,
  reach: boolean,
): Card {
  const inner = w - 2 * CARD.inX;
  const busy = folder.files
    .filter((path) => marks.get(path)?.work)
    .sort((a, b) => weight(marks.get(a), false) - weight(marks.get(b), false) || byName(a, b));
  const all = form === "names" && folder.kind === "folder";
  const count = folder.files.length + folder.unnamed;
  const sum = { ...sumOf(folder.files, marks), files: count };
  const lines: CardLine[] = [];
  let y: number = CARD.inTop;
  const add = (path: string) => {
    const mark = marks.get(path) ?? null;
    const label = shorten(fileName(path), inner, CHAR.small);
    lines.push({ path, label, mark, y, state: mark?.work ? y + CARD.name + 2 : null });
    y += CARD.name + (mark?.work ? CARD.state + 4 : 0);
  };
  const cardOf = (squares: Squares | null, title: string | null, more: number): Card => ({
    id: folder.id,
    kind: folder.kind,
    path: folder.path,
    title,
    whole: leftOut(title, folder),
    files: folder.files,
    lines,
    more,
    squares,
    sum,
    dim: reach && !folder.files.some((path) => marks.get(path)?.reach),
    x: 0,
    y: 0,
    w,
    h: Math.max(CARD.least, y + CARD.inBottom),
  });
  // The files of the frame's own folder carry its name, as on the level Files.
  const title =
    folder.kind === "cluster"
      ? null
      : shortenPath(folder.title ?? fileName(folder.path), inner, CHAR.small);
  if (all) {
    y += CARD.name + 2;
    folder.files.forEach(add);
    if (folder.unnamed > 0) y += CARD.name;
    return cardOf(null, title, folder.unnamed);
  }
  // As in the approved screen: the file somebody works on takes the place of the folder's name.
  const named = busy.slice(0, NAMED);
  const only = named[0];
  if (only !== undefined) {
    const mark = marks.get(only)!;
    lines.push({
      path: only,
      label: shorten(fileName(only), inner, CHAR.small),
      mark,
      y,
      state: null,
    });
  }
  y += CARD.name + CARD.over;
  const perLine = Math.floor((inner + CARD.pitch - CARD.square) / CARD.pitch);
  const tints: Squares["tints"] = [];
  if (marks.size > 0)
    folder.files.forEach((path, at) => {
      const tint = tintOf(marks.get(path));
      if (tint) tints.push({ at, tint, path });
    });
  const squares = { x: CARD.inX, y, perLine, count, tints };
  y += Math.ceil(count / perLine) * CARD.pitch - (CARD.pitch - CARD.square);
  if (only !== undefined) {
    y += CARD.overState;
    lines[0]!.state = y;
    y += CARD.state;
    for (const path of named.slice(1)) {
      y += 2;
      add(path);
    }
  }
  return cardOf(squares, only === undefined ? title : null, busy.length - named.length);
}

/** The place of a square, from the corner of its card. */
export const squareAt = ({ x, y, perLine }: Squares, at: number): Rect => ({
  x: x + (at % perLine) * CARD.pitch,
  y: y + Math.floor(at / perLine) * CARD.pitch,
  w: CARD.square,
  h: CARD.square,
});

/** The file under a point of a card, from the card's corner; null beside the squares. */
export function squareUnder(card: Card, x: number, y: number): string | null {
  const { squares } = card;
  if (!squares) return null;
  const col = Math.floor((x - squares.x) / CARD.pitch);
  const line = Math.floor((y - squares.y) / CARD.pitch);
  if (col < 0 || line < 0 || col >= squares.perLine) return null;
  return card.files[line * squares.perLine + col] ?? null;
}
