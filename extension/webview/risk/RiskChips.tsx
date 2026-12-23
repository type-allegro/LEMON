// The risk chips (docs/extension.md section 16.3): `$(globe) Network`, `$(warning) Outside the
// repository`, `$(error) Deletes 42 files`, `$(error) Force push`, `$(key) Reads .env`, each with an
// icon and words, and the rule's text in the tooltip. The event row, the session row, the session
// header and the approval card mount them. Severity is written in the tooltip and the label as
// well as drawn, so no color carries the meaning alone. A session row and the session header take
// the compact mark instead (`RiskMark`): one sign of no kind and `2 risks`, every chip's words in
// its tooltip and accessible name, so a row keeps its height and the header its two lines.
import type { RiskCount, RiskSignal } from "../../src/shared/session";
import { t } from "../l10n";
import { KIND_ICON, chipWord, chipsOf, severityWord, worstOf } from "./model";
import "./risk.css";

export interface RiskChipsProps {
  signals: readonly RiskSignal[];
  /** Called with the signals of a chip that the person clicks; the chips are text when absent. */
  onSelect?: (signals: RiskSignal[]) => void;
  /** Spans in place of a list, for a place that takes only phrasing content (a session row). */
  inline?: boolean;
}

/** The chips of the signals: nothing when there are none. */
export function RiskChips({ signals, onSelect, inline = false }: RiskChipsProps) {
  const chips = chipsOf(signals);
  if (chips.length === 0) return null;
  const List = inline ? "span" : "ul";
  const Item = inline ? "span" : "li";
  return (
    <List
      className="rk-chips"
      aria-label={t("risk.chips.label")}
      role={inline ? "list" : undefined}
    >
      {chips.map((chip) => {
        const { head } = chip;
        const label = t("risk.chip.aria", {
          severity: severityWord(head.severity),
          word: chip.word,
        });
        const content = (
          <>
            <span className={`codicon codicon-${KIND_ICON[head.kind]}`} aria-hidden="true" />
            <span className="rk-word">{chip.word}</span>
          </>
        );
        return (
          <Item key={chip.key} className="rk-item" role={inline ? "listitem" : undefined}>
            {onSelect ? (
              <button
                type="button"
                className={`rk-chip rk-${head.severity} rk-kind-${head.kind}`}
                title={chip.title}
                aria-label={label}
                onClick={() => onSelect(chip.signals)}
              >
                {content}
              </button>
            ) : (
              <span
                className={`rk-chip rk-${head.severity} rk-kind-${head.kind}`}
                title={chip.title}
                aria-label={label}
                role="img"
              >
                {content}
              </span>
            )}
          </Item>
        );
      })}
    </List>
  );
}

/**
 * The compact risk mark of a session row and the session header (section 16.3): a neutral sign
 * and `2 risks`, in the worst chip's border; the words of every chip are its tooltip and its
 * accessible name. The sign is no kind's icon and takes the text color: the worst kind's icon (a
 * key for a read of .env beside a network call) read as "2 secrets" (N3-P2-3). Nothing when there
 * are none.
 */
export function RiskMark({
  risks,
  focusable = false,
}: {
  /** What the host counted; nothing is shown of a session it does not know the whole of. */
  risks: readonly RiskCount[] | null | undefined;
  /** The header's mark takes the keyboard focus, so its words are reachable; a row's is in a button. */
  focusable?: boolean;
}) {
  const head = worstOf(risks ?? []);
  if (!risks || !head) return null;
  const count = risks.reduce((sum, risk) => sum + risk.count, 0);
  const words = risks
    .map((risk) => {
      const word = chipWord(risk);
      return t("risk.chip.aria", {
        severity: severityWord(risk.severity),
        word: risk.count > 1 ? t("risk.chip.grouped", { word, count: risk.count }) : word,
      });
    })
    .join(", ");
  const label = t("risk.mark.label", { count, words });
  return (
    <span
      className={`rk-mark rk-${head.severity} rk-kind-${head.kind}`}
      role="img"
      aria-label={label}
      title={label}
      tabIndex={focusable ? 0 : undefined}
      data-risk-count={count}
    >
      <span className="codicon codicon-issues" aria-hidden="true" />
      <span className="rk-mark-count" aria-hidden="true">
        {t("risk.mark.count", { count })}
      </span>
    </span>
  );
}
