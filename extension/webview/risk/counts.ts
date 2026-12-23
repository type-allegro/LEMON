// For tests and fixtures: the counts of a session as its host gives them (`count` of
// host/src/risk/session.rs), made from the rows of the RISK region. risk.test.tsx holds both to the
// cases of host/tests/risk/counts.json.
import type { RiskCount, RiskSignal } from "../../src/shared/session";
import { KINDS, rowsOf } from "./model";

export function countsOf(signals: readonly RiskSignal[]): RiskCount[] {
  const out = new Map<string, RiskCount>();
  for (const { head } of rowsOf(signals).sort(
    (a, b) => b.head.at - a.head.at || (a.head.id < b.head.id ? -1 : 1),
  )) {
    const key = `${head.kind}/${head.severity}`;
    const known = out.get(key);
    if (known) known.count += 1;
    else out.set(key, { kind: head.kind, severity: head.severity, count: 1, text: head.text });
  }
  const place = (risk: RiskCount) =>
    KINDS.indexOf(risk.kind) * 2 + (risk.severity === "danger" ? 0 : 1);
  return [...out.values()].sort((a, b) => place(a) - place(b));
}
