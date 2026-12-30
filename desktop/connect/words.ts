// What is wrong with a file and what to do about it, in the person's language.
import type { Coded } from "../../shared/journal.ts";
import { t } from "../../ui/l10n/index.ts";
import type { Refusal } from "./restore.ts";
import type { RuleRefusal } from "./rules.ts";

export function problemWords(refusal: Refusal | RuleRefusal): string {
  if (refusal.why === "changed") return t("connect.problem.rule");
  const code = "code" in refusal ? (refusal.code ?? "") : "";
  return t(`connect.problem.${refusal.why}`, { code });
}

/** The same sentence with its code: the window says it again when its language changes. */
export function problemSaid(refusal: Refusal | RuleRefusal): Coded {
  const why = refusal.why === "changed" ? "rule" : refusal.why;
  const code = "code" in refusal ? (refusal.code ?? "") : "";
  return { code: `connect.problem.${why}`, args: { code }, text: problemWords(refusal) };
}
