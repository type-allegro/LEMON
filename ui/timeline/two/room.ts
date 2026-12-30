// Whether the window has room for the rows with their cards beside them (SPEC.md 8.5). Its height is
// that of the whole window, with the title bar.
import { useSyncExternalStore } from "react";

const query = "(width >= 1180px) and (height >= 860px)";

function watch(changed: () => void): () => void {
  const list = window.matchMedia(query);
  list.addEventListener("change", changed);
  return () => list.removeEventListener("change", changed);
}

export const useRoom = (): boolean =>
  useSyncExternalStore(watch, () => window.matchMedia(query).matches);
