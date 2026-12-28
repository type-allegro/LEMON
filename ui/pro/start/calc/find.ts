// How the finder matches and sorts (docs/desktop.md section 12.6). Pure: no React, no DOM. It runs
// with every key over every file of the project, so what a search needs of a file is made once.
import type { FlowMethods } from "../../../../shared/flow.ts";

/** What was typed, word by word. Each has to be found somewhere. */
export type Words = readonly string[];

/** A folder of Windows is typed with another line. Hangul may come in parts from some systems. */
const plain = (text: string) => text.normalize("NFC").toLowerCase();

export const wordsOf = (text: string): Words => [
  ...new Set(
    plain(text)
      .replaceAll("\\", "/")
      .split(/\s+/)
      .filter((word) => word !== ""),
  ),
];

/** What a thing is found by: its own name, and what stands beside it, such as the folder of a file. */
export interface Named {
  name: string;
  about: string;
}

/** How well a word matches: 0 the whole name, 1 its beginning, 2 a word in it, 3 a part, 4 beside it. */
export type Match = 0 | 1 | 2 | 3 | 4;

const SEPARATES = /[^\p{L}\p{N}]/u;

function inName(name: string, small: string, word: string): Match | null {
  const at = small.indexOf(word);
  if (at < 0) return null;
  if (at === 0) return small.length === word.length ? 0 : 1;
  for (let i = at; i >= 0; i = small.indexOf(word, i + 1)) {
    const [before = "", first = ""] = [name[i - 1], name[i]];
    const begins = first !== first.toLowerCase() && before === before.toLowerCase();
    if (begins || SEPARATES.test(before)) return 2;
  }
  return 3;
}

/** `whole` has the name behind what is beside it: a path that was pasted is in neither alone. */
function matchIn(name: string, small: string, whole: string, words: Words): Match | null {
  let worst: Match = 0;
  for (const word of words) {
    const match = inName(name, small, word) ?? (whole.includes(word) ? 4 : null);
    if (match === null) return null;
    if (match > worst) worst = match;
  }
  return worst;
}

/** Null when a word is nowhere. */
export function matchOf({ name, about }: Named, words: Words): Match | null {
  return matchIn(name, plain(name), plain(`${about}/${name}`), words);
}

// ---- files ----------------------------------------------------------------------------------

export interface FoundFile {
  path: string;
  name: string;
  /** Empty at the top of the project. */
  folder: string;
  match: Match;
}
/** A file with what a search reads of it. */
export type SearchedFile = Omit<FoundFile, "match"> & { small: string; whole: string };

export const filesOf = (paths: readonly string[]): SearchedFile[] =>
  paths.map((path) => {
    const at = path.lastIndexOf("/");
    const name = path.slice(at + 1);
    const folder = path.slice(0, Math.max(0, at));
    return { path, name, folder, small: plain(name), whole: plain(path) };
  });

/** When a thing was used last, 0 for never. */
export type Used = (key: string) => number;

/** The best `most`. Without a word those that were used, the last one first. */
export function findFiles(
  files: readonly SearchedFile[],
  words: Words,
  used: Used,
  most: number,
): FoundFile[] {
  const found: (FoundFile & { at: number })[] = [];
  for (const { path, name, folder, small, whole } of files) {
    const match = matchIn(name, small, whole, words);
    if (match === null) continue;
    const at = used(path);
    if (words.length > 0 || at > 0) found.push({ path, name, folder, match, at });
  }
  return found
    .sort(
      (a, b) =>
        a.match - b.match ||
        b.at - a.at ||
        a.name.length - b.name.length ||
        (a.path < b.path ? -1 : 1),
    )
    .slice(0, most)
    .map(({ at: _at, ...file }) => file);
}

// ---- functions ------------------------------------------------------------------------------

export interface FoundFunction {
  /** Its name for `Used`. */
  key: string;
  path: string;
  symbol: string;
  line: number | null;
  match: Match;
}

/**
 * The functions of an answer of `flow.find`. Until the answer to a newer word is there, those of the
 * last one that have the new word too are shown, so the list does not flicker with every key.
 */
export function functionsOf(
  matches: FlowMethods["flow.find"]["result"]["matches"],
  { words, used, most }: { words: Words; used: Used; most: number },
): FoundFunction[] {
  const own: FoundFunction[] = [];
  const ofFile: FoundFunction[] = [];
  for (const { path, symbol, line } of matches) {
    if (symbol === null) continue;
    const match = matchOf({ name: symbol, about: path }, words);
    if (match === null) continue;
    (match < 4 ? own : ofFile).push({ key: `${path}#${symbol}`, path, symbol, line, match });
  }
  own.sort((a, b) => a.match - b.match || used(b.key) - used(a.key));
  // The host has those of a file in the order of their lines, and that order says something.
  return [...own, ...ofFile].slice(0, most);
}

// ---- the list -------------------------------------------------------------------------------

/** The group with the best match first; the others keep their places. */
export const bestFirst = <G extends { best: number }>(groups: readonly G[]): G[] =>
  groups.toSorted((a, b) => a.best - b.best);

/** Where the words stand in a text, from one character to another. */
export function marksIn(text: string, words: Words): (readonly [from: number, to: number])[] {
  // A letter can have a longer small form: then the places are those of the text as it is.
  const small = plain(text);
  const read = small.length === text.length ? small : [...text].map(sameLength).join("");
  const places = words
    .flatMap((word) => {
      const found: [number, number][] = [];
      for (let at = read.indexOf(word); at >= 0; at = read.indexOf(word, at + 1))
        found.push([at, at + word.length]);
      return found;
    })
    .sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const [from, to] of places) {
    const last = joined.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}
const sameLength = (letter: string) => {
  const small = letter.toLowerCase();
  return small.length === letter.length ? small : letter;
};
