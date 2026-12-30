// The colours of the words of a line (`hl` of the reference), for JavaScript. A document is drawn
// without them. It reads one line at a time: what it does not know stays plain.

export type Colour = "comment" | "string" | "number" | "keyword" | "call";

export interface Coloured {
  /** Null for words that keep the colour of the text. */
  colour: Colour | null;
  text: string;
}

const KEYWORDS =
  /^(import|from|export|async|await|function|const|let|return|if|else|new|null|undefined|true|false|for|of|throw)$/;
const WORDS =
  /(\/\/.*$)|("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(?=(\()?)|([\s\S])/g;
/** A line longer than this is data, not a program someone reads. */
const LONG = 2000;

/** The words of a line with the colour of each; their texts put together are the line. */
export function highlight(line: string): Coloured[] {
  if (line.length > LONG) return [{ colour: null, text: line }];
  const parts: Coloured[] = [];
  const add = (colour: Colour | null, text: string) => {
    const last = parts.at(-1);
    if (colour === null && last?.colour === null) last.text += text;
    else parts.push({ colour, text });
  };
  for (const [, comment, string, number, word, call, other] of line.matchAll(WORDS)) {
    if (comment !== undefined) add("comment", comment);
    else if (string !== undefined) add("string", string);
    else if (number !== undefined) add("number", number);
    else if (word !== undefined) add(KEYWORDS.test(word) ? "keyword" : call ? "call" : null, word);
    else add(null, other!);
  }
  return parts;
}
