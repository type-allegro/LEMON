// The rules of the page (docs/desktop.md section 14.4): those of the project that is chosen, and in a
// group of their own those for all projects.
import { useId } from "react";
import type { ApprovalRule } from "../../../shared/session.ts";
import { Button, Cut, None, useNow } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useDecision } from "../../state/decide.ts";
import { Refusal } from "../Setting.tsx";
import { dayOf, usedOf } from "./used.ts";
import { wordsOf } from "./words.ts";

/** The `workspace` of a rule for all projects (docs/inside.md section 6). */
export const EVERYWHERE = "*";

function Row({
  rule,
  day,
  onRemoved,
}: {
  rule: ApprovalRule;
  day: number;
  onRemoved: (rule: string) => void;
}) {
  const { what, code, about } = wordsOf(rule);
  const used = usedOf(rule, day);
  const { send, off, busy, refused } = useDecision(`rule:${rule.id}`);
  const remove = async () => {
    if (await send("approval.removeRule", { rule: rule.id })) onRemoved(rule.id);
  };
  return (
    // It has the focus once it was made. What is cut in it is said while the keys are on its button.
    <tr
      tabIndex={-1}
      aria-label={[what, about, ...(used === null ? [] : [used])].join(", ")}
      data-rule={rule.id}
      data-tip-cut=""
    >
      <td>
        <Cut>{code ? <code>{what}</code> : what}</Cut>
        <Refusal>{refused}</Refusal>
      </td>
      <td>
        <small>{about}</small>
        {used !== null && <small>{used}</small>}
      </td>
      <td>
        <Button
          off={off}
          busy={busy}
          aria-label={t("settings.rules.removeOne", { rule: what })}
          onClick={() => void remove()}
        >
          {t("settings.rules.remove")}
        </Button>
      </td>
    </tr>
  );
}

export function Rows({
  rules,
  project,
  onRemoved,
}: {
  rules: readonly ApprovalRule[];
  /** Its name. Null when there is none, and only the rules for all projects are there. */
  project: string | null;
  onRemoved: (rule: string) => void;
}) {
  const day = useNow(dayOf);
  const heading = useId();
  const everywhere = rules.filter(({ workspace }) => workspace === EVERYWHERE);
  const own = rules.filter(({ workspace }) => workspace !== EVERYWHERE);
  const rowsOf = (some: readonly ApprovalRule[]) => (
    <tbody>
      {some.map((rule) => (
        <Row key={rule.id} {...{ rule, day, onRemoved }} />
      ))}
    </tbody>
  );
  return (
    <>
      {project !== null &&
        (own.length > 0 ? (
          <table className="settings-table settings-rules" aria-label={project}>
            {rowsOf(own)}
          </table>
        ) : (
          <None>{t(everywhere.length > 0 ? "settings.rules.noneOwn" : "settings.rules.none")}</None>
        ))}
      {everywhere.length > 0 && (
        <>
          <h3 id={heading} className="settings-group">
            {t("settings.rules.all")}
          </h3>
          <table className="settings-table settings-rules" aria-labelledby={heading}>
            {rowsOf(everywhere)}
          </table>
        </>
      )}
    </>
  );
}
