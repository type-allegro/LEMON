// Which events of the journal have a row in the timeline (docs/extension.md section 6.4).

/** The codes of a request one of the rules answered (section 8.4). */
const LET_BY_RULE = new Set<unknown>(["approval.event.rule", "approval.event.lemonNotes"]);

/**
 * `ask_decision` of LEMON by the name each agent gives it: `mcp__lemon__ask_decision` (Claude Code),
 * `lemon/ask_decision` (Codex), `MCP:ask_decision` (Cursor).
 */
const ASKS = /^(?:mcp__lemon__|lemon\/|MCP:)?ask_decision$/;

interface Said {
  detail: { kind: string; name?: string; failed?: boolean; declined?: boolean };
  summaryCode?: { code: string } | null;
}

/**
 * The agent's call of `ask_decision`: the question it asks is a card while it waits, and a fact once
 * the person answered it or a line once it ended (sections 8.6 and 10.3). One that failed or was
 * refused asked nobody.
 */
function asksPerson({ detail }: Said): boolean {
  return (
    detail.kind === "tool" && ASKS.test(detail.name ?? "") && !detail.failed && !detail.declined
  );
}

/**
 * A request one of the rules answered: the row of the call it let through says what was done, and
 * the first of a prompt by a rule the person wrote has a step (section 9.4).
 */
export function letByRule({ detail, summaryCode }: Said): boolean {
  return detail.kind === "approval" && LET_BY_RULE.has(summaryCode?.code);
}

/**
 * An event that is never a row of the timeline, also where nothing else is: a token count, which
 * TOKENS AND COST adds up, telemetry, a request a rule answered, and the call that asked the person a
 * question. `Show all events` lists them.
 */
export function rowless(event: Said): boolean {
  return (
    event.detail.kind === "usage" ||
    event.detail.kind === "telemetry" ||
    letByRule(event) ||
    asksPerson(event)
  );
}
