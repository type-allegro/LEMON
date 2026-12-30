import { useData } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";

/**
 * How much of the work that was started in the app runs, as the main process counts it before it
 * replaces or removes LEMON: without a host that answers there is none.
 */
export function useWorks(): number {
  const ready = useHostReady();
  const running = useData((data) => data.running);
  return ready ? running : 0;
}
