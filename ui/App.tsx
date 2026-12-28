import { lazy, Suspense, useState, type ComponentType, type KeyboardEvent } from "react";
import { Announcer } from "./base/Announcer.tsx";
import { Dialog } from "./base/Dialog.tsx";
import { names } from "./base/names.ts";
import { TitleBar } from "./base/TitleBar.tsx";
import { Tooltips } from "./base/Tooltip.tsx";
import { Closing } from "./common/closing/index.tsx";
import { Notices } from "./common/notices/index.tsx";
import { misfitOf, Versions } from "./common/notices/Versions.tsx";
import { t } from "./l10n/index.ts";
import { useLanguage } from "./l10n/react.ts";
import { useEmptied } from "./settings/records/emptied.ts";
import { presses, useCommand } from "./state/keys.ts";
import { useShell } from "./state/shell.ts";
import { useView } from "./state/view.ts";
import "./main.css";

/**
 * A screen in a file of its own. It is read right after the start and then stands there at once: React
 * would leave the place of a `lazy` one empty for 300 ms the first time, also when its file was read.
 */
export function screen(load: () => Promise<{ default: ComponentType }>): ComponentType {
  let read: ComponentType | null = null;
  const reading = async () => {
    const file = await load();
    read = file.default;
    return file;
  };
  requestIdleCallback(() => void reading());
  const Late = lazy(reading);
  return function Screen() {
    // One of the two for as long as it stands: another one would begin anew.
    const [One] = useState<ComponentType>(() => read ?? Late);
    return <One />;
  };
}

/** What stands below the title bar, each in a folder of its own. */
const SCREENS = {
  lite: screen(() => import("./lite/index.tsx")),
  pro: screen(() => import("./pro/index.tsx")),
  setup: screen(() => import("./setup/index.tsx")),
  settings: screen(() => import("./settings/index.tsx")),
} satisfies Record<string, ComponentType>;

export type Screens = Record<keyof typeof SCREENS, ComponentType>;

const SETTINGS_KEYS = "Ctrl ,";
const closeSettings = () => useView.getState().setOver(null);

/** The keys of the window are off below a dialog (ui/state/keys.ts), so the settings hear their own. */
function closeByKeys(event: KeyboardEvent) {
  if (!presses(SETTINGS_KEYS, event.nativeEvent) || event.defaultPrevented) return;
  // A question over the settings is the topmost layer, and is answered first.
  if (!(event.target instanceof Element) || !event.target.closest(".app-settings")) return;
  event.preventDefault();
  if (!event.repeat) closeSettings();
}

/** `screens` is for the harness (tests/ui), which can put a page of its own below the bar. */
export function App({ screens = SCREENS }: { screens?: Screens }) {
  const host = useShell((shell) => shell.host.state);
  const misfit = useShell(misfitOf);
  const setup = useShell((shell) => shell.settings?.setup === false);
  const mode = useView((view) => view.mode);
  const over = useView((view) => view.over === "settings" && !setup);
  const emptied = useEmptied((state) => state.times);
  useLanguage();
  useCommand(
    "settings",
    setup
      ? null
      : { keys: SETTINGS_KEYS, on: over, run: () => useView.getState().setOver("settings") },
  );
  useCommand(
    "mode",
    setup
      ? null
      : {
          keys: "Ctrl Shift M",
          inSettings: true,
          run: () => useView.getState().setMode(mode === "lite" ? "pro" : "lite"),
        },
  );
  const Screen = screens[setup ? "setup" : mode];
  const Settings = screens.settings;
  return (
    <div className="window" data-host={host} onKeyDown={closeByKeys}>
      <TitleBar setup={setup} bare={misfit !== null} />
      <main className="app-main">
        <Notices />
        <div className="app-place">
          <div className={names("app-screen", !setup && !misfit && "app-screen-last")} inert={over}>
            {misfit ? (
              <Versions host={misfit} />
            ) : (
              <Suspense fallback={null}>
                <Screen key={emptied} />
              </Suspense>
            )}
          </div>
        </div>
      </main>
      <Dialog
        open={over}
        onClose={closeSettings}
        title={t("app.settings")}
        icon="gear"
        className="app-settings"
        start="[aria-current]"
      >
        <Suspense fallback={null}>
          <Settings />
        </Suspense>
      </Dialog>
      <Closing />
      <Announcer />
      <Tooltips />
    </div>
  );
}
