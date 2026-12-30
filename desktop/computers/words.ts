// What the page reads of a paired computer (docs/desktop.md section 10.9): why it is not connected, and
// why a call to it is refused. No sentence names a key, a code of pairing or an address.
import type { Coded } from "../../shared/journal.ts";
import { inWords } from "../host/refusal.ts";
import { coded } from "../update/words.ts";
import type { Reason } from "./connection.ts";

/** Why a computer is `away` or `refused`. */
export function whyOf(reason: Reason, name: string): Coded {
  switch (reason) {
    case "waiting":
      return coded(
        "computer.why.waiting",
        `${name} is off or offline, or LEMON is not open there.`,
        { name },
      );
    case "address":
      return coded(
        "computer.why.address",
        "This computer does not have the address it was paired with now, or another program uses the port. Connect it to that network again, or pair again.",
      );
    case "dropped":
      return coded(
        "computer.why.dropped",
        `The connection to ${name} was lost. LEMON connects again by itself.`,
        { name },
      );
    case "late":
      return coded(
        "computer.why.late",
        `${name} did not answer in time. LEMON connects again by itself.`,
        { name },
      );
    case "key":
      return coded(
        "computer.why.key",
        `${name} did not prove the key it was paired with. If LEMON was installed again there, pair again.`,
        { name },
      );
    case "setup":
      return coded(
        "computer.why.setup",
        `The pairing with ${name} cannot be used on this computer. Pair again.`,
        { name },
      );
    case "protocol":
      return coded(
        "computer.why.protocol",
        `LEMON on ${name} and this LEMON do not work together. Update both, then open LEMON again.`,
        { name },
      );
    case "identity":
      return coded(
        "computer.why.identity",
        `Another computer answered in the place of ${name}. Pair again.`,
        { name },
      );
  }
}

export const NOT_PAIRED = coded(
  "computer.refused.unknown",
  "That computer is not paired any more.",
);
export const NO_NETWORK = coded(
  "computer.refused.network",
  "This computer is not connected to a private network. Connect it to one, then try again.",
);
export const notConnected = (name: string) =>
  coded("computer.refused.away", `${name} is not connected now.`, { name });
export const notServed = (name: string) =>
  coded("computer.refused.unsupported", `LEMON on ${name} cannot do this for another computer.`, {
    name,
  });
export const tooMany = (name: string) =>
  coded(
    "computer.refused.many",
    `Too many requests to ${name} are waiting. Try again in a moment.`,
    { name },
  );

// What an agent gets whose plan is on another computer (docs/inside.md section 9.3).

/** Nothing was sent. */
export const planAway = (name: string) =>
  coded(
    "computer.refused.planAway",
    `The plan of this project is on ${name}, which is not connected now. Nothing was stored. Go on with the work and report again later.`,
    { name },
  );
/** It was sent, and nobody knows what came of it. */
export const planUnsure = (name: string) =>
  coded(
    "computer.refused.planUnsure",
    `The plan of this project is on ${name}, which did not answer in time. The report may be stored all the same. Read the plan before you report again.`,
    { name },
  );
export const PLAN_NOWHERE = coded(
  "computer.refused.planNowhere",
  "The computer with the plan of this project is not connected now. Nothing was stored. Go on with the work and report again later.",
);

/**
 * The refusal of a call whose computer is not connected. The kind is one of this program and not of a
 * host, so it is no `HostError`.
 */
export class AwayError extends Error {
  readonly kind = "away";
  readonly code: string;
  readonly args: Coded["args"];

  constructor({ code, args, text }: Coded) {
    super(inWords(code, text, args));
    this.name = "AwayError";
    this.code = code;
    this.args = args;
  }
}
