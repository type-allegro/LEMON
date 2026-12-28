import type { AppSettings, Mode } from "../../../shared/bridge.ts";
import { Checkbox, MODE_NAMES, Segmented, Select } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { changeSettings, useView } from "../../state/view.ts";
import { Refusal, Setting } from "../Setting.tsx";
import { useEditors } from "./editors.ts";
import { useCodexWait, WAITS } from "./wait.ts";

/** A language is called by its own name in every language. */
const LANGUAGES = { en: "English", ko: "한국어" } as const;
const MODES = ["lite", "pro"] as const satisfies readonly Mode[];
/** The one that is no `Editor.id`. */
const SYSTEM = "";

function CodexWait() {
  const { value, choose, refused } = useCodexWait();
  const ready = useHostReady();
  return (
    <>
      <Setting name={t("settings.wait")} note={t("settings.wait.after")}>
        <Segmented
          label={t("settings.wait")}
          value={value === null ? null : (String(value) as `${typeof value}`)}
          choices={WAITS.map((ms) => ({
            id: `${ms}` as const,
            text:
              ms < 60_000
                ? t("settings.wait.seconds", { count: ms / 1000 })
                : t("settings.wait.minutes", { count: ms / 60_000 }),
            off: !ready,
          }))}
          onChoose={(ms) => void choose(Number(ms) as (typeof WAITS)[number])}
        />
      </Setting>
      <Refusal>{refused}</Refusal>
    </>
  );
}

function EditorChoice({ editor }: Pick<AppSettings, "editor">) {
  const editors = useEditors();
  const known = editors?.some(({ id }) => id === editor);
  return (
    <Setting name={t("settings.editor")}>
      <Select
        label={t("settings.editor")}
        off={editors === null}
        value={editors === null ? null : known && editor ? editor : SYSTEM}
        choices={[
          ...(editors ?? []).map(({ id, name }) => ({ id, text: name })),
          { id: SYSTEM, text: t("settings.editor.system") },
        ]}
        onChoose={(id) => changeSettings({ editor: id === SYSTEM ? null : id })}
      />
    </Setting>
  );
}

export function GeneralPage() {
  const settings = useShell((shell) => shell.settings);
  const mode = useView((view) => view.mode);
  const setMode = useView((view) => view.setMode);
  if (!settings) return null;
  const { language, brightness, notify, editor } = settings;
  return (
    <>
      <Setting name={t("app.mode")}>
        <Segmented
          label={t("app.mode")}
          value={mode}
          choices={MODES.map((id) => ({ id, text: MODE_NAMES[id] }))}
          onChoose={setMode}
        />
      </Setting>
      <Setting name={t("settings.language")}>
        <Segmented
          label={t("settings.language")}
          value={language}
          choices={[
            { id: "system", text: t("settings.system") },
            { id: "en", text: LANGUAGES.en },
            { id: "ko", text: LANGUAGES.ko },
          ]}
          onChoose={(id) => changeSettings({ language: id })}
        />
      </Setting>
      <Setting name={t("settings.brightness")}>
        <Segmented
          label={t("settings.brightness")}
          value={brightness}
          choices={[
            { id: "mode", text: t("settings.byMode") },
            { id: "system", text: t("settings.system") },
            { id: "light", text: t("settings.light") },
            { id: "dark", text: t("settings.dark") },
          ]}
          onChoose={(id) => changeSettings({ brightness: id })}
        />
      </Setting>
      <Setting name={t("settings.notify")} note={t("settings.notify.when")}>
        <div className="settings-ticks" role="group" aria-label={t("settings.notify")}>
          <Checkbox
            on={notify.requests}
            onChange={(requests) => changeSettings({ notify: { ...notify, requests } })}
          >
            {t("settings.notify.requests")}
          </Checkbox>
          <Checkbox
            on={notify.finished}
            onChange={(finished) => changeSettings({ notify: { ...notify, finished } })}
          >
            {t("settings.notify.finished")}
          </Checkbox>
        </div>
      </Setting>
      <CodexWait />
      <EditorChoice editor={editor} />
    </>
  );
}
