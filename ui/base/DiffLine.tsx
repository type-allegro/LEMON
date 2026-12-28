import type { ReactNode } from "react";
import { t } from "../l10n/index.ts";
import { codeParts, type CodePart } from "./code.ts";
import { names } from "./names.ts";
import { Counts } from "./Pane.tsx";
import "./DiffLine.css";

/** The part of a line that changed, from one character to another. */
export type Mark = readonly [from: number, to: number];

/** Cuts the words of a line where the marked part begins and ends. */
function split(parts: CodePart[], [from, to]: Mark): (CodePart & { marked: boolean })[] {
  let at = 0;
  return parts.flatMap(({ kind, text }) => {
    const start = at;
    at += text.length;
    const cut = (a: number, b: number) =>
      text.slice(Math.max(0, a - start), Math.max(0, b - start));
    return [
      { kind, text: cut(start, Math.min(from, at)), marked: false },
      { kind, text: cut(Math.max(start, from), Math.min(to, at)), marked: true },
      { kind, text: cut(Math.max(start, to), at), marked: false },
    ].filter((part) => part.text !== "");
  });
}

/** A line of a program with its colours. */
export const Code = ({ text, mark }: { text: string; mark?: Mark }): ReactNode =>
  split(codeParts(text), mark ?? [0, 0]).map(({ kind, text: word, marked }, i) => {
    const className = names(kind !== "plain" && `ui-code-${kind}`, marked && "ui-code-mark");
    return className ? (
      <span key={i} className={className}>
        {word}
      </span>
    ) : (
      word
    );
  });

export interface DiffLineProps {
  /** Added, removed, or the same before and after. */
  sign: "+" | "-" | " ";
  text: string;
  /** The numbers before and after, for a view that shows them. One of them stands alone. */
  numbers?: readonly (number | null)[];
  mark?: Mark;
}

/** One line of a change. The sign and its name say what the colour says. */
export const DiffLine = ({ sign, text, numbers, mark }: DiffLineProps) => (
  <div
    className={names("ui-diff-line", sign === "+" && "ui-added", sign === "-" && "ui-removed")}
    data-numbers={numbers?.length}
  >
    {numbers?.map((number, i) => (
      <u key={i}>{number}</u>
    ))}
    {/* An added line is no deletion: the words say what the sign is. */}
    <s role="presentation">
      {sign !== " " && (
        <span className="ui-unseen">
          {t(sign === "+" ? "parts.line.added" : "parts.line.removed")}{" "}
        </span>
      )}
      <span aria-hidden="true">{sign === "-" ? "−" : sign}</span>
    </s>
    <span>
      <Code text={text} mark={mark} />
    </span>
  </div>
);

export interface SmallDiffProps {
  file: string;
  added: number;
  removed: number;
  lines: readonly Omit<DiffLineProps, "numbers">[];
}

/** A few lines of one file, with its name and its numbers. */
export const SmallDiff = ({ file, added, removed, lines }: SmallDiffProps) => (
  <div className="ui-small-diff">
    <p>
      <code>{file}</code>
      <Counts added={added} removed={removed} />
    </p>
    {/* Long lines are read by scrolling, also with the keys. */}
    <div className="ui-small-diff-lines" tabIndex={0} role="group" aria-label={file}>
      {lines.map((line, i) => (
        <DiffLine key={i} {...line} />
      ))}
    </div>
  </div>
);
