// The names in what the host says: files, hosts, commands. They have the letters of a program, the
// words around them do not.
import type { Coded } from "../../../shared/journal.ts";
import { tc } from "../../l10n/index.ts";

export interface Piece {
  code: boolean;
  text: string;
}

/** Signs of no text. A particle looks for the last letter before them (shared/particle.ts). */
const [BEGIN, END] = ["\uE000", "\uE001"];

const marked = ({ args, ...coded }: Coded): Coded => ({
  ...coded,
  args: Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      typeof value === "string"
        ? BEGIN + value + END
        : typeof value === "object"
          ? marked(value)
          : value,
    ]),
  ),
});

/** A sentence of the host in the person's language, with the names in it apart from the words. */
export const codeInside = (coded: Coded): Piece[] =>
  tc(marked(coded))
    .split(/(\uE000[^\uE001]*\uE001)/)
    .filter((text) => text !== "")
    .map((text) =>
      text.startsWith(BEGIN) ? { code: true, text: text.slice(1, -1) } : { code: false, text },
    );

const partsOf = (path: string) => path.split(/[\\/]/);

/** The name of each file, with its whole path only where two have the same one. */
export function shortNames(paths: readonly string[]): string[] {
  const names = paths.map((path) => partsOf(path).at(-1) || path);
  const wholes = new Map<string, Set<string>>();
  names.forEach((name, i) => {
    const same = wholes.get(name) ?? new Set();
    wholes.set(name, same.add(paths[i] ?? name));
  });
  return names.map((name, i) => ((wholes.get(name)?.size ?? 0) > 1 ? (paths[i] ?? name) : name));
}
