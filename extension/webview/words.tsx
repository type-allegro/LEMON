// Words of a sentence that are drawn in a way of their own (docs/extension.md section 6.13): the
// catalog has the sentence whole, so each language keeps its order and its particles, and the page
// marks an argument of it or keeps a value of it on one line.
import { Fragment, type ReactNode } from "react";
import type { MessageArgs } from "../src/shared/l10n";
import { t } from "./l10n";

/** Around a marked argument: characters no text has and the particle after a word reads past. */
const OPEN = "\uE000";
const CLOSE = "\uE001";

/**
 * A path in the code font, with the letters that go with it (`after`: a Korean particle, a full
 * stop) outside the code. It goes to the next row whole; only a path longer than a row breaks, and
 * then after a folder, never inside a name (`add.t` and `s` on two rows).
 */
export function PathCode({ path, after }: { path: string; after?: string }) {
  return (
    <span className="lm-path">
      <code>
        {path.split("/").map((name, index) => (
          <Fragment key={index}>
            {index > 0 && "/"}
            {index > 0 && <wbr />}
            {name}
          </Fragment>
        ))}
      </code>
      {after}
    </span>
  );
}

/**
 * The sentence `key` with the arguments of `code` in the code font: the paths of a sentence, never
 * its words or a Korean particle (G8-DESIGN-8 P2-6).
 */
export function withCode(key: string, args: MessageArgs, code: readonly string[]): ReactNode {
  const marked = Object.fromEntries(
    Object.entries(args).map(([name, value]) =>
      code.includes(name) ? [name, `${OPEN}${value}${CLOSE}`] : [name, value],
    ),
  );
  // Text, then a path and what follows it up to the next space, then text, and so on.
  return t(key, marked)
    .split(new RegExp(`${OPEN}([^${CLOSE}]*)${CLOSE}([^\\s${OPEN}]*)`))
    .map((part, index, parts) =>
      index % 3 === 0 ? (
        part
      ) : index % 3 === 1 ? (
        <PathCode key={index} path={part} after={parts[index + 1]} />
      ) : null,
    );
}

const CLOCK = "\\d{1,2}:\\d{2}(?::\\d{2})?";
const NUMBER = "\\d[\\d,]*(?:\\.\\d+)?";
/** What Korean counts with; after it a particle may stand, which goes with the word. */
const COUNTER = "(?:개|번|번째|건|회|명|줄|곳|쪽)";
/** Not a unit: `49 of 49` is a value of its own (below), `1 and`, `2 on` are none. */
const JOINING =
  "(?!(?:a|after|and|are|as|at|before|but|by|for|from|has|if|in|is|it|of|on|or|so|than|that|the|then|to|was|were|when|with)\\b)";

/**
 * The values that stay on one line, the longer form of each first: a time of day with its half of
 * the day and its date, a length of time, a part of a whole, line numbers, a count with its word,
 * an option of a command, a sign with the Korean particle after it (`&>로`).
 */
const VALUES = [
  `(?:\\d{1,2}월 \\d{1,2}일 )?(?:오전|오후) ${CLOCK}`,
  `(?:[A-Z][a-z]{2} \\d{1,2}, )?(?<![\\d:])${CLOCK}\\s(?:AM|PM)\\b`,
  "\\d+(?:시간|분) \\d+(?:분|초)",
  "\\d+h \\d+m\\b|\\d+m \\d+s\\b|\\d+ h \\d+ min\\b",
  `${NUMBER}(${COUNTER}) 중 ${NUMBER}${COUNTER}`,
  `(?<![\\w.:#])${NUMBER} of ${NUMBER}(?![\\w.:])`,
  "\\d+(?:–\\d+)?번 줄",
  "\\blines? \\d+(?:–\\d+)?",
  "(?<![\\w가-힣.:#@–])\\d[\\d,]*번 [가-힣]+",
  `(?<![\\w가-힣])[가-힣]+ ${NUMBER}${COUNTER}(?! 중)`,
  `(?<![\\w.:#@–/-])${NUMBER} ${JOINING}[a-z]+\\b`,
  "(?<![\\w-])--?[A-Za-z][\\w-]{0,30}(?![\\w-])",
  "(?<!\\S)\\d?[<>&|]+[가-힣]+",
];

/** Every value of a text that would otherwise break between two rows (`VALUES`). */
export const KEPT = new RegExp(`(?:${VALUES.join("|")})`, "gu");

/**
 * `text` with its values in one piece: a row never ends inside `오후 10:34`, `2번 거부함` or
 * `--no-daemon` (G8-DESIGN-8 P2-20). The text itself stays letter for letter what it was, so it is
 * found, read aloud and copied as before.
 */
export function keep(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const { 0: value, index } of text.matchAll(KEPT)) {
    parts.push(
      text.slice(end, index),
      <span key={index} className="lm-keep">
        {value}
      </span>,
    );
    end = index + value.length;
  }
  return end === 0 ? text : [...parts, text.slice(end)];
}
