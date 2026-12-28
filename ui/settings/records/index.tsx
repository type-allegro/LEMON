import { useEffect, useRef, useState } from "react";
import type { AppStorage } from "../../../shared/app.ts";
import { act } from "../../bridge.ts";
import { announce, Button, Dialog, ShowLoaded } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useHostReady } from "../../state/shell.ts";
import { useAbout } from "../about/about.ts";
import { Refusal, Setting } from "../Setting.tsx";
import { empty, type NotEmptied } from "./empty.ts";
import { useEmptied } from "./emptied.ts";
import { rowsOf, sizeText, type RecordRow } from "./sizes.ts";

/** What is asked about: one row, or everything. */
interface Asked {
  title: string;
  note: string;
  projects: string[];
}

const askOne = ({ name, projects }: RecordRow): Asked => ({
  title: name === null ? t("settings.data.askOthers") : t("settings.data.ask", { project: name }),
  note: t(name === null ? "settings.data.askNoteAll" : "settings.data.askNote"),
  projects,
});
const askAll = ({ projects }: AppStorage): Asked => ({
  title: t("settings.data.askAll"),
  note: t("settings.data.askNoteAll"),
  projects: projects.map(({ id }) => id),
});

const NOTHING = {};

function Storage({ onAsk }: { onAsk: (asked: Asked) => void }) {
  const storage = useLoaded("app.storage", NOTHING, {
    empty: ({ projects }) => projects.length === 0,
  });
  const projects = useData((data) => data.projects);
  const ready = useHostReady();
  return (
    <ShowLoaded of={storage} empty={t("settings.data.none")}>
      {(all) => (
        <table className="settings-table settings-sizes">
          <tbody>
            {rowsOf(all, projects).map((row) => {
              const name = row.name ?? t("settings.data.others");
              return (
                <tr key={row.id}>
                  <td>
                    {name}
                    {row.above && <small>{row.above}</small>}
                  </td>
                  <td>
                    <small>{sizeText(row.bytes)}</small>
                  </td>
                  <td>
                    <Button
                      off={!ready}
                      aria-label={t("settings.data.emptyOne", { project: name })}
                      onClick={() => onAsk(askOne(row))}
                    >
                      {t("settings.data.empty")}
                    </Button>
                  </td>
                </tr>
              );
            })}
            <tr className="settings-total">
              <td>{t("settings.data.all")}</td>
              <td>{sizeText(all.bytes)}</td>
              <td>
                <Button off={!ready} onClick={() => onAsk(askAll(all))}>
                  {t("settings.data.emptyAll")}
                </Button>
              </td>
            </tr>
          </tbody>
        </table>
      )}
    </ShowLoaded>
  );
}

function Question({
  asked,
  onClose,
  onDone,
}: {
  asked: Asked;
  onClose: () => void;
  onDone: (refused: NotEmptied[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    onDone(await empty(asked.projects));
  };
  return (
    <Dialog
      open
      question
      // Nothing is deleted by an Enter that was meant for something else.
      start="[data-start]"
      onClose={() => !busy && onClose()}
      title={asked.title}
      footer={
        <>
          <Button data-start="" off={busy} onClick={onClose}>
            {t("settings.data.keep")}
          </Button>
          <Button kind="danger" busy={busy} onClick={() => void start()}>
            {t(busy ? "settings.data.emptying" : "settings.data.empty")}
          </Button>
        </>
      }
    >
      <p>{asked.note}</p>
    </Dialog>
  );
}

export function RecordsPage() {
  const { about } = useAbout();
  const times = useEmptied((state) => state.times);
  const names = useData((data) => data.projects);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [refused, setRefused] = useState<NotEmptied[]>([]);
  const [notShown, setNotShown] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const first = useRef(times);
  useEffect(() => {
    // The rows are new, and the button that asked is gone with the old ones.
    if (times !== first.current) box.current?.focus();
  }, [times]);
  const show = async () => {
    const reply = await act({ do: "data" });
    setNotShown(reply.ok ? null : reply.error.message);
  };
  const done = (met: NotEmptied[]) => {
    setAsked(null);
    setRefused(met);
    if (met.length === 0) announce(t("settings.data.emptied"));
  };
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={t("settings.data")}
      className="settings-list"
    >
      <Setting name={t("settings.data.folder")} note={about && <code>{about.folder}</code>}>
        <Button
          aria-label={t("settings.show.of", { name: t("settings.data.folder") })}
          onClick={() => void show()}
        >
          {t("settings.data.show")}
        </Button>
      </Setting>
      <Refusal>{notShown}</Refusal>
      <Storage key={times} onAsk={setAsked} />
      <ul role="alert" className="settings-refused">
        {refused.map(({ project, message }) => (
          <li key={project}>
            <b>{names.find(({ id }) => id === project)?.name ?? t("settings.data.others")}</b>
            <span>{message}</span>
          </li>
        ))}
      </ul>
      <p className="settings-note">{t("settings.data.note")}</p>
      {asked && <Question asked={asked} onClose={() => setAsked(null)} onDone={done} />}
    </div>
  );
}
