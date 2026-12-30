// Text that is not saved (docs/desktop.md section 10.3): the main process asks before the window closes
// over it. More than one place holds such text, a file of the project and a settings file of an agent
// among them, so each says how many files of its own are unsaved, and the main process hears the sum.
import { act } from "../bridge.ts";

const held = new Map<string, number>();
let sent = 0;

function tell(): void {
  let files = 0;
  for (const count of held.values()) files += count;
  if (files !== sent) void act({ do: "unsaved", files: (sent = files) });
}

/** `holder` has `files` files with text that is not saved. */
export function tellUnsaved(holder: string, files: number): void {
  held.set(holder, files);
  tell();
}

// A page that goes takes its text with it. Where there is no page, there is nothing to hear it.
globalThis.addEventListener?.("pagehide", () => {
  held.clear();
  tell();
});
