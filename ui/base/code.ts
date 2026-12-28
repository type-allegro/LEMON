// The colours of a program's words, the same small set as in the drafts. It reads one line at a time
// and never fails: what it does not know stays plain.
export type CodeKind = "plain" | "keyword" | "string" | "call" | "comment" | "number";
export interface CodePart {
  kind: CodeKind;
  text: string;
}

const KEYWORDS = new Set(
  (
    "import from export default async function const let var return if else for while do switch case break " +
    "continue await yield new of in null undefined true false class extends interface type enum implements " +
    "this super try catch finally throw typeof instanceof void delete as static public private protected " +
    "readonly fn mut pub use mod impl struct trait match self crate where def pass None True False and or " +
    "not elif with lambda raise except package func go defer"
  ).split(" "),
);
/** A line longer than this is data, not a program someone reads. */
const LONG = 2000;
const WORDS =
  /(\/\/.*$|(?<=^|\s)#(?![\w[!]).*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d[\d_]*(?:\.\d+)?\b)|([\p{L}_$][\p{L}\p{N}_$]*)(\s*\()?/gu;

/** The words of a line with the colour of each; their texts put together are the line. */
export function codeParts(line: string): CodePart[] {
  if (line.length > LONG) return [{ kind: "plain", text: line }];
  const parts: CodePart[] = [];
  const add = (kind: CodeKind, text: string) => {
    const last = parts.at(-1);
    if (text === "") return;
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let end = 0;
  for (const match of line.matchAll(WORDS)) {
    const [, comment, string, number, word, call] = match;
    add("plain", line.slice(end, match.index));
    if (comment !== undefined) add("comment", comment);
    else if (string !== undefined) add("string", string);
    else if (number !== undefined) add("number", number);
    else if (word !== undefined) {
      // After a dot a word is a name, also when it is a keyword elsewhere: `list.from(…)`.
      const named = line[match.index - 1] === ".";
      add(KEYWORDS.has(word) && !named ? "keyword" : call ? "call" : "plain", word);
      add("plain", call ?? "");
    }
    end = match.index + match[0].length;
  }
  add("plain", line.slice(end));
  return parts;
}
