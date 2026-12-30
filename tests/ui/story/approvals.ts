// The requests of the reference’s story that rules and the person answered: the host tells them with
// `approval.list`, and the tab of the rules draws when each rule was used.
import type { Approval } from "../../../shared/session.ts";
import { time } from "./engine.ts";

export const PROJECT = "w-expense-cli";

const coded = (text: string) => ({ code: "", args: {}, text });

let made = 0;
/** A request at `minute` of the story, which began at 13:50. */
export function approval(minute: number, change: Partial<Approval>): Approval {
  made += 1;
  return {
    ...{ id: `approval-${made}`, session: 1, episode: null, workspace: PROJECT, host: "" },
    ...{ tool: "claude-code", kind: "command", toolName: "Bash", title: coded("npm test") },
    ...{ detail: { command: "npm test" }, risk: [], state: "approved", decision: "allow" },
    ...{ reason: null, rule: null, requested: time(minute), decided: time(minute) },
    ...{ decidedBy: "person", seq: made },
    ...change,
  } as Approval;
}

const passed = (rule: string, minutes: readonly number[]) =>
  minutes.map((minute) => approval(minute, { rule, decidedBy: "rule" }));

const DANGER = {
  risk: [
    { kind: "delete", severity: "danger", text: coded("rm -rf out") },
  ] as unknown as Approval["risk"],
};

/** The rules of the made-up host by their IDs (tests/ui/pro/host.ts), with when each was used. */
export const APPROVALS: readonly Approval[] = [
  ...passed("rule-1", [2.1, 2.9, 3.6, 4.7, 5.8, 9.4, 11, 11.4, 12.8, 13.9, 15.5, 17.3, 18.2, 19.3]),
  ...passed("rule-1", [-190, -170, -150, 21.4, 24.6, 28.1, 31.1, 34.1, 37.2, 38.3, 40]),
  ...passed("rule-2", [-200, -160, 13, 25, 33.4]),
  ...passed("rule-3", [27, 29, 30, 33, 36, 38, 39]),
  approval(-120, { ...DANGER, decided: time(-104) }),
];
