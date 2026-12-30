// Sends a conversation words through the host (docs/inside.md section 3). The host hands them to the
// agent in the way `Call.reach` names; nothing goes over the clipboard.
import type { Call, Reach } from "../../shared/app.ts";
import type { Place } from "../state/far.ts";
import { isAway, usePlace } from "../where/use.ts";
import { useAgain } from "./again.ts";
import { standingOf, wayOf } from "./standing.ts";

export interface Sending {
  /** What a message does now. Null where nothing takes one: no session yet, or `never`. */
  way: Exclude<Reach["send"], "never"> | null;
  /** It is paused: words go on with it, and so does an empty message. */
  isPaused: boolean;
  /** The host is there, and so is that of the paired computer which has the conversation. */
  isReady: boolean;
  /** The paired computer that has the conversation. Null for one of this computer. */
  place: Place | null;
  busy: boolean;
  /** Why the host did not take the last one. */
  refused: string | null;
  /** True when the host took the words. */
  send(text: string): Promise<boolean>;
  /** The words that were refused are given up, and the reason with them. */
  forget(): void;
}

/** `about` keeps words of another place apart, such as those of a notice: what is said of one is not said of the other. */
export function useSend(call: Call | null, about = "say"): Sending {
  const { send: decide, isReady, ...last } = useAgain(`${about}:${call?.id}`);
  const place = usePlace(call?.id ?? null);
  const isThere = !isAway(place);
  const session = call?.session ?? null;
  const way = call && wayOf(call);
  const isPaused = call !== null && standingOf(call) === "paused";
  async function send(text: string): Promise<boolean> {
    const words = text.trim();
    if (session === null || !isThere) return false;
    if (isPaused)
      return decide("session.continue", { session, ...(words !== "" && { text: words }) });
    if (way === null || words === "") return false;
    return decide("session.send", { session, text: words });
  }
  return { way, isPaused, place, isReady: isReady && isThere, ...last, send };
}
