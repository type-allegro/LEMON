// Pauses a conversation, stops it and goes on with it (docs/inside.md section 3), for the buttons of
// `Controls` and for a place that draws the one button itself.
import { useEffect, useId, useState } from "react";
import type { Call } from "../../shared/app.ts";
import { isAway, usePlace } from "../where/use.ts";
import { useAgain } from "./again.ts";
import { deedsOf, standingOf, type Deed, type Standing } from "./standing.ts";

export interface Control {
  deeds: readonly Deed[];
  standing: Standing;
  /** What was pressed last and has not shown in the conversation yet. */
  doing: Deed | null;
  /** Nothing can be pressed: its host is away, here or there, or something is on its way. */
  off: boolean;
  /** Why the host did not do it. */
  refused: string | null;
  press(deed: Deed): Promise<boolean>;
}

export function useControl(call: Call): Control {
  const standing = standingOf(call);
  const isThere = !isAway(usePlace(call.id));
  // Several places can have the same button. The reason stands where it was pressed, and only as long
  // as the conversation stands as it did.
  const here = useId();
  const { send, forget, isReady, busy, refused } = useAgain(
    `control:${here}:${call.id}:${standing}`,
  );
  useEffect(() => forget, [forget]);
  const [pressed, setPressed] = useState<{ deed: Deed; at: Standing } | null>(null);
  // What was asked for is there, or the conversation went its own way.
  if (pressed && !busy && (pressed.at !== standing || refused !== null)) setPressed(null);
  const { session, run } = call;

  /** Work in a copy is stopped and goes on with all its agents, as the workbench does it. */
  function ask(deed: Deed): Promise<boolean> {
    if (session === null) return Promise.resolve(false);
    if (deed === "pause") return send("session.pause", { session });
    if (deed === "continue") return send("session.continue", { session });
    if (deed === "stop")
      return run === null ? send("session.stop", { session }) : send("coderun.cancel", { run });
    return run === null ? send("session.resume", { session }) : send("coderun.resume", { run });
  }
  async function press(deed: Deed): Promise<boolean> {
    const isTaken = ask(deed);
    setPressed({ deed, at: standing });
    if (await isTaken) return true;
    setPressed(null);
    return false;
  }
  const doing = pressed?.deed ?? null;
  return {
    deeds: deedsOf(call),
    ...{ standing, doing, refused, press },
    off: !isReady || !isThere || busy || doing !== null || standing === "stopping",
  };
}
