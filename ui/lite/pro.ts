// The way from a step to its code (docs/desktop.md 11.5). Pro takes the step from here.
import { useView } from "../state/view.ts";

export function seeInPro(_step: string): void {
  useView.getState().setMode("pro");
}
