import type { ReactNode } from "react";
import { t } from "../l10n";
import { keep } from "../words";
import type { DiffHunk } from "./diff";

/** The class names of each tab: the Changes tab's and the Revert tab's (their own style sheets). */
const NAMES = {
  changes: { head: "ch-place", line: "ch-dl", number: "ch-n", sign: "ch-sg" },
  revert: { head: "rv-hunk", line: "rv-dl", number: "rv-n", sign: "rv-sg" },
};

/**
 * The places of a diff in the Changes and the Revert tab (sections 13.1 and 13.5): number, sign and
 * text of each line, and before the lines of a place a head that says which they are, because the
 * lines between two places are left out. The Revert tab has it always; the Changes tab, whose edits
 * have a heading of their own, where there are several places.
 */
export function HunkLines({ hunks, tab }: { hunks: readonly DiffHunk[]; tab: keyof typeof NAMES }) {
  const names = NAMES[tab];
  const heads = tab === "revert" || hunks.length > 1;
  return hunks.flatMap((hunk, hi): ReactNode[] => [
    heads ? (
      <div key={`h-${hi}`} className={names.head}>
        {keep(
          hunk.start === hunk.end
            ? t("revert.diff.hunkLine", { line: hunk.start })
            : t("revert.diff.hunkLines", { start: hunk.start, end: hunk.end }),
        )}
      </div>
    ) : null,
    ...hunk.lines.map((dl, li) => (
      <div
        key={`l-${hi}-${li}`}
        className={`${names.line}${dl.type === "add" ? " add" : dl.type === "del" ? " del" : ""}`}
      >
        <span className={names.number}>{dl.line}</span>
        <span className={names.sign}>
          {dl.type === "add" ? "+" : dl.type === "del" ? "−" : " "}
        </span>
        <pre>{dl.text}</pre>
      </div>
    )),
  ]);
}
