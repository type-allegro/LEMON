// The counts of added and removed lines (`PM` of the reference). A side without lines says nothing.
import { names } from "../base/names.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import "./kit.css";

export interface LinesProps {
  added: number;
  removed: number;
  className?: string;
}

export function Lines({ added, removed, className }: LinesProps) {
  useLanguage();
  if (added === 0 && removed === 0) return null;
  return (
    <span
      className={names("kit-pm", className)}
      role="img"
      aria-label={t("parts.counts", { added, removed })}
    >
      {added > 0 && <span className="kit-pa">+{added}</span>}
      {removed > 0 && <span className="kit-pd">−{removed}</span>}
    </span>
  );
}
