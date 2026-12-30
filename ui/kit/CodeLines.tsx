// Lines of code with their numbers, the marks of what was added and removed, a gap where lines are
// left out and the colours of the words (`Code` of the reference). The lines are those of
// ui/common/code: `compareTexts` gives all of them.
import { useMemo } from "react";
import { names } from "../base/names.ts";
import type { CodeLine } from "../common/code/lines.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { around, type Shown } from "./around.ts";
import { highlight } from "./highlight.ts";
import "./kit.css";

export interface CodeLinesProps {
  /** `null` stands where lines are left out. */
  lines: readonly Shown[];
  /** Only the changed lines with this many around them. Without it all of the lines. */
  context?: number;
  /** So many rows at most; how many more there are is said. */
  max?: number;
  /** A document, without the colours of a program. */
  plain?: boolean;
  /** The number of each line after the change. */
  numbers?: boolean;
  /** `+` and `−`. */
  signs?: boolean;
  className?: string;
}

const Words = ({ text }: { text: string }) =>
  highlight(text).map(({ colour, text: word }, i) =>
    colour === null ? (
      word
    ) : (
      <i key={i} className={`kit-h${colour}`}>
        {word}
      </i>
    ),
  );

function Row({
  line,
  plain,
  numbers,
  signs,
}: {
  line: CodeLine;
  plain: boolean;
  numbers: boolean;
  signs: boolean;
}) {
  const { sign, text, after } = line;
  return (
    <div className={names("kit-cl", sign === "+" && "kit-cl-add", sign === "-" && "kit-cl-del")}>
      {numbers && <span className="kit-cl-n">{sign === "-" ? "" : after}</span>}
      {signs &&
        (sign === " " ? (
          <span className="kit-cl-m" />
        ) : (
          <span
            className="kit-cl-m"
            role="img"
            aria-label={t(sign === "+" ? "parts.line.added" : "parts.line.removed")}
          >
            {sign === "-" ? "−" : sign}
          </span>
        ))}
      {/* A line that does not fit ends with dots; the pointer and the keys show the whole of it. */}
      <span className="kit-cl-tx" data-tip-cut="">
        {text === "" ? " " : plain ? text : <Words text={text} />}
      </span>
    </div>
  );
}

export function CodeLines({
  lines,
  context,
  max,
  plain = false,
  numbers = true,
  signs = true,
  className,
}: CodeLinesProps) {
  useLanguage();
  const all = useMemo(
    () => (context === undefined ? lines : around(lines, context)),
    [lines, context],
  );
  const more = max !== undefined && all.length > max ? all.length - max : 0;
  return (
    <div className={names("kit-code", className)}>
      {(more > 0 ? all.slice(0, max) : all).map((line, i) =>
        line === null ? (
          <div key={i} className="kit-cl kit-cl-gap" />
        ) : (
          <Row key={i} line={line} plain={plain} numbers={numbers} signs={signs} />
        ),
      )}
      {more > 0 && <div className="kit-cl kit-cl-more">{t("kit.code.more", { count: more })}</div>}
    </div>
  );
}
