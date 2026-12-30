// The mark of a step where it says more than its look: that an undo set it back (docs/inside.md section
// 6), and that its conversation is at a usage limit (section 10).
import type { StepState } from "../kit/StateMark.tsx";
import type { SceneStep } from "./types.ts";

export const markOf = ({
  look,
  undone,
  limit,
}: Pick<SceneStep, "look" | "undone" | "limit">): StepState =>
  undone !== null ? "undone" : limit !== null ? "limit" : look;
