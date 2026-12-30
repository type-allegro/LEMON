// The settings of the window (docs/desktop.md sections 10.3 and 14.4), checked value by value. Pure.
import type { AppSettings } from "../../shared/bridge.ts";
import { EDITOR_IDS } from "../open/editors.ts";

export const FIRST_SETTINGS: AppSettings = {
  setup: false,
  mode: "lite",
  // The map and the workbench are chosen in the settings (docs/canvas-timeline.md 2).
  screens: { lite: "canvas", pro: "timeline" },
  language: "system",
  brightness: "mode",
  notify: { requests: true, finished: true },
  editor: null,
  panels: {},
  project: null,
  zoom: 1,
  keptClosed: 0,
  updates: true,
  reachable: false,
};

type Fields = Record<string, unknown>;
export const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const oneOf =
  (...values: readonly unknown[]) =>
  (value: unknown) =>
    values.includes(value);
const isBoolean = (value: unknown) => typeof value === "boolean";
const isLiteScreen = oneOf("canvas", "map");
const isProScreen = oneOf("timeline", "workbench");
const isSize = (value: unknown) =>
  value === false || (typeof value === "number" && value >= 0 && value <= 10_000);
const isName = (value: unknown, most: number) =>
  typeof value === "string" && value.length > 0 && value.length <= most;
/** More panels than any version of the page has are not kept. */
const MOST_PANELS = 50;

const FITS: { readonly [K in keyof AppSettings]: (value: unknown) => boolean } = {
  setup: isBoolean,
  mode: oneOf("lite", "pro"),
  screens: (value) => isFields(value) && isLiteScreen(value.lite) && isProScreen(value.pro),
  language: oneOf("system", "en", "ko"),
  brightness: oneOf("mode", "system", "light", "dark"),
  notify: (value) => isFields(value) && isBoolean(value.requests) && isBoolean(value.finished),
  editor: oneOf(null, ...EDITOR_IDS),
  panels: (value) =>
    isFields(value) &&
    Object.keys(value).length <= MOST_PANELS &&
    Object.entries(value).every(([name, size]) => isName(name, 40) && isSize(size)),
  project: (value) => value === null || isName(value, 200),
  zoom: (value) => typeof value === "number" && value >= 0.8 && value <= 2,
  keptClosed: (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
  updates: isBoolean,
  reachable: isBoolean,
};
const NAMES = Object.keys(FITS) as (keyof AppSettings)[];

/** What a file holds. A value that does not fit is the one of the start; the others stay. */
export function settingsFrom(saved: unknown): AppSettings {
  const from = isFields(saved) ? saved : {};
  const settings: Fields = { ...FIRST_SETTINGS };
  for (const name of NAMES) if (FITS[name](from[name])) settings[name] = from[name];
  // Three members that hold values of their own: one that does not fit takes no other with it.
  if (isFields(from.notify)) {
    const { requests, finished } = from.notify;
    settings.notify = {
      requests: isBoolean(requests) ? requests : FIRST_SETTINGS.notify.requests,
      finished: isBoolean(finished) ? finished : FIRST_SETTINGS.notify.finished,
    };
  }
  if (isFields(from.screens)) {
    const { lite, pro } = from.screens;
    settings.screens = {
      lite: isLiteScreen(lite) ? lite : FIRST_SETTINGS.screens.lite,
      pro: isProScreen(pro) ? pro : FIRST_SETTINGS.screens.pro,
    };
  }
  if (isFields(from.panels))
    settings.panels = Object.fromEntries(
      Object.entries(from.panels)
        .filter(([name, size]) => isName(name, 40) && isSize(size))
        .slice(0, MOST_PANELS),
    );
  return settings as unknown as AppSettings;
}

/** Whether the page may change the settings to this: known members with values that fit. */
export const isChange = (change: unknown): change is Partial<AppSettings> =>
  isFields(change) &&
  Object.entries(change).every(
    ([name, value]) => Object.hasOwn(FITS, name) && FITS[name as keyof AppSettings](value),
  );

/** The file with the settings in it. Members this version does not know stay as they are. */
export function savedWith(saved: unknown, settings: AppSettings): Fields {
  const before = isFields(saved) ? saved : {};
  const notify = isFields(before.notify) ? before.notify : {};
  return { ...before, ...settings, notify: { ...notify, ...settings.notify } };
}
