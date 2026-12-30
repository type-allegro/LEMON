// When the window heard something last: an answer or a piece of news. The host says no time of its
// own, and while it is away the values on screen are of that moment (docs/canvas-timeline.md section
// 8), which is earlier than the one at which the window noticed that it is gone.
import { useData } from "../../state/data.ts";
import { hostReady, useShell } from "../../state/shell.ts";

let heard = Date.now();
useData.subscribe((now, before) => {
  if (now.seq !== before.seq) heard = Date.now();
});
useShell.subscribe((now, before) => {
  if (now.news !== before.news || (hostReady(now) && !hostReady(before))) heard = Date.now();
});

export const lastHeard = (): number => heard;

/** Whether the host is gone while its last values are on screen. At the start there are none yet. */
export function useAway(): boolean {
  const ready = useShell(hostReady);
  const shown = useData((data) => data.state === "ready");
  return shown && !ready;
}
