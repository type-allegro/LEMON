// A decision that can be made more than once under one name (ui/state/decide.ts counts each key once):
// the messages of a conversation, or its pauses. What became of the last one is kept, so that whoever
// draws the conversation next still says why it was refused.
import { useCallback } from "react";
import { create } from "zustand";
import type { LemonMethod } from "../../shared/host.ts";
import { decide, useDecisions } from "../state/decide.ts";
import { whyNot } from "../state/problem.ts";
import { useHostReady } from "../state/shell.ts";

/** The key of the last decision by its name. */
const useLast = create<Record<string, string>>(() => ({}));
let count = 0;

/**
 * The key to decide under now. One that was refused is tried again under its own: when only the answer
 * was lost, the same words count once.
 */
function keyFor(name: string): string {
  const last = useLast.getState()[name];
  const isOver = last === undefined || useDecisions.getState()[last]?.state === "done";
  return isOver ? `${name}:${count++}` : last;
}

export function useAgain(name: string) {
  const key = useLast((last) => last[name]);
  const decision = useDecisions((all) => (key === undefined ? undefined : all[key]));
  const isReady = useHostReady();
  /** True when the host took it. */
  const send = useCallback(
    async <M extends LemonMethod>(
      method: M,
      params: Parameters<typeof decide<M>>[2],
    ): Promise<boolean> => {
      const mine = keyFor(name);
      const sending = decide(mine, method, params);
      // One that did not count, such as the second press of a double click, leaves the last one there.
      if (mine in useDecisions.getState()) useLast.setState({ [name]: mine });
      return (await sending) !== null;
    },
    [name],
  );
  /** What was refused is given up. */
  const forget = useCallback(
    () => useLast.setState(({ [name]: _gone, ...others }) => others, true),
    [name],
  );
  return {
    send,
    forget,
    isReady,
    busy: decision?.state === "sending",
    refused: decision?.problem ? whyNot(decision.problem) : null,
  };
}
