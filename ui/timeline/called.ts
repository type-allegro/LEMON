// Whether anything was called in the project on screen. Before that the timeline has nothing to
// draw and no tabs (SPEC.md 8.1, `#pro-before`).
import type { Scene } from "../scene/types.ts";
import { useScene } from "../scene/use.ts";
import { useNoProject } from "../state/data.ts";

const called = (scene: Scene | null): boolean | null =>
  scene === null ? null : scene.plan !== null || scene.calls.length > 0;

/** Null until the host told of the project. In a window without a project nothing was called. */
export function useCalled(): boolean | null {
  const none = useNoProject();
  const known = useScene("waits", called);
  return none ? false : known;
}
