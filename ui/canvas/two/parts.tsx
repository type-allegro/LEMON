// The small parts that the two views of two answers draw alike. Each has the class its view gives it.
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { Shown } from "../../../shared/app.ts";
import { Cut, Icon, VirtualList } from "../../base/index.ts";
import { columnsOf } from "../../common/code/rows.ts";
import type { Shown as Line } from "../../kit/around.ts";
import { clockTime, CodeLines } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import type { Place } from "../../state/far.ts";
import { useHostReady } from "../../state/shell.ts";
import { whereText } from "../../where/index.ts";
import { nameIn } from "./say.ts";

/** What a version gives for an example. `waits`: what was not run may still come. */
export function Given({ shown, waits }: { shown: Shown | null; waits: boolean }) {
  if (shown === null)
    return <small>{t(waits ? "start.compare.notYet" : "start.compare.notRun")}</small>;
  if (shown.ok) return <Cut>{shown.text}</Cut>;
  return (
    <Cut>{shown.text === "" ? t("two.fails.only") : t("two.fails", { text: shown.text })}</Cut>
  );
}

/** One line of code, as CodeLines draws it, and how many lines of the file stand above the first one. */
const LINE = 21;
const ABOVE = 3;

/** All lines of a file, of which only those on the screen are drawn. It begins near `first`. */
export function WholeCode({
  lines,
  first,
  label,
  className,
}: {
  lines: readonly Line[];
  first: number;
  label: string;
  className: string;
}) {
  const columns = useMemo(
    () => lines.reduce((most, line) => Math.max(most, columnsOf(line?.text ?? "")), 0),
    [lines],
  );
  return (
    <div className={className} style={{ "--columns": columns } as CSSProperties}>
      {/* The host's text may come after the list stands there: then it begins anew, at its place. */}
      <VirtualList
        key={first}
        label={label}
        count={lines.length}
        height={LINE}
        place={Math.max(0, first - ABOVE) * LINE}
        row={(i) => <CodeLines lines={[lines[i] ?? null]} />}
      />
    </div>
  );
}

/** Why the host did not take the answer, where its button stands. */
export const Refused = ({ children, className }: { children: string; className: string }) => (
  <p className={className} role="alert">
    <Icon name="warn" size={14} />
    <span>{children}</span>
  </p>
);

function Away({ className }: { className: string }) {
  /** What is on the screen is from this moment. */
  const [since] = useState(() => Date.now());
  return (
    <p className={className}>
      <b>{t("two.away", { time: clockTime(since) })}</b>
      <span>{t("two.away.text")}</span>
    </p>
  );
}

/**
 * Why nothing can be answered: the host is away, the paired computer of the request is (`place`), or an
 * earlier moment is looked at (`past`).
 */
export function Held({
  past,
  place = null,
  className,
}: {
  past?: ReactNode;
  place?: Place | null;
  className: string;
}) {
  const isReady = useHostReady();
  if (!isReady) return <Away className={className} />;
  if (place !== null && place.away !== null)
    return (
      <p className={className}>
        <b>{whereText({ ...place, name: nameIn(place) })}</b>
        <span>{t("two.away.text")}</span>
      </p>
    );
  return past ? <p className={className}>{past}</p> : null;
}
