// What the person decides goes to the host once (docs/desktop.md sections 7.12, 12.8 and 14.1).
// Every decision has a `change` of its own, under which the host keeps its answer: the same change
// sent twice counts once.
import { useCallback } from "react";
import { create } from "zustand";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import { askHost, type Problem } from "../bridge.ts";
import { whyNot } from "./problem.ts";
import { hostReady, useHostReady } from "./shell.ts";

/** The second press of a double click must not answer the card that came in its place. */
export const PRESS_MS = 700;

export interface Decision {
  state: "sending" | "done" | "refused";
  /** Why it was refused. */
  problem: Problem | null;
}

export const useDecisions = create<Record<string, Decision>>(() => ({}));

let pressed = Number.NEGATIVE_INFINITY;
/** Decisions whose answer was lost: what was sent, and its change. */
const lost = new Map<string, { what: string; change: string }>();

/** Each form of the parameters by itself: a method may be about one thing or another. */
type Without<P, K extends PropertyKey> = P extends unknown ? Omit<P, K> : never;
/** The methods of work started in the app call the change `command`, all others `change`. */
type WithoutChange<M extends LemonMethod> = Without<
  Params<M>,
  M extends `coderun.${string}` ? "command" : "change"
>;

/** A decision the host took, with its answer. */
export interface Taken<M extends LemonMethod> {
  answer: Result<M>;
}

/**
 * Sends a decision. `key` names what it is about, such as the request. Null when it was not sent
 * (pressed twice, no host) or was refused; `useDecisions` has the reason.
 */
export async function decide<M extends LemonMethod>(
  key: string,
  method: M,
  params: WithoutChange<M>,
): Promise<Taken<M> | null> {
  // Not the time of day: that can be set back or forward between two presses.
  if (performance.now() - pressed < PRESS_MS) return null;
  if (!hostReady() || useDecisions.getState()[key]?.state === "sending") return null;
  pressed = performance.now();

  const what = JSON.stringify([method, params]);
  const before = lost.get(key);
  const change = before?.what === what ? before.change : crypto.randomUUID();
  const put = (decision: Decision) => useDecisions.setState({ [key]: decision });
  put({ state: "sending", problem: null });
  // The host refuses a parameter it does not know, so only the right name goes with it.
  const name = method.startsWith("coderun.") ? "command" : "change";
  const reply = await askHost(method, { ...params, [name]: change } as unknown as Params<M>);
  lost.delete(key);
  if (reply.ok) {
    put({ state: "done", problem: null });
    return { answer: reply.result };
  }
  // The host may have done it before the connection broke. The same press goes out as the same change.
  if (reply.error.kind === "internal") lost.set(key, { what, change });
  put({ state: "refused", problem: reply.error });
  return null;
}

/**
 * Forgets what was decided about requests that are gone, and about parts of them (`<request>:…`).
 * `there` are the others: the ID of one can begin with that of another.
 */
export function forgetDecisions(gone: readonly string[], there: readonly string[]): void {
  const all = useDecisions.getState();
  const isOf = (key: string, ids: readonly string[]) =>
    ids.some((id) => key === id || key.startsWith(`${id}:`));
  const isGone = (key: string) => isOf(key, gone) && !isOf(key, there);
  const kept = Object.entries(all).filter(([key]) => !isGone(key));
  if (kept.length < Object.keys(all).length) useDecisions.setState(Object.fromEntries(kept), true);
  for (const key of lost.keys()) if (isGone(key)) lost.delete(key);
}

/** For a card: how its decision stands, whether its buttons are off, and how to send one. */
export function useDecision(key: string) {
  const decision = useDecisions((all) => all[key]);
  const ready = useHostReady();
  const send = useCallback(
    <M extends LemonMethod>(method: M, params: WithoutChange<M>) => decide(key, method, params),
    [key],
  );
  return {
    send,
    off: !ready || decision?.state === "done",
    busy: decision?.state === "sending",
    refused: decision?.problem ? whyNot(decision.problem) : null,
  };
}
