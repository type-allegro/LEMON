// The name of the paired computer that a conversation, a request or a change is on
// (docs/inside.md section 9.3). A thing of this computer has none.
import type { ReactNode } from "react";
import { names } from "../base/names.ts";
import { tip } from "../base/Tooltip.tsx";
import { KitIcon } from "../kit/KitIcon.tsx";
import { clockTime } from "../kit/time.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import type { Place } from "../state/far.ts";
import "./where.css";

export interface WhereProps {
  /** Null for a thing of this computer: nothing is drawn then. */
  place: Place | null;
  className?: string;
}

/** What the label says when it is asked: where the thing is, and since when that was not read. */
export const whereText = (place: Place): string =>
  place.away === null
    ? t("far.on", { computer: place.name })
    : t("far.away", { computer: place.name, at: clockTime(place.away) });

export function Where({ place, className }: WhereProps) {
  useLanguage();
  if (!place) return null;
  const isAway = place.away !== null;
  return (
    <span
      className={names("where", className)}
      data-away={isAway ? "" : undefined}
      {...tip(whereText(place))}
    >
      {/* The label has no colour that could go, so the mark says that nothing comes from there now. */}
      <KitIcon name={isAway ? "unplug" : "monitor"} size={12} weight={1.9} className="where-mark" />
      <span className="where-name">{place.name}</span>
    </span>
  );
}

/**
 * What stands at the end of the row of a menu: the label, then what else the row has there. Only that
 * for a thing of this computer.
 */
export const endWith = (place: Place | null, other: ReactNode): ReactNode =>
  place === null ? (
    other
  ) : (
    <span className="where-end">
      <Where place={place} />
      {other}
    </span>
  );
