// Which line about a newer version stands under the title bar (docs/desktop.md section 14.12). Every
// other line comes before it: those are about something the person waits for.
import type { UpdateState } from "../../../shared/bridge.ts";

export type Newer = Exclude<UpdateState, { state: "none" }>;

/** Closing the line closes it for this version. */
export const newerLine = ({ version }: Newer): string => `newer ${version}`;

/** `closed`: the IDs of the lines the person closed. One that is being installed cannot be closed. */
export function newerOf(update: UpdateState, closed: ReadonlySet<string>): Newer | null {
  if (update.state === "none") return null;
  return update.state === "working" || !closed.has(newerLine(update)) ? update : null;
}
