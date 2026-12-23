// The `RISK` region of the context rail (docs/extension.md sections 6.4 and 16.3,
// `session-live-*.png`): the heading with `<n> signals`, each signal (`Network command waits for
// you`, `Read .env at 2:52 PM`), and what LEMON looked for and did not see (`None seen: writes outside
// the repo, mass delete, push`). The session window mounts it with the session's signals.
import { Fragment, useId, useState, type ReactNode } from "react";
import type { RiskSignal } from "../../src/shared/session";
import { t } from "../l10n";
import { keep } from "../words";
import {
  KIND_ICON,
  type Known,
  clearText,
  countText,
  rowWords,
  rowsOf,
  severityWord,
  chipTooltip,
  unique,
} from "./model";
import "./risk.css";

/** The rows shown before `Show all`. */
export const VISIBLE_ROWS = 8;

/** A command or a path up to this long stays on one line; a longer one breaks where it must. */
const KEPT_LENGTH = 40;

/**
 * A row's words with the file names and the short commands of the signal kept together (N6-P2-5:
 * `package-` and `lock.json` stood on two lines). What touches the name goes with it, such as a
 * comma or a Korean particle. The rest keeps its times and counts whole, as every page does.
 */
export function keepNames(text: string, signal: RiskSignal): ReactNode {
  const names = [signal.command, signal.path, ...Object.values(signal.text.args)]
    .filter(
      (name): name is string =>
        typeof name === "string" && name.trim() !== "" && name.length <= KEPT_LENGTH,
    )
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (names.length === 0) return keep(text);
  return text.split(new RegExp(`(\\S*(?:${names.join("|")})\\S*)`)).map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="rk-keep">
        {part}
      </span>
    ) : (
      <Fragment key={index}>{keep(part)}</Fragment>
    ),
  );
}

export interface RiskListProps {
  signals: readonly RiskSignal[];
  /** Whether these are the signals of the whole session: the host says so, and nothing else does. */
  known: Known;
  /** The IDs of the approvals still waiting: their signals read `waits for you`. */
  pendingApprovals?: readonly string[];
  /** The approvals the person declined, by ID, with when they declined each: `declined at …`. */
  declinedApprovals?: ReadonlyMap<string, number>;
  /** The events of the calls that have not ended: `Reads .env`, and `Read .env at …` afterwards. */
  openCalls?: ReadonlySet<number>;
  /** Called when a row is clicked, to show the signal's event in the timeline. */
  onSelect?: (signal: RiskSignal) => void;
}

export function RiskList({
  signals,
  known,
  pendingApprovals = [],
  declinedApprovals,
  openCalls,
  onSelect,
}: RiskListProps) {
  const headingId = useId();
  const [open, setOpen] = useState(false);
  // One row per risk: the requests for one command are one row (N4-P2-6).
  const list = rowsOf(signals);
  const pending = new Set(pendingApprovals);
  const shown = open ? list : list.slice(0, VISIBLE_ROWS);
  // What was not seen, and how many there are, is said of a whole session only. It is no check
  // that passed: its icon is the one of a note.
  const all = known === "all";
  const clear = all ? clearText(unique(signals)) : "";
  return (
    <section className="rk-region" aria-labelledby={headingId}>
      <header className="rk-head">
        <h3 id={headingId} className="rk-title">
          {t("risk.region.title")}
        </h3>
        {all && list.length > 0 ? <span className="rk-count">{countText(list.length)}</span> : null}
      </header>
      {list.length > 0 ? (
        <ul className="rk-rows">
          {shown.map((row) => {
            const signal = row.head;
            const text = rowWords(row, { pending, declined: declinedApprovals, open: openCalls });
            const content = (
              <>
                <span
                  className={`codicon codicon-${KIND_ICON[signal.kind]} rk-icon rk-${signal.severity}`}
                  aria-hidden="true"
                />
                <span className="rk-text">{keepNames(text, signal)}</span>
                <span className="rk-sr">{severityWord(signal.severity)}</span>
              </>
            );
            return (
              <li
                key={row.key}
                className={`rk-row rk-${signal.severity}`}
                title={chipTooltip(signal)}
              >
                {onSelect ? (
                  <button type="button" className="rk-link" onClick={() => onSelect(signal)}>
                    {content}
                  </button>
                ) : (
                  content
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {list.length > VISIBLE_ROWS ? (
        <button
          type="button"
          className="rk-more"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          {open
            ? t("risk.region.fewer")
            : all
              ? t("risk.region.all", { count: list.length })
              : t("risk.region.more", { count: list.length - VISIBLE_ROWS })}
        </button>
      ) : null}
      {clear !== "" ? (
        <p className="rk-clear">
          <span className="codicon codicon-eye rk-icon" aria-hidden="true" />
          <span className="rk-text">{clear}</span>
        </p>
      ) : null}
      {all ? null : (
        <p className="rk-clear" role="status">
          <span className="codicon codicon-info rk-icon" aria-hidden="true" />
          <span className="rk-text">{t(`risk.region.${known}`)}</span>
        </p>
      )}
    </section>
  );
}
