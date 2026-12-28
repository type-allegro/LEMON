// What changed after an earlier time (docs/desktop.md section 12.9). The files come from the recorded
// events. Their lines, and who made what a Run brought in, come from the host's sets since then.
import { memo, useMemo, useState } from "react";
import type { ChangeSet } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AgentMark,
  AgentMarks,
  Button,
  Buttons,
  Counts,
  Icon,
  None,
  PaneHead,
  tip,
  VirtualList,
} from "../../base/index.ts";
import { shortNames } from "../../common/asks/names.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useLoaded } from "../../state/loaded.ts";
import { usePast, useRecorded } from "../data/index.ts";
import { play, selectFile, showAt, usePro } from "../state.ts";
import type { ChangedFile } from "../timeline/calc/index.ts";
import { isAgent } from "./ledger.ts";
import { sumsOf } from "./since.ts";
import { useMoment, useWhen } from "./Said.tsx";

const ROW = 24;
const NOBODY: readonly ChangeSet[] = [];
const NO_FILES: ChangedFile[] = [];

/** While it runs, each moment has a list of its own. It is drawn again when a file left it. */
function useSteady(files: ChangedFile[]): ChangedFile[] {
  const [steady, setSteady] = useState(files);
  const isSame =
    steady.length === files.length && steady.every(({ event }, i) => event === files[i]!.event);
  if (!isSame) setSteady(files);
  return isSame ? steady : files;
}

/** The answer before stays until the next one is there. */
function useSets(since: number): readonly ChangeSet[] {
  const project = useRecorded((recorded) => recorded.project);
  const changed = useRecorded((recorded) => recorded.changed);
  const asked = project === null ? null : { project, since };
  const { data } = useLoaded("app.changes", asked, { changed });
  const [last, setLast] = useState(data);
  if (data !== null && data !== last) setLast(data);
  return (data ?? last)?.sets ?? NOBODY;
}

function Mark({ file, agents }: { file: ChangedFile; agents: readonly Tool[] }) {
  if (isAgent(file.who)) return <AgentMark agent={file.who} />;
  if (agents.length > 0) return <AgentMarks agents={agents} />;
  if (file.who !== "person") return <Icon name="branch" size={13} />;
  return (
    <>
      <Icon name="laptop" size={13} />
      <span className="ui-unseen">{t("pro.task.own")}</span>
    </>
  );
}

/** `since`: when the first of all their changes after the moment came. */
const Files = memo(function Files({ files, since }: { files: ChangedFile[]; since: number }) {
  useLanguage();
  const when = useWhen();
  const sets = useSets(since);
  const sums = useMemo(() => sumsOf(files, sets), [files, sets]);
  const short = useMemo(() => shortNames(files.map(({ path }) => path)), [files]);
  const chosen = usePro(({ selected }) => (selected?.kind === "file" ? selected.path : null));
  const [active, setActive] = useState(chosen);
  const at = files.findIndex(({ path }) => path === active);
  return (
    <VirtualList
      label={t("decisions.since.files")}
      className="decisions-since"
      count={files.length}
      height={ROW}
      rowKey={(i) => files[i]!.path}
      active={at < 0 ? null : at}
      onActive={(i) => setActive(files[i]!.path)}
      onOpen={(i) => selectFile(files[i]!.path)}
      row={(i) => {
        const file = files[i]!;
        const { added, removed, agents } = sums.get(file.path)!;
        return (
          <div className="decisions-since-row" {...tip(file.path)}>
            <time>{when(file.at)}</time>
            <Mark file={file} agents={agents} />
            <code>{short[i]}</code>
            <Counts added={added} removed={removed} />
          </div>
        );
      }}
    />
  );
});

export function ChangedAfter({ at }: { at: number }) {
  const past = usePast();
  const files = useSteady(past?.changed ?? NO_FILES);
  const next = past?.next ?? null;
  const playing = usePro((pro) => pro.playing);
  // Nothing is said of files while older events are still on their way.
  const isKnown = useRecorded(
    ({ state, from }) => state === "ready" && (from === null || from <= at),
  );
  const time = useMoment()(at, true);
  return (
    <>
      <PaneHead title={t("decisions.since", { time })} note={files.length || undefined} />
      {files.length > 0 && next !== null ? (
        <Files files={files} since={next} />
      ) : (
        isKnown && <None>{t("decisions.since.none")}</None>
      )}
      <div className="decisions-acts">
        <Buttons>
          <Button icon={playing ? "pause" : "play"} onClick={() => play(!playing)}>
            {t(playing ? "decisions.since.pause" : "decisions.since.play")}
          </Button>
          <Button kind="main" onClick={() => showAt(null)}>
            {t("decisions.since.now")}
          </Button>
        </Buttons>
      </div>
    </>
  );
}
