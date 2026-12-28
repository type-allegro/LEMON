// What is wrong with a file and what to do about it, in the person's language.
import { t } from "../../ui/l10n/index.ts";
import type { Refusal } from "./restore.ts";
import type { RuleRefusal } from "./rules.ts";

export function problemWords(refusal: Refusal | RuleRefusal): string {
  if (refusal.why === "changed") return t("connect.problem.rule");
  const code = "code" in refusal ? (refusal.code ?? "") : "";
  return t(`connect.problem.${refusal.why}`, { code });
}
