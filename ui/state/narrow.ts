// Below 760 pixels a window shows one thing at a time (docs/desktop.md sections 11.1 and 12.1).
import { useSyncExternalStore } from "react";

const query = "(width < 760px)";

function watch(changed: () => void): () => void {
  const list = window.matchMedia(query);
  list.addEventListener("change", changed);
  return () => list.removeEventListener("change", changed);
}

export const useNarrow = (): boolean =>
  useSyncExternalStore(watch, () => window.matchMedia(query).matches);
