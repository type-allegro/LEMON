// Where a number comes from (`Src` of the reference, SPEC.md chapter 2 rule 6): the three have shapes
// of their own.
import { names } from "../base/names.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import "./kit.css";

/** Worked out as an expectation, said by the agent, or the result of what was run. */
export type SourceKind = "estimate" | "said" | "confirmed";

export interface SourceProps {
  kind: SourceKind;
  className?: string;
}

export function Source({ kind, className }: SourceProps) {
  useLanguage();
  return (
    <em className={names("kit-src", `kit-src-${kind}`, className)}>{t(`kit.source.${kind}`)}</em>
  );
}
