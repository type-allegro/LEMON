// Puts the mode and the brightness on the root element, where ui/base/theme.css reads them. Both
// change in the same moment as the state, not with the next drawing of a component.
import { useShell, type Shell } from "./shell.ts";
import { useView, type View } from "./view.ts";

/** Lite is light and Pro is dark until the person chose a brightness, as in the drafts. */
export function isDark(mode: View["mode"], { settings, dark }: Shell): boolean {
  const brightness = settings?.brightness ?? "mode";
  if (brightness === "mode") return mode === "pro";
  return brightness === "system" ? dark : brightness === "dark";
}

export function startLook(): () => void {
  const put = () => {
    const { mode } = useView.getState();
    const root = document.documentElement.dataset;
    const theme = isDark(mode, useShell.getState()) ? "dark" : "light";
    // The stores change with every letter that is typed. The whole page is styled by these two.
    if (root.mode !== mode) root.mode = mode;
    if (root.theme !== theme) root.theme = theme;
  };
  put();
  const stops = [useView.subscribe(put), useShell.subscribe(put)];
  return () => stops.forEach((stop) => stop());
}
