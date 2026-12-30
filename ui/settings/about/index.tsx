import { useEffect, useMemo, useRef, useState } from "react";
import { Button, NAME, None, TextField, VirtualList } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { useShell } from "../../state/shell.ts";
import { Refusal, Setting } from "../Setting.tsx";
import { useAbout } from "./about.ts";
import { allLicenses } from "./all.ts";
import { search, type License } from "./licenses.ts";
import { Remove, useIsRemoving } from "./Remove.tsx";

const ROW = 32;

function Text({ license, onBack }: { license: License; onBack: () => void }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => box.current?.focus(), []);
  const title = [license.name, license.version].filter(Boolean).join(" ");
  return (
    <div className="settings-licenses">
      <header>
        <Button onClick={onBack}>{t("settings.about.back")}</Button>
        <b>{title}</b>
        <small>{license.license}</small>
      </header>
      <pre ref={box} tabIndex={0} aria-label={title}>
        {license.text}
      </pre>
    </div>
  );
}

function Licenses({ programs, onBack }: { programs: string; onBack: () => void }) {
  const all = useMemo(() => allLicenses(programs), [programs]);
  const [words, setWords] = useState("");
  const [active, setActive] = useState<number | null>(null);
  const [opened, setOpened] = useState<License | null>(null);
  const found = useMemo(() => search(all, words), [all, words]);
  const box = useRef<HTMLDivElement>(null);
  const came = useRef(false);
  useEffect(() => {
    if (opened) return;
    // First the field; coming back from a text, the list where the person was.
    box.current?.querySelector<HTMLElement>(came.current ? "[role=listbox]" : "input")?.focus();
    came.current = true;
  }, [opened]);
  if (opened) return <Text license={opened} onBack={() => setOpened(null)} />;
  return (
    <div ref={box} className="settings-licenses">
      <header>
        <Button onClick={onBack}>{t("setup.back")}</Button>
        <TextField
          icon="search"
          label={t("settings.about.find")}
          value={words}
          onType={(text) => {
            setWords(text);
            setActive(null);
          }}
        />
        <small role="status">{t("settings.about.found", { count: found.length })}</small>
      </header>
      {found.length === 0 ? (
        <None>{t("settings.about.noneFound")}</None>
      ) : (
        <VirtualList
          label={t("settings.about.licenses")}
          count={found.length}
          height={ROW}
          rowKey={(index) => found[index]?.id ?? index}
          active={active}
          onActive={setActive}
          onOpen={(index) => setOpened(found[index] ?? null)}
          row={(index) => {
            const one = found[index];
            return (
              one && (
                <div className="settings-license">
                  <span>{one.name}</span>
                  <small>{one.version}</small>
                  <small>{one.license}</small>
                </div>
              )
            );
          }}
        />
      )}
    </div>
  );
}

export function AboutPage() {
  const { about, problem } = useAbout();
  const host = useShell((shell) => (shell.host.state === "ready" ? shell.host.version : null));
  const isRemoving = useIsRemoving();
  const [open, setOpen] = useState(false);
  const show = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !open) show.current?.focus();
    was.current = open;
  }, [open]);
  if (open && about) return <Licenses programs={about.licenses} onBack={() => setOpen(false)} />;
  return (
    <>
      <Setting
        name={[NAME, about?.version].filter(Boolean).join(" ")}
        note={t("settings.about.maker")}
      />
      <Setting name={t("settings.about.host")}>
        {host === null ? <span>{t("settings.about.hostAway")}</span> : <code>{host}</code>}
      </Setting>
      <Setting name={t("settings.about.licenses")} note={t("settings.about.contains")}>
        <Button
          ref={show}
          off={!about || isRemoving}
          aria-label={t("settings.show.of", { name: t("settings.about.licenses") })}
          onClick={() => setOpen(true)}
        >
          {t("settings.about.show")}
        </Button>
      </Setting>
      {about?.sandbox === false && <p className="settings-note">{t("settings.about.sandbox")}</p>}
      <Refusal>{problem && whyNot(problem)}</Refusal>
      <Remove />
    </>
  );
}
