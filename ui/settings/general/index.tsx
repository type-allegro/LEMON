import { useEffect, useId, useRef } from "react";
import type { AppSettings, Mode, Screens } from "../../../shared/bridge.ts";
import { Button, Checkbox, MODE_NAMES, Segmented, Select } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { changeSettings, useView } from "../../state/view.ts";
import { Refusal, Setting } from "../Setting.tsx";
import { Checks } from "./Checks.tsx";
import { useEditors } from "./editors.ts";
import { Updates } from "./Updates.tsx";
import { UNTIL_ANSWERED, useCodexWait, WAITS, type Wait } from "./wait.ts";
import "./wait.css";

/** A language is called by its own name in every language. */
const LANGUAGES = { en: "English", ko: "한국어" } as const;
const MODES = ["lite", "pro"] as const satisfies readonly Mode[];
/** The screens of each mode, the newer one first (docs/canvas-timeline.md section 2). */
const SCREENS = {
  lite: ["canvas", "map"],
  pro: ["timeline", "workbench"],
} as const satisfies { readonly [M in Mode]: readonly Screens[M][] };
/** The one that is no `Editor.id`. */
const SYSTEM = "";

const waitText = (ms: Wait): string => {
  if (ms === UNTIL_ANSWERED) return t("settings.wait.until");
  return ms < 60_000
    ? t("settings.wait.seconds", { count: ms / 1000 })
    : t("settings.wait.minutes", { count: ms / 60_000 });
};

function CodexWait() {
  const { value, refused, isConnected, isAsked, choose, use, cancel } = useCodexWait();
  const ready = useHostReady();
  const sentence = useId();
  const choices = useRef<HTMLDivElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const was = useRef(isAsked);
  useEffect(() => {
    // To the question when it comes, and back to what is chosen when it goes.
    if (was.current !== isAsked)
      (isAsked
        ? question.current
        : choices.current?.querySelector<HTMLElement>("input:checked")
      )?.focus();
    was.current = isAsked;
  }, [isAsked]);
  const why = isConnected === false ? t("settings.wait.connect") : undefined;
  const after = t(value === UNTIL_ANSWERED ? "settings.wait.stays" : "settings.wait.after");
  return (
    <>
      <Setting name={t("settings.wait")} note={why ? `${after} ${why}` : after}>
        <div ref={choices} className="wait-choices">
          <Segmented
            label={t("settings.wait")}
            value={value === null ? null : (String(value) as `${Wait}`)}
            choices={[...WAITS, UNTIL_ANSWERED].map((ms) => ({
              id: `${ms}` as const,
              text: waitText(ms),
              off: !ready || (ms === UNTIL_ANSWERED && !isConnected),
              why: ms === UNTIL_ANSWERED ? why : undefined,
            }))}
            onChoose={(ms) => choose(Number(ms) as Wait)}
          />
        </div>
        {isAsked && (
          <div
            ref={question}
            tabIndex={-1}
            role="group"
            aria-labelledby={sentence}
            className="wait-ask"
          >
            <p id={sentence}>{t("settings.wait.ask")}</p>
            <Button kind="main" off={!ready} onClick={use}>
              {t("settings.wait.use")}
            </Button>
            <Button onClick={cancel}>{t("settings.data.keep")}</Button>
          </div>
        )}
      </Setting>
      <Refusal>{refused}</Refusal>
    </>
  );
}

function ScreenChoice<M extends Mode>({ mode, screens }: { mode: M; screens: Screens }) {
  const choices: readonly Screens[Mode][] = SCREENS[mode];
  return (
    <Setting name={t(`settings.screen.${mode}`)}>
      <Segmented
        label={t(`settings.screen.${mode}`)}
        value={screens[mode] as Screens[Mode]}
        choices={choices.map((id) => ({ id, text: t(`settings.screen.${id}`) }))}
        onChoose={(id) => changeSettings({ screens: { ...screens, [mode]: id } })}
      />
    </Setting>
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
  const { screens, language, brightness, notify, editor, updates } = settings;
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
      <ScreenChoice mode="lite" screens={screens} />
      <ScreenChoice mode="pro" screens={screens} />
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
      <Checks />
      <Updates on={updates} />
    </>
  );
}
