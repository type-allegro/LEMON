// Why the percentage of a plan fell (docs/desktop.md section 8.4), in Lite's header and in Pro's list
// of the plans. An agent need not say why it works on a finished step again.
import type { Plan } from "../../shared/plan.ts";
import { t } from "../l10n/index.ts";

export const fell = ({ value, reason }: NonNullable<Plan["percent"]["was"]>): string =>
  reason
    ? t("lite.head.fell", { before: value / 100, reason })
    : t("lite.head.fellOnly", { before: value / 100 });
