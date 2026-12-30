// The two ways to pair (docs/inside.md section 9.2): this computer shows an address and a code, or
// it takes those of another one. The main process does both, and tells the page of the offer that is
// open and of the paired computers.
import { useEffect } from "react";
import { create } from "zustand";
import type { Computer } from "../../../shared/bridge.ts";
import { act, type Problem } from "../../bridge.ts";
import { announce } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useShell } from "../../state/shell.ts";
import { missingIn, readCode } from "./code.ts";
import { pairedSince } from "./state.ts";

export interface Pairing {
  /** The paired computer whose place the new pairing takes (`Pair again`). */
  replace: Pick<Computer, "ref" | "name"> | null;
  /** `Enter a code` is open, with what was typed. */
  isEntering: boolean;
  address: string;
  code: string;
  /** What was asked and has no answer yet. Nothing else is begun meanwhile. */
  doing: "offer" | "cancel" | "join" | null;
  /** Why the last press did nothing. */
  problem: Problem | null;
  /** What was typed cannot be a code. */
  isShort: boolean;
  /** The person closed what was open. */
  isCancelled: boolean;
  /** The offer ended, and no computer had used it. */
  isEnded: boolean;
}
const NOTHING: Pairing = {
  replace: null,
  isEntering: false,
  address: "",
  code: "",
  doing: null,
  problem: null,
  isShort: false,
  isCancelled: false,
  isEnded: false,
};

/** What was begun goes on while another page of the settings is open. */
export const usePairing = create<Pairing>(() => NOTHING);
const put = (change: Partial<Pairing>) => usePairing.setState(change);
const get = usePairing.getState;

/** `replace`, for an action that has a place to take. */
const replacing = () => {
  const { replace } = get();
  return replace && { replace: replace.ref };
};

const sayPaired = ({ ref, name }: Computer) =>
  announce(t("computers.paired", { computer: name }), `computer:${ref}`);

/** `Pair again`: the same two ways, for the place of this computer. */
export const pairAgain = ({ ref, name }: Computer): void =>
  put({ ...NOTHING, replace: { ref, name } });

export async function openOffer(): Promise<void> {
  if (get().doing) return;
  put({ doing: "offer", problem: null, isCancelled: false, isEnded: false });
  const reply = await act({ do: "pairOffer", ...replacing() });
  if (reply.ok) useShell.setState({ offer: reply.result });
  put({ doing: null, problem: reply.ok ? null : reply.error });
}

export async function cancelOffer(): Promise<void> {
  if (get().doing) return;
  put({ doing: "cancel", problem: null, isCancelled: true });
  const reply = await act({ do: "pairCancel" });
  if (!reply.ok) return put({ doing: null, problem: reply.error, isCancelled: false });
  useShell.setState({ offer: null });
  put({ ...NOTHING, isCancelled: true });
}

export const enterCode = (): void =>
  put({ isEntering: true, problem: null, isCancelled: false, isEnded: false });

export const typeIn = (change: Partial<Pick<Pairing, "address" | "code">>): void =>
  put({ ...change, isShort: false });

/** `Cancel` of the open form, and of `Pair again` before a way was chosen. */
export function leave(): void {
  if (get().doing === null) put({ ...NOTHING, isCancelled: true });
}

/** Asks the computer that shows this address and this code. Answers what is missing before that. */
export function join(): ReturnType<typeof missingIn> {
  const { doing, address, code } = get();
  if (doing) return null;
  const missing = missingIn(address, code);
  put({ isShort: missing === "letters", problem: null });
  if (missing === null) void ask(address.trim(), readCode(code));
  return missing;
}

async function ask(address: string, code: string): Promise<void> {
  const replaced = get().replace?.ref;
  put({ doing: "join", isCancelled: false });
  announce(t("computers.pairing"));
  const reply = await act({ do: "pairJoin", address, code, ...replacing() });
  if (!reply.ok) return put({ doing: null, problem: reply.error });
  const joined: Computer | null = reply.result;
  put(NOTHING);
  if (!joined) return;
  sayPaired(joined);
  // The event with the new list may be here already.
  const { computers } = useShell.getState();
  if (!computers.some(({ ref }) => ref === joined.ref))
    useShell.setState({ computers: [...computers.filter(({ ref }) => ref !== replaced), joined] });
}

/** Forgets a paired computer. Answers why it is still there. */
export async function removeComputer({ ref, name }: Computer): Promise<Problem | null> {
  const reply = await act({ do: "pairRemove", ref });
  if (!reply.ok) return reply.error;
  announce(t("computers.removed", { computer: name }), `computer:${ref}`);
  useShell.setState(({ computers }) => ({ computers: computers.filter((one) => one.ref !== ref) }));
  return null;
}

/** While the page is open: hears who was paired, and that an offer ended. */
export function usePairingNews(): void {
  useEffect(() => {
    // Nothing of the last visit is left but what goes on.
    const tidy = () => {
      if (!useShell.getState().offer && get().doing === null) put(NOTHING);
    };
    tidy();
    const stop = useShell.subscribe((now, before) => {
      if (now.computers === before.computers && now.offer === before.offer) return;
      const { replace, isCancelled, doing } = get();
      const paired = pairedSince(before.computers, now.computers, replace?.ref);
      paired.forEach(sayPaired);
      if (before.offer && !now.offer && doing !== "cancel")
        put({ ...NOTHING, isCancelled, isEnded: !isCancelled && paired.length === 0 });
      else if (paired.length > 0) put({ isEnded: false });
    });
    return () => {
      stop();
      tidy();
    };
  }, []);
}
