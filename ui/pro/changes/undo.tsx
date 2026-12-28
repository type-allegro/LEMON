// The preview of an undo (docs/desktop.md section 12.8, docs/extension.md section 13.5): what is
// written back or deleted, whether a later change is in the way, and the ways on. Nothing is changed
// before its last button, and that happens once.
import { useEffect, useMemo, useState } from "react";
import type { RevertPreview, RevertTarget, TaskScope } from "../../../shared/changes.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AGENTS,
  AgentMark,
  announce,
  Button,
  Checkbox,
  Checks,
  Counts,
  Dialog,
  ShowLoaded,
  Table,
  type CheckRow,
} from "../../base/index.ts";
import { Told } from "../../common/asks/words.tsx";
import { compareTexts, SmallCode } from "../../common/code/index.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { useDecision } from "../../state/decide.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { taskName, useChanges, useRecorded } from "../data/index.ts";
import { closeDialog, openDialog } from "../state.ts";
import { momentText } from "../timeline/calc/index.ts";
import { By } from "./sets.tsx";

type File = RevertPreview["files"][number];
type Conflict = NonNullable<File["conflict"]>;

/** So many files are listed; what there is more is said. */
const LISTED = 200;
/** So many names stand in a sentence. */
const NAMED = 3;

const idOf = ({ tree, path }: Pick<File, "tree" | "path">) => `${tree} ${path}`;
const nameOf = ({ tree, path }: File) => (tree === "" ? path : `${tree}/${path}`);
const isAgent = (who: string): who is Tool => who in AGENTS;

/** Up to three names, and how many more. */
function named(paths: readonly string[]): string {
  const more = paths.length - NAMED;
  const first = paths.slice(0, NAMED).join(", ");
  return more > 0 ? t("undo.named", { paths: first, count: more }) : first;
}

// ---- what is written back ---------------------------------------------------------------------

/** The numbers of what the undo does: what was added goes. */
function FileCounts({ file }: { file: File }) {
  const { current, result } = file;
  const counts = useMemo(() => {
    const signs = compareTexts(current.text ?? "", result?.text ?? "").map(({ sign }) => sign);
    return {
      added: signs.filter((sign) => sign === "+").length,
      removed: signs.filter((sign) => sign === "-").length,
    };
  }, [current.text, result?.text]);
  return <Counts {...counts} />;
}

function whatOf(file: File): string {
  if (file.action === "delete") return t("undo.deletes");
  if (file.action === "recreate") return t("undo.recreates");
  return file.action === "refused" ? tc(file.why) : "";
}

