// The `APPROVAL RULES` list of the start screen and the context rail (docs/extension.md sections
// 6.6 and 8.4): each rule with its agents, scope and risk kinds, Edit and Remove; a sentence when
// there is none. A rule kept once per agent (the defaults `Read-only commands` and `LEMON notes`,
// section 8.4) is one row that names its agents, not one row per agent (N3-P2-21).
import { useState } from "react";
import type { ApprovalRule } from "../../src/shared/session";
import { t } from "../l10n";
import {
  type ApprovalMessage,
  matchLabel,
  matchText,
  removeRuleMessage,
  riskKindLabel,
  saveRuleMessage,
  toolLabel,
} from "./model";
import { RuleForm } from "./RuleForm";
import "./approval.css";

export interface RulesListProps {
  rules: ApprovalRule[];
  host: string;
  onMessage: (message: ApprovalMessage) => void;
}

const EDIT_TOOLS = new Set([
  "write",
  "edit",
  "multiedit",
  "notebookedit",
  "filechange",
  "applypatch",
]);
const COMMAND_TOOLS = new Set(["command", "execcommand", "commandexecution"]);

function ruleToolLabel(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (EDIT_TOOLS.has(lower)) return t("approval.rules.edit");
  if (COMMAND_TOOLS.has(lower)) return t("approval.command");
  return toolName;
}

/** The agents of a row: `All agents`, or each agent's name (`Claude Code, Codex`). */
const AGENT_ORDER = ["claude-code", "codex", "cursor"];

function agentsOf(group: readonly ApprovalRule[]): string {
  if (group.some((rule) => rule.agent === "*")) return t("approval.rule.agent.all");
  // Claude Code, Codex, Cursor, then others by name, whichever rule was made first (N6-P2-15).
  const rank = (agent: string) => AGENT_ORDER.indexOf(agent) + 1 || AGENT_ORDER.length + 1;
  return [...group]
    .sort((a, b) => rank(a.agent) - rank(b.agent) || a.agent.localeCompare(b.agent))
    .map((rule) => toolLabel(rule.agent))
    .join(", ");
}

function scope(group: readonly ApprovalRule[]): string {
  const first = group[0]!;
  const sessions =
    first.session === null
      ? t("approval.rules.every")
      : t("approval.rules.session", { session: first.session });
  return `${agentsOf(group)} · ${sessions}`;
}

/**
 * The tool of a rule as the person reads it: each agent names its commands and edits its own way
 * (Claude Code `Bash`, Codex `command`, section 8.4), so those read as one; another tool by name.
 */
function toolKind(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (lower === "bash" || COMMAND_TOOLS.has(lower)) return "command";
  if (EDIT_TOOLS.has(lower)) return "edit";
  return toolName;
}

/**
 * The rules that read as one: the same match, kind of tool, session and risk kinds, whatever agent
 * each is for. The defaults of each agent are one row: Claude Code's are `Bash` rules and Codex's
 * `command` rules, which grouped by the tool's name stayed two rows each (N3-P2-21). The groups
 * keep the order of their oldest rule, and each group its rules oldest first.
 */
export function groupRules(rules: readonly ApprovalRule[]): ApprovalRule[][] {
  const sorted = [...rules].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const groups = new Map<string, ApprovalRule[]>();
  for (const rule of sorted) {
    const key = JSON.stringify([
      rule.match,
      toolKind(rule.toolName),
      rule.session,
      [...rule.risk].sort(),
    ]);
    const group = groups.get(key);
    if (group) group.push(rule);
    else groups.set(key, [rule]);
  }
  return [...groups.values()];
}

export function RulesList({ rules, host, onMessage }: RulesListProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const groups = groupRules(rules);
  return (
    <section className="ap-rules" aria-label={t("approval.rules.title")}>
      <h3 className="ap-rules-title">{t("approval.rules.title")}</h3>
      {groups.length === 0 ? (
        <p className="ap-none">{t("approval.rules.empty")}</p>
      ) : (
        <ul>
          {groups.map((group) => {
            const rule = group[0]!;
            const tool = "pathGlob" in rule.match ? rule.toolName : ruleToolLabel(rule.toolName);
            const label = matchLabel(rule.match, tool);
            if (editing === rule.id) {
              const one = group.length === 1;
              return (
                <li key={rule.id}>
                  <RuleForm
                    draft={rule}
                    tool={rule.agent === "codex" ? "codex" : "claude-code"}
                    session={rule.session}
                    // A row of several agents changes the match and the session of each rule;
                    // each keeps its agent, which the form names instead of offering.
                    agents={one ? undefined : agentsOf(group)}
                    // The rule's own words (`npm test`, `src/**`), else its name (`Read-only
                    // commands`): the row it replaces is gone while it is open (N4-P2-17).
                    heading={t("approval.rules.editing", { rule: matchText(rule.match) || label })}
                    saveLabel={t("approval.rules.save")}
                    onCancel={() => setEditing(null)}
                    onSave={(draft) => {
                      setEditing(null);
                      for (const item of group)
                        onMessage(
                          saveRuleMessage(host, {
                            ...item,
                            ...draft,
                            ...(one ? {} : { agent: item.agent }),
                          }),
                        );
                    }}
                  />
                </li>
              );
            }
            return (
              <li
                key={rule.id}
                className="ap-rule-row"
                data-rule={group.map((item) => item.id).join(" ")}
              >
                <div className="ap-rule-text">
                  <span className="ap-rule-match">{label}</span>
                  <span className="ap-rule-scope">{scope(group)}</span>
                  {rule.risk.length > 0 ? (
                    <span className="ap-rule-scope">
                      {t("approval.rules.risk", {
                        kinds: rule.risk.map(riskKindLabel).join(", "),
                      })}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="ap-icon-button"
                  aria-label={t("approval.rules.editOf", { rule: label })}
                  title={t("approval.rules.edit")}
                  onClick={() => setEditing(rule.id)}
                >
                  <span className="codicon codicon-edit" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="ap-icon-button"
                  aria-label={t("approval.rules.removeOf", { rule: label })}
                  title={t("approval.rules.remove")}
                  onClick={() => {
                    for (const item of group) onMessage(removeRuleMessage(host, item));
                  }}
                >
                  <span className="codicon codicon-trash" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
