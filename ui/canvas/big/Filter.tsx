// Which features of a large plan stay clear (SPEC.md 7.5 of the reference), in the place of the pill of
// the conversation.
import type { ReactNode } from "react";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { FILTER, useFit } from "../board/fit.ts";
import { useCanvas } from "../state.ts";
import "./big.css";

const KINDS = ["all", "moving", "mine"] as const;

export interface FilterProps {
  left: number;
  /** That of the board. */
  width: number;
  /** The way to the message bar, which the pill of the conversation has elsewhere. */
  message: ReactNode;
}

export function Filter({ left, width, message }: FilterProps) {
  const language = useLanguage();
  const { filter, set } = useCanvas();
  const { pill, words } = useFit(FILTER, width, left, `${language} ${message === null}`);
  return (
    <div className="cv-pill cv-b-filter" {...pill} data-bare={words === "none" || undefined}>
      <div role="group" aria-label={t("canvas.big.filter")}>
        {KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={filter === kind}
            onClick={() => set({ filter: kind })}
          >
            {t(`canvas.big.filter.${kind}`)}
          </button>
        ))}
      </div>
      {message}
    </div>
  );
}
