// What the tab of the saved answers asks the host for and what the person changes in it: a rule goes
// and comes back, a decision is written, retired and written again (docs/desktop.md 7.9 and 12.9).
import { useCallback } from "react";
import type { Decision } from "../../../shared/journal.ts";
import type { Params } from "../../../shared/host.ts";
import type { ApprovalRule } from "../../../shared/session.ts";
import { useNow } from "../../base/now.ts";
import { useLedger } from "../../pro/data/asked.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { useData } from "../../state/data.ts";
import { useDecisions } from "../../state/decide.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import type { Say } from "../changes/Toast.tsx";
import { nameFor } from "./rows.ts";

/** The least time between two questions for what the rules let pass. */
const EACH_MS = 15_000;

export function useAnswers() {
  const project = useRecorded((recorded) => recorded.project);
  // A request that is answered with `Always` makes a rule, and one that waits may be a danger.
  const requests = useData((data) =>
    data.requests
      .flatMap((one) => (one.project === project ? [`${one.id} ${one.state}`] : []))
      .join("\n"),
  );
  // What a rule lets pass is no request of the window. An agent that works tells it, and it is asked
  // for once more after the last of it.
  const last = useRecorded(({ model }) => model.events.at(-1)?.at ?? 0);
  const turn = useNow((now) => Math.min(Math.floor(now / EACH_MS), Math.floor(last / EACH_MS) + 1));
  const asked = project === null ? null : { workspace: project };
  return {
    rules: useLoaded("approval.rules", asked, { changed: requests }),
    approvals: useLoaded("approval.list", asked, { changed: `${turn} ${requests}` }),
    decisions: useLedger(),
  };
}

/** Counts what is sent from here: a rule or a decision can go and come back again and again. */
let turn = 0;

/**
 * `about` names the rule or the decision. What the host refuses is said with its reason. Null when
 * nothing was done.
 */
export function useSend(say: Say) {
  return useCallback(
    async <T>(
      about: string,
      ask: (key: string) => Promise<{ answer: T } | null>,
    ): Promise<T | null> => {
      const key = `tl:${about}:${turn}`;
      const before = useDecisions.getState()[key];
      const taken = await ask(key);
      if (taken) turn += 1;
      const now = useDecisions.getState()[key];
      // A press that was not sent leaves the refusal of the one before it.
      if (!taken && now !== before && now?.problem) say(whyNot(now.problem));
      return taken?.answer ?? null;
    },
    [say],
  );
}

/** A rule as it is saved again. The host gives it another ID: that of a removed one stays removed. */
export const savedAgain = ({ id: _, created: __, seq: ___, ...rule }: ApprovalRule) => ({ rule });

/** A decision in the words of the person. */
export const written = (workspace: string, text: string) => ({
  ...{ workspace, action: "create" as const },
  ...{ key: nameFor(text), value: text },
});

/** A retired decision is written again, now as one of the person. */
export const writtenAgain = (
  workspace: string,
  { key, value, rationale, paths }: Decision,
): Omit<Params<"journal.decide">, "change"> => ({
  ...{ workspace, action: "create", key, value },
  ...(rationale !== null && { rationale }),
  ...(paths.length > 0 && { paths }),
});
