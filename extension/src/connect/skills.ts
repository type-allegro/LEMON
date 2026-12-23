// The instructions Connect writes for each tool (docs/extension.md section 10.6) and where they go.
// The text is exact: M16 compares it with the contract byte for byte.

/** The skill of Claude Code and Codex: front matter, then the instructions. */
export const SKILL_TEXT =
  "---\nname: lemon\ndescription: Report your plan, steps, assumptions and questions to LEMON, which the person uses to follow your work. Use it for every coding task in a workspace where the lemon MCP tools are available.\n---\n\n# LEMON\n\nThe person follows your work in LEMON and rarely reads code. Keep them informed through the lemon MCP tools. If those tools are not available, ignore these instructions.\n\n- Before you start, call `get_decisions` and follow the decided and confirmed decisions.\n- Before you change code, call `report_step` with kind `plan` and your plan as `items`. Update item status with `report_step` as you go.\n- When you form a theory about a problem, call `report_step` with kind `hypothesis`. When you find the cause, use kind `cause`.\n- When you choose one approach over another, call `report_step` with kind `decision` and say why.\n- After you run tests or checks, call `report_step` with kind `verify` and the result.\n- Before you end your turn, call `report_step` with kind `next` for what is left, or `done`.\n- When you assume something the person did not say (a default, a limit, a name, a data format), call `note_assumption` once.\n- When a choice needs the person (it changes behavior they would notice, deletes data, adds a dependency or costs money), call `ask_decision` and wait for the answer. Do not ask about what you can decide from the code.\n- Before you change a module, call `impact_of` with the files you plan to change. Use `get_code_flow` to find where a feature lives, `why_line` to learn why a line is the way it is, and `recent_changes` to see what changed lately.\n- Never call `request_approval` yourself.\n";

/** Where each tool keeps the instructions, and the decision of experiment EX3. */
export type CodexOutcome = "A" | "B" | "C";

/**
 * EX3 (rerun 2026-12-20 with codex-cli 0.177.4, first run 2026-12-18 with 0.174.0; `skills/list`
 * of `codex app-server` in a temporary CODEX_HOME): `$CODEX_HOME/skills/lemon/SKILL.md` was listed. The outcome is data so that a later
 * Codex that lists skills elsewhere changes one line.
 */
export const CODEX_OUTCOME: CodexOutcome = "A";

const FRONT = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

/** The instructions without their front matter, starting with the blank line after it. */
export const SKILL_BODY = SKILL_TEXT.replace(FRONT, "");

/** The Cursor rule: its own front matter, then the instructions. */
export const RULE_TEXT =
  "---\ndescription: Report plans, steps, assumptions and questions to LEMON\nalwaysApply: true\n---\n" +
  SKILL_BODY;

export const BLOCK_START = "<!-- LEMON start -->";
export const BLOCK_END = "<!-- LEMON end -->";

/** What Connect appends to Codex's AGENTS.md in outcome C. */
export const BLOCK_TEXT = `${BLOCK_START}\n${SKILL_BODY.replace(/^\s+/, "")}${BLOCK_END}\n`;
