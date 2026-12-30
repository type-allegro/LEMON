// Something the person has git do (docs/inside.md section 7): a decision (ui/state/decide.ts) that can
// be made again under the same name, such as the next push of a project. What came of the last one is
// kept, so a part that was hidden meanwhile shows it when it is there again.
import { useState } from "react";
import { create } from "zustand";
import type { LemonMethod, Result } from "../../shared/host.ts";
import { useDecision, useDecisions } from "../state/decide.ts";
import { useReady } from "./folder.ts";

interface Done {
  /** How often it was done under this name. */
  times: number;
  answer: unknown;
}
const useDone = create<Record<string, Done>>(() => ({}));

/** What came of a press. `unsent`: it was the second one of a double click, or there is no host. */
export type Outcome = "taken" | "refused" | "unsent";

/**
 * `name` and `method` stay the same for as long as the part is on screen. `project` is the one it is done
 * in: what is done in the folder of a paired computer waits for that one too.
 */
export function useDeed<M extends LemonMethod>(
  name: string,
  method: M,
  project: string | null = null,
) {
  const done = useDone((all) => all[name]);
  const [before] = useState(done);
  const times = done?.times ?? 0;
  // One that was refused keeps its key: when only the answer was lost, the same press counts once.
  const key = `${name}:${times}`;
  const { send, busy, refused } = useDecision(key);
  const isReady = useReady(project);
  type Asked = Parameters<typeof send<M>>[1];
  /** `then` runs before anyone hears of the answer. */
  async function press(
    params: Asked,
    then: (answer: Result<M>) => void = () => {},
  ): Promise<Outcome> {
    const was = useDecisions.getState()[key];
    const taken = await send(method, params);
    if (!taken) {
      const now = useDecisions.getState()[key];
      return now !== was && now?.state === "refused" ? "refused" : "unsent";
    }
    then(taken.answer);
    useDone.setState({ [name]: { times: times + 1, answer: taken.answer } });
    return "taken";
  }
  /** The reason of the last refusal does not count any more. */
  const forget = () => useDecisions.setState(({ [key]: _old, ...others }) => others, true);
  return {
    ...{ press, forget, busy, refused, isReady },
    /** The same reason with its code and what it is about. */
    problem: useDecisions((all) => all[key]?.problem ?? null),
    /** What the host answered to the last one it took. */
    answer: (done?.answer ?? null) as Result<M> | null,
    /** It was taken while this part was on screen. */
    isNew: done !== before,
  };
}
