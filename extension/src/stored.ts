// What the watch loop of this computer's host brings (docs/extension.md section 5.2), for the parts
// that hold events of their own; desktop's comes by `onRemoteEvents` (remote/index.ts).
import type { JournalEvent } from "./shared/journal";

const listeners = new Set<(events: readonly JournalEvent[]) => void>();

/** Runs on every page of `journal.since`, once the state of its workspace has it. */
export function onStoredHere(listener: (events: readonly JournalEvent[]) => void): {
  dispose(): void;
} {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

export function storedHere(events: readonly JournalEvent[]): void {
  for (const listener of listeners) listener(events);
}
