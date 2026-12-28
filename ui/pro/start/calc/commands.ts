// How the finder matches commands (docs/desktop.md section 12.6). Pure: no React, no DOM.
import type { IconName } from "../../../base/Icon.tsx";
import { matchOf, type Match, type Used, type Words } from "./find.ts";

export interface Command {
  id: string;
  icon: IconName;
  text: string;
  /** The name of the file it is about. */
  file?: string;
  /** The file is part of the sentence, at the place of the zero character in `text`. */
  within?: boolean;
  /** One that begins work: it is there when only the file was named, or nothing. */
  main?: boolean;
  keys?: string;
  run: () => void;
}
export interface FoundCommand extends Command {
  match: Match;
}

/** Without a word those that were used last, and before any was used the main ones of no file. */
export function findCommands(
  commands: readonly Command[],
  { words, used, most }: { words: Words; used: Used; most: number },
): FoundCommand[] {
  const found: FoundCommand[] = [];
  for (const command of commands) {
    const { text, file, main = false } = command;
    const own = matchOf({ name: text, about: "" }, words);
    if (own !== null) {
      found.push({ ...command, match: own });
      continue;
    }
    if (file === undefined || matchOf({ name: text, about: file }, words) === null) continue;
    // Six commands for every file that is looked for would bury what was looked for.
    const said = words.some((word) => matchOf({ name: text, about: "" }, [word]) !== null);
    if (main || said) found.push({ ...command, match: 4 });
  }
  const shown =
    words.length > 0
      ? found
      : found.some(({ id }) => used(id) > 0)
        ? found.filter(({ id }) => used(id) > 0)
        : found.filter(({ main, file }) => main && file === undefined);
  return shown.sort((a, b) => a.match - b.match || used(b.id) - used(a.id)).slice(0, most);
}

/** The words that no command of a file has: they say which file is meant. */
export const fileWords = (words: Words, texts: readonly string[]): Words =>
  words.filter(
    (word) => !texts.some((text) => matchOf({ name: text, about: "" }, [word]) !== null),
  );
