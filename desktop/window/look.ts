// The language and the brightness in use (docs/desktop.md section 10.3). Pure.
import type { AppSettings } from "../../shared/bridge.ts";

export interface Look {
  language: "en" | "ko";
  dark: boolean;
}

/** What the system says, whose language is the first one the person chose. */
export interface System {
  language: string;
  dark: boolean;
}

/** What Chromium is told; with `system` it follows the system while it runs. */
export function themeOf({ brightness, mode }: AppSettings): "system" | "light" | "dark" {
  if (brightness !== "mode") return brightness;
  return mode === "pro" ? "dark" : "light";
}

export function lookOf(settings: AppSettings, system: System): Look {
  const { language } = settings;
  const theme = themeOf(settings);
  const korean = /^ko(?![a-z])/i.test(system.language);
  return {
    language: language === "system" ? (korean ? "ko" : "en") : language,
    dark: theme === "system" ? system.dark : theme === "dark",
  };
}

/** The colour of the window before its page is drawn: `--surface-seam` of ui/base/theme.css. */
export const groundOf = (dark: boolean): string => (dark ? "#0c0d0e" : "#c9cace");
