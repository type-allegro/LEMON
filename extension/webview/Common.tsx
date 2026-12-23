import { memo } from "react";
import type { Actor } from "../src/shared/journal";
import { ACTOR_LETTER } from "./format";

export function actorClass(actor: Actor): string {
  return "actor-" + actor;
}

/** The colored mark of an actor. The label always sits next to it, so the mark is decorative. */
export const ActorMark = memo(function ActorMark({ actor }: { actor: Actor }) {
  return (
    <span className={"mark " + actorClass(actor)} aria-hidden="true">
      {ACTOR_LETTER[actor]}
    </span>
  );
});