function Files({ files }: { files: readonly File[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const on = files.find((file) => idOf(file) === chosen) ?? files[0];
  const more = files.length - LISTED;
  if (!on) return null;
  const { current, result } = on;
  const hasText = !on.cut && (current.text !== null || current.sha256 === null) && result !== null;
  return (
    <>
      <div className="undo-files">
        <Table
          label={t("undo.files")}
          columns={[
            {
              id: "file",
              title: "",
              cell: (file) => (
                <button
                  type="button"
                  className="undo-file"
                  aria-pressed={file === on}
                  onClick={() => setChosen(idOf(file))}
                >
                  <code>{nameOf(file)}</code>
                </button>
              ),
            },
            { id: "what", title: "", cell: whatOf },
            { id: "lines", title: "", end: true, cell: (file) => <FileCounts file={file} /> },
          ]}
          rows={files.slice(0, LISTED)}
          rowKey={idOf}
          chosen={idOf(on)}
        />
        {more > 0 && <p className="undo-more">{t("changes.files.more", { count: more })}</p>}
      </div>
      {on.conflict ? (
        <Sides conflict={on.conflict} />
      ) : hasText && (result.text !== null || on.action === "delete") ? (
        <SmallCode
          key={idOf(on)}
          label={nameOf(on)}
          before={current.text ?? ""}
          after={result.text ?? ""}
        />
      ) : (
        <p className="undo-more">{t(on.cut ? "undo.cut" : "changes.what.noText")}</p>
      )}
    </>
  );
}

// ---- a later change on the same lines ---------------------------------------------------------

function Side({ side }: { side: Conflict["left"] & { actor?: string } }) {
  const { label, lines, start, actor } = side;
  return (
    <section>
      <h3>
        {actor !== undefined && isAgent(actor) && <AgentMark agent={actor} />}
        {tc(label)}
      </h3>
      <pre tabIndex={0} aria-label={tc(label)}>
        {lines.map((line, i) => (
          <span key={i}>
            <u>{start + i}</u>
            {line}
          </span>
        ))}
      </pre>
    </section>
  );
}

/** What the change left and what is there now, with who made it and when. */
const Sides = ({ conflict: { reason, left, right } }: { conflict: Conflict }) => (
  <div className="undo-sides">
    <p>{tc(reason)}</p>
    <Side side={left} />
    <Side side={right} />
  </div>
);

function Ways({ ways, again }: { ways: RevertPreview["ways"]; again: () => void }) {
  return (
    <section className="undo-ways">
      <h3>{t("undo.ways")}</h3>
      <ul>
        {ways.map(({ target, label, effect }, i) => (
          <li key={i}>
            <Button onClick={() => (target ? openDialog({ kind: "undo", target }) : again())}>
              {tc(label)}
            </Button>
            <p>{tc(effect)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- what is known before it happens ----------------------------------------------------------

function rowsOf(preview: RevertPreview, isNew: boolean, left: readonly string[]): CheckRow[] {
  const good = t("ask.check.good");
  const note = t("ask.check.note");
  const { ok, refusal, pause, staged = [], also } = preview;
  const rows: CheckRow[] = [];
  if (left.length > 0)
    rows.push({
      id: "left",
      ok: false,
      state: t("ask.check.bad"),
      text: t("undo.left", { paths: named(left) }),
    });
  if (isNew) rows.push({ id: "new", ok: null, state: note, text: t("undo.new") });
  if (refusal)
    rows.push({ id: "refusal", ok: false, state: t("ask.check.bad"), text: tc(refusal) });
  if (ok) {
    rows.push({ id: "free", ok: true, state: good, text: t("undo.free") });
    if (!isNew) rows.push({ id: "same", ok: true, state: good, text: t("undo.same") });
  }
  if (pause) {
    const count = pause.sessions?.length ?? 1;
    rows.push({ id: "pause", ok: null, state: note, text: t("undo.pause", { count }) });
  }
  if (staged.length > 0)
    rows.push({
      id: "staged",
      ok: null,
      state: note,
      text: t("undo.staged", { paths: named(staged) }),
    });
  also.forEach(({ kind, text }, i) => {
    if (kind === "note") rows.push({ id: `note ${i}`, ok: null, state: note, text: tc(text) });
  });
  return rows;
}

/** Whose changes are undone, for the foot of the dialog: their name and when they were made. */
function About({ target, preview }: { target: RevertTarget; preview: RevertPreview | null }) {
  const scope = "scope" in target ? target.scope : undefined;
  const run = "run" in target ? target.run : undefined;
  const task = scope && "task" in scope ? (scope as TaskScope).task : null;
  const set = useChanges(({ sets }) =>
    sets.find((one) =>
      run === undefined ? one.task === task && one.run === null : one.run === run,
    ),
  );
  const key = task ?? set?.task ?? null;
  const name = useRecorded(({ model }) => (key === null ? null : taskName(model, key)));
  const title = name ?? (preview && tc(preview.title));
  if (!title) return null;
  const at = preview?.about?.at ?? set?.at ?? null;
  const agents = preview?.about?.actors.filter(isAgent) ?? set?.agents ?? [];
  return (
    <span className="undo-about">
      <By agents={agents} />
      <span>
        {title}
        {at !== null && `, ${momentText(at, currentLanguage(), Date.now())}`}
      </span>
    </span>
  );
}

// ---- the dialog -------------------------------------------------------------------------------

/** What went out last. While its answer is lost, the same is sent again and counts once. */
interface Sent {
  preview: string;
  digest: string;
}

export function UndoDialog({ id, target }: { id: string; target: RevertTarget }) {
  const project = useRecorded((recorded) => recorded.project);
  const changed = useRecorded((recorded) => recorded.changed);
  const preview = useLoaded("revert.preview", project ? { workspace: project, target } : null, {
    changed,
  });
  const { data, asking, problem } = preview;
  const { send, off, busy, refused } = useDecision(`undo:${id}`);
  const [sent, setSent] = useState<Sent | null>(null);
  /** The digest of the first preview of this dialog: with another one the files changed since. */
  const [first, setFirst] = useState<string | null>(null);
  /** The preview that was applied. */
  const [applied, setApplied] = useState<RevertPreview | null>(null);
  /** The assumptions whose box is not as the host set it. */
  const [turned, setTurned] = useState<ReadonlySet<number>>(new Set());
  const digest = data !== null && !asking && !problem ? data.digest : null;
  useEffect(() => {
    if (digest !== null) setFirst((known) => known ?? digest);
  }, [digest]);

  const count = data?.files.length ?? 0;
  const retired = data?.also.filter(({ kind }) => kind === "retire") ?? [];
  const isOn = (decision: number, checked = true) => turned.has(decision) !== checked;

  // Files that could not be written are still there to undo (extension 13.5): those are said. When
  // nothing is left, or nobody can tell, the dialog is done.
  const isLeft = applied !== null && digest !== null && data !== applied && data!.ok && count > 0;
  useEffect(() => {
    if (applied && !asking && !isLeft) closeDialog();
  }, [applied, asking, isLeft]);

  const undo = async () => {
    if (!project || !data || digest === null) return;
    const now = sent?.digest === digest ? sent : { preview: data.id, digest };
    const retire = retired.flatMap(({ decision, checked }) =>
      decision !== undefined && isOn(decision, checked) ? [decision] : [],
    );
    const isTaken = await send("revert.apply", { workspace: project, ...now, retire });
    if (isTaken) {
      announce(t("undo.done", { count }));
      setApplied(data);
    } else setSent(now === sent ? null : now);
    // What is true now: the undo, or why it was refused.
    preview.again();
  };

  const isNew = applied === null && first !== null && data !== null && data.digest !== first;
  const left = isLeft ? data!.files.map(nameOf) : [];
  return (
    <Dialog
      open
      onClose={closeDialog}
      title={t("undo.title")}
      icon="undo"
      footnote={<About target={target} preview={data} />}
      footer={
        <>
          <Button onClick={closeDialog}>{t(applied ? "parts.dialog.close" : "undo.cancel")}</Button>
          {data?.ok && !applied && count > 0 && (
            <Button
              kind="main"
              busy={busy || asking}
              off={off || digest === null}
              onClick={() => void undo()}
            >
              {t("undo.do", { count })}
            </Button>
          )}
        </>
      }
    >
      <ShowLoaded of={preview} empty={null}>
        {(now) => (
          <>
            <Files files={now.files} />
            <div className="undo-checks">
              <Checks rows={rowsOf(now, isNew, left)} />
              {retired.map(({ decision = -1, text, checked }) => (
                <Checkbox
                  key={decision}
                  on={isOn(decision, checked)}
                  off={applied !== null}
                  onChange={() =>
                    setTurned((before) => {
                      const next = new Set(before);
                      if (!next.delete(decision)) next.add(decision);
                      return next;
                    })
                  }
                >
                  <Told>{tc(text)}</Told>
                </Checkbox>
              ))}
            </div>
            {now.ways.length > 0 && <Ways ways={now.ways} again={preview.again} />}
            {(refused || problem) && (
              <p role="alert" className="dialog-refused">
                {refused ?? (problem && whyNot(problem))}
              </p>
            )}
          </>
        )}
      </ShowLoaded>
    </Dialog>
  );
}
