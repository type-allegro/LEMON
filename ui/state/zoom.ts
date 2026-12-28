// The size of the interface (docs/desktop.md section 15.4). The main process sets it on the whole
// page, so nothing here or in a screen has to calculate with it.
import { changeSettings, useView } from "./view.ts";

export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

/** One step larger or smaller, or back to 100%. Returns the size that is set now. */
export function zoomBy(step: -1 | 0 | 1): number {
  const now = useView.getState().zoom;
  const next =
    step === 0
      ? 1
      : step === 1
        ? ZOOMS.find((zoom) => zoom > now)
        : ZOOMS.findLast((zoom) => zoom < now);
  if (next !== undefined && next !== now) changeSettings({ zoom: next });
  return next ?? now;
}
