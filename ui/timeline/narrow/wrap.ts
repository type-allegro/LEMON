// How a name is put into a piece of the narrow timeline: word by word into the lines that fit. Pure but
// for the measure it is given.
import type { Measure } from "../board/name.ts";

/** The letters of the name of a piece (narrow.css). */
export const FONT = '600 13px Geist, "Pretendard Variable", Pretendard';
const LINE = 16;
/** What is free above and below the lines, and beside them. */
const AROUND = 6;
const BESIDE = 10;
/** Where only one word stands in a line it can have all the room there is, and the letters stand closer
    than they were measured (`letter-spacing`). */
const CLOSEST = 8;
const CLOSER = 0.26;
/** So many letters of a word that is cut are seen at least: fewer say nothing. */
const LEAST = 3;
const DOTS = "…";

/** Languages whose words go on in the next line after any letter. */
const BREAKS = /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * The lines of `name` in a piece of this size, with dots where it goes on. None when there is no room
 * for a part of it that can be read.
 */
export function linesIn(name: string, width: number, height: number, measure: Measure): string[] {
  const room = width - BESIDE;
  const most = Math.floor((height - AROUND) / LINE);
  const fits = (text: string) =>
    measure(text) <= room ||
    (!text.includes(" ") && measure(text) - text.length * CLOSER <= width - CLOSEST);

  const lines: string[] = [];
  let line = "";
  const put = () => {
    if (line !== "") lines.push(line);
    line = "";
  };
  for (const word of name.split(" ").filter(Boolean)) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (fits(longer)) {
      line = longer;
      continue;
    }
    put();
    if (fits(word)) line = word;
    else if (BREAKS.test(word))
      for (const letter of word) {
        if (!fits(line + letter)) put();
        line += letter;
      }
    else {
      // It has no room in a line of its own: the name ends in it.
      line = word;
      break;
    }
  }
  put();

  const shown = lines.slice(0, Math.max(0, most));
  const last = shown.at(-1);
  if (last === undefined || (shown.length === lines.length && fits(last))) return shown;
  const cut = (text: string): string | null => {
    const letters = [...text];
    while (letters.length > 0 && !fits(letters.join("").trimEnd() + DOTS)) letters.pop();
    const least = BREAKS.test(text) ? 1 : Math.min(LEAST, [...text].length);
    return letters.length >= least ? letters.join("").trimEnd() + DOTS : null;
  };
  const end = cut(last);
  if (end !== null) return [...shown.slice(0, -1), end];
  const before = shown.at(-2);
  return before === undefined ? [] : [...shown.slice(0, -2), cut(before) ?? before];
}
