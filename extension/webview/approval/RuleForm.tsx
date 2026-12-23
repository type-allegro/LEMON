// The rule editor of `Edit rule…` on the card and `Edit` in the rules list (docs/extension.md
// section 8.4): match, agents and session.
import { useId, useState } from "react";
import type { ApprovalRule, RuleMatch } from "../../src/shared/session";
import { t } from "../l10n";
import { keep } from "../words";
import { covers, matchText, parseMatch, toolLabel } from "./model";

export interface RuleDraft {
  match: RuleMatch;
  agent: ApprovalRule["agent"];
  session: number | null;
}

export interface RuleFormProps {
  /** The rule as it is now (or as `Always allow` would save it). */
  draft: RuleDraft;
  /** The agent the rule came from: the choice besides `All agents`. */
  tool: "claude-code" | "codex";
  /** The session the `Only for this session` box limits it to, or null when there is none. */
  session: number | null;
  saveLabel: string;
  /** The agents of several rules edited together: named, not offered (RulesList). */
  agents?: string;
  /**
   * The form's heading, which names the rule it edits (`Editing: npm test`), where nothing around
   * it does: the rules list, whose row the form replaces (N4-P2-17). It is the form's name too.
   */
  heading?: string;
  /** Why no rule covers the request at hand (`whyNoRule`). */
  why?: string | null;
  /** The ID of the card's Risk row, which says what this request does: it describes the form. */
  asked?: string;
  onSave: (draft: RuleDraft) => void;
  onCancel: () => void;
}

export function RuleForm({
  draft,
  tool,
  session,
  saveLabel,
  agents,
  heading,
  why = null,
  asked,
  onSave,
  onCancel,
}: RuleFormProps) {
  const id = useId();
  const [text, setText] = useState(matchText(draft.match));
  const [agent, setAgent] = useState<ApprovalRule["agent"]>(draft.agent);
  const [limited, setLimited] = useState(draft.session !== null);
  const editable = "commandPrefix" in draft.match || "pathGlob" in draft.match;
  const match = parseMatch(draft.match, text);
  const scope = covers(draft.match, why);
  const fieldLabel =
    "commandPrefix" in draft.match ? t("approval.rule.words") : t("approval.rule.glob");
  const save = () => {
    if (!match) return;
    onSave({ match, agent, session: limited ? (draft.session ?? session) : null });
  };
  return (
    <form
      className={heading ? "ap-rule ap-rule-boxed" : "ap-rule"}
      aria-label={heading ? undefined : t("approval.rule.title")}
      aria-labelledby={heading ? `${id}-heading` : undefined}
      aria-describedby={asked}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {heading ? (
        <p id={`${id}-heading`} className="ap-rule-heading">
          {heading}
        </p>
      ) : null}
      {editable ? (
        <label className="ap-field" htmlFor={`${id}-match`}>
          <span>{fieldLabel}</span>
          <input
            id={`${id}-match`}
            value={text}
            aria-invalid={match ? undefined : true}
            aria-describedby={scope ? `${id}-covers` : undefined}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
      ) : null}
      {scope ? (
        <p id={`${id}-covers`} className="ap-rule-scope">
          {keep(scope)}
        </p>
      ) : null}
      {agents !== undefined ? (
        <p className="ap-field">
          <span>{t("approval.rule.agents")}</span>
          <span className="ap-rule-agents">{agents}</span>
        </p>
      ) : (
        <label className="ap-field" htmlFor={`${id}-agent`}>
          <span>{t("approval.rule.agents")}</span>
          <select
            id={`${id}-agent`}
            value={agent}
            onChange={(e) => setAgent(e.target.value as ApprovalRule["agent"])}
          >
            <option value={tool}>{toolLabel(tool)}</option>
            <option value="*">{t("approval.rule.agent.all")}</option>
          </select>
        </label>
      )}
      {session !== null || draft.session !== null ? (
        <label className="ap-check">
          <input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} />
          <span>{t("approval.rule.thisSession")}</span>
        </label>
      ) : null}
      <div className="ap-actions">
        <button type="submit" className="ap-primary" disabled={!match}>
          {saveLabel}
        </button>
        <button type="button" className="ap-secondary" onClick={onCancel}>
          {t("approval.rule.cancel")}
        </button>
      </div>
    </form>
  );
}
