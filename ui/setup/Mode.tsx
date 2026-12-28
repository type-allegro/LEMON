import { useId } from "react";
import { Button, Icon, Segmented, Word } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { isDark } from "../state/look.ts";
import { useShell } from "../state/shell.ts";
import { changeSettings, useView } from "../state/view.ts";
import { Page } from "./Page.tsx";
import { LitePicture, ProPicture } from "./picture/index.tsx";

const MODES = [
  { mode: "lite", about: "setup.mode.lite", Picture: LitePicture },
  { mode: "pro", about: "setup.mode.pro", Picture: ProPicture },
] as const;

/** Lite and Pro as they are, small. Each has its own look until the brightness is set by hand. */
function Card({ mode, about, Picture, group }: (typeof MODES)[number] & { group: string }) {
  const chosen = useView((view) => view.mode === mode);
  const setMode = useView((view) => view.setMode);
  const own = useShell((shell) => (shell.settings?.brightness ?? "mode") === "mode");
  const dark = useShell((shell) => isDark(own ? mode : useView.getState().mode, shell));
  return (
    <label className="setup-card" data-theme={dark ? "dark" : "light"}>
      <input type="radio" name={group} checked={chosen} onChange={() => setMode(mode)} />
      <span className="setup-picture" aria-hidden="true" inert>
        <Picture />
      </span>
      <span className="setup-name">
        <Word mode={mode} height={29} />
        <span>{t(about)}</span>
        <i>{chosen && <Icon name="check" weight={2.8} />}</i>
      </span>
    </label>
  );
}

type Chosen = "light" | "dark" | "system";

/** Until one is chosen by hand it shows what the mode brings. */
function Brightness() {
  const mode = useView((view) => view.mode);
  const value = useShell((shell): Chosen => {
    const brightness = shell.settings?.brightness ?? "mode";
    return brightness === "mode" ? (isDark(mode, shell) ? "dark" : "light") : brightness;
  });
  return (
    <Segmented<Chosen>
      label={t("settings.brightness")}
      value={value}
      choices={[
        { id: "light", text: t("settings.light") },
        { id: "dark", text: t("settings.dark") },
        { id: "system", text: t("settings.system") },
      ]}
      onChoose={(brightness) => changeSettings({ brightness })}
    />
  );
}

export function Mode({ arrived, onNext }: { arrived: boolean; onNext: () => void }) {
  const group = useId();
  return (
    <Page
      title={t("setup.mode.title")}
      arrived={arrived}
      left={<Brightness />}
      right={
        <Button kind="main" size="page" onClick={onNext}>
          {t("setup.next")}
        </Button>
      }
    >
      <div className="setup-cards" role="radiogroup" aria-label={t("app.mode")}>
        {MODES.map((one) => (
          <Card key={one.mode} {...one} group={group} />
        ))}
      </div>
      <p className="setup-note">{t("setup.mode.note")}</p>
    </Page>
  );
}
