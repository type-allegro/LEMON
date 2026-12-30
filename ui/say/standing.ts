// How a conversation stands for the person, and what can be done with it then (docs/inside.md section
// 3). Both follow from what the host says of it alone.
import type { Call, Limit, Reach } from "../../shared/app.ts";
import { t, tc } from "../l10n/index.ts";

type Stands = Pick<Call, "state" | "reach" | "limit">;
type Said = Pick<Call, "session"> & Stands;

/**
 * `rests`: its turn is over. `limit`: a usage limit of its agent ended it (section 10). `paused` holds
 * from the press on, also while its last tool call ends.
 */
export type Standing = "works" | "stopping" | "paused" | "rests" | "limit" | "ended";

/** Whether its turn ended at a usage limit and it has not gone on since. */
export const isAtLimit = <T extends Pick<Call, "state" | "limit">>(
  call: T,
): call is T & { limit: Limit } => call.state === "idle" && call.limit != null;

export function standingOf(call: Stands): Standing {
  const { state, reach } = call;
  if (state === "ended") return "ended";
  if (reach.hold === "pause") return "paused";
  if (reach.hold === "stop") return "stopping";
  if (isAtLimit(call)) return "limit";
  return state === "idle" ? "rests" : "works";
}

export type Deed = "pause" | "stop" | "continue" | "goOn";

const DEEDS: Record<Exclude<Standing, "ended">, readonly Deed[]> = {
  works: ["pause", "stop"],
  // Its button says that it is on its way.
  stopping: ["stop"],
  paused: ["continue"],
  // The next message is all it waits for.
  rests: [],
  limit: [],
};

/**
 * What can be done with it now. Nothing of LEMON reaches a conversation of `by` `none` while it works,
 * but one that has ended goes on in LEMON whatever ran it before.
 */
export function deedsOf(call: Said): readonly Deed[] {
  const standing = standingOf(call);
  if (call.session === null) return [];
  if (standing === "ended") return call.reach.send === "never" ? [] : ["goOn"];
  return call.reach.by === "none" ? [] : DEEDS[standing];
}

/** What a message does now. Null where nothing takes one: no session yet, or `never`. */
export const wayOf = ({
  session,
  reach,
}: Pick<Call, "session" | "reach">): Exclude<Reach["send"], "never"> | null =>
  session === null || reach.send === "never" ? null : reach.send;

/** Why nothing takes a message, in one sentence. */
export function whyNever({ session, reach }: Pick<Call, "session" | "reach">): string {
  if (reach.why) return tc(reach.why);
  return t(session === null ? "say.unread" : "session.refused.noMessages");
}

/** A conversation that was called in a terminal, and that LEMON went on with. */
export const isInLemon = ({ origin, reach }: Pick<Call, "origin" | "reach">): boolean =>
  origin === "called" && reach.by === "lemon";
