// Which form the name of a clip takes for its width (SPEC.md 8.2): the first of these that has room is
// taken, the mark and one line, one line, the mark and two lines, two lines. Without room for any of
// them the name is cut with dots, and a clip that is too short for that has none. Pure.

export interface Name {
  mark: boolean;
  /** One or two lines. */
  lines: string[];
  /** It ends in dots. */
  isCut: boolean;
}

/** Left and right of the letters. */
const EDGES = 12;
/** The mark and its distance from the letters. */
const MARK = 19;
/** The first width at which a cut name still says something. */
const LEAST = 58;

/** The two halves of a name whose wider one is the narrowest, null for a name of one word. */
function halves(name: string, widthOf: (text: string) => number): [string, string] | null {
  const words = name.split(" ");
  let best: { lines: [string, string]; width: number } | null = null;
  for (let i = 1; i < words.length; i++) {
    const lines: [string, string] = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(...lines.map(widthOf));
    if (!best || width < best.width) best = { lines, width };
  }
  return best && best.lines;
}

/** `isTall`: two lines have room below each other. `widthOf` measures a text as it is drawn. */
export function nameOf(
  name: string,
  width: number,
  isTall: boolean,
  widthOf: (text: string) => number,
): Name | null {
  const room = width - EDGES;
  const one = widthOf(name);
  if (one <= room) return { mark: one + MARK <= room, lines: [name], isCut: false };
  const two = isTall ? halves(name, widthOf) : null;
  const wide = two && Math.max(...two.map(widthOf));
  if (two && wide !== null && wide <= room)
    return { mark: wide + MARK <= room, lines: two, isCut: false };
  return width >= LEAST ? { mark: false, lines: [name], isCut: true } : null;
}
