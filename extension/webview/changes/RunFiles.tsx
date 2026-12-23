// What the Changes tab says of a Run (docs/extension.md section 13.1): one row for each file of its
// result with whose version it is, what each agent did in it, and a footer that follows the Run's
// state: nothing is applied, or discarded, twice.
import type { ReactNode } from "react";
import { MAX_REVERT_FILES, type ChangeFile, type RunFilePart } from "../../src/shared/changes";
import type { CodeRun } from "../../src/shared/coderun";
import type { ChangesState } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { plainLine } from "../../src/window/plainLine";
import type { PageProps } from "../App";
import { currentLanguage, t, tc } from "../l10n";
import { actorClass, agentName, toolLetter, toolName } from "../runs/model";
import { KindOf } from "../runs/KindOf";
import { firstLine } from "../runs/plain";
import { keep } from "../words";
import { diffHunks } from "./diff";
import { HunkLines } from "./HunkLines";
import { promptLine } from "./promptLine";

type Post = PageProps<ChangesState>["api"]["postMessage"];

const FINAL: ReadonlySet<string> = new Set([
  "approved",
  "rejected",
  "cancelling",
  "cancelled",
  "superseded",
]);

/** Whether files of the Run can still be chosen for `Apply`. */
export function runIsOpen(run: CodeRun): boolean {
  return !FINAL.has(run.state) && run.state !== "applying";
}

/** The versions of a file the Run's result does not hold. */
const gone = (file: ChangeFile): RunFilePart[] =>
  (file.run?.parts ?? []).filter((part) => part.taken === "none");
const held = (file: ChangeFile): RunFilePart[] =>
  (file.run?.parts ?? []).filter((part) => part.taken !== "none");

/** The edits of a file that are in the Run's result: those of a version that lost stand with it. */
export function heldEdits(file: ChangeFile): ChangeFile["edits"] {
  const lost = new Set(gone(file).map((part) => part.agent));
  return file.edits.filter((edit) => edit.agent === undefined || !lost.has(edit.agent));
}

/** Cut to `max` characters at the end of a word, with an ellipsis. */
export function cutAtWord(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = flat[max] === " " ? max : cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const Sep = () => <span className="ch-sep">·</span>;

const names = (run: CodeRun, parts: RunFilePart[]) =>
  parts.map((part) => agentName(run, part.agent)).join(", ");

function Agent({ part }: { part: RunFilePart }) {
  return (
    <span className="ch-run-agent">
      <span className={`ch-mark ${actorClass(part.tool)}`} aria-hidden="true">
        {toolLetter(part.tool)}
      </span>
      <span>{toolName(part.tool)}</span>
      <Sep />
      <span className="ch-muted">{t("changes.row.worktree", { letter: part.agent })}</span>
    </span>
  );
}

/** Whose version of the file the result holds: an agent's with its worktree, or the Run's own. */
export function RunWho({
  file,
  run,
  step,
  command,
}: {
  file: ChangeFile;
  run: CodeRun;
  step: string | null;
  command: string | null;
}) {
  const { merged, by } = file.run!;
  const parts = by === null ? held(file) : held(file).filter((part) => part.agent === by);
  let who: ReactNode;
  if (merged && by === null) {
    who = (
      <>
        <span className="codicon codicon-git-merge" aria-hidden="true" />
        <span>{t("changes.actor.run")}</span>
        <Sep />
        <span className="ch-gives">
          {parts.length > 1
            ? t("changes.row.runMerged", { agents: names(run, parts) })
            : parts.length === 1
              ? t("changes.row.runChanged", { agent: names(run, parts) })
              : t("changes.row.runMade")}
        </span>
      </>
    );
  } else if (file.confidence.level === "unattributed") {
    who = (
      <>
        <span className="codicon codicon-question" aria-hidden="true" />
        <span>{t("changes.actor.unattributed")}</span>
        {parts.map((part) => (
          <span key={part.agent} className="ch-muted">
            <Sep /> {t("changes.row.worktree", { letter: part.agent })}
          </span>
        ))}
      </>
    );
  } else {
    who = (
      <>
        {command ? (
          <>
            <span className="codicon codicon-terminal" aria-hidden="true" />
            <code className="ch-gives" title={command}>
              {firstLine(command)}
            </code>
            <Sep />
          </>
        ) : null}
        {parts.map((part) => (
          <Agent key={part.agent} part={part} />
        ))}
        {step && !command && parts.length === 1 ? (
          <>
            <Sep />
            <span className="ch-gives" title={step}>
              {step}
            </span>
          </>
        ) : null}
      </>
    );
  }
  return <span className="ch-who">{who}</span>;
}

/** The last line of a file's row: the version that lost, the prompt, the edits, and how sure LEMON is. */
export function RunMeta({
  file,
  run,
  confidence,
}: {
  file: ChangeFile;
  run: CodeRun;
  confidence: string;
}) {
  const lost = gone(file);
  const edits = heldEdits(file);
  const first = edits[0];
  const prompt = first?.instruction ? plainLine(first.instruction) || first.instruction : null;
  const asked = first ? promptLine(first, prompt && cutAtWord(prompt, 60)) : null;
  const reason = tc(file.confidence.reason);
  const sure = <span title={`${t("changes.row.confidenceLabel")}: ${reason}`}>{confidence}</span>;
  return (
    <span className="ch-instr">
      {lost.length > 0 ? (
        <>
          <span>{t("changes.row.runNotTaken", { agents: names(run, lost) })}</span>
          <Sep />
        </>
      ) : null}
      {first ? (
        <>
          {asked ? (
            <>
              <span className="ch-gives" title={prompt ?? undefined}>
                {asked}
              </span>
              <Sep />
            </>
          ) : null}
          <span>{t("changes.row.edits", { count: edits.length })}</span>
          <Sep />
          {sure}
        </>
      ) : (
        <span className="ch-gives" title={reason}>
          {reason}
        </span>
      )}
    </span>
  );
}

/** Whether the versions of a file stand apart, with no merged one to show: the diff has none. */
export function versionsApart(file: NonNullable<ChangesState["selected"]>): boolean {
  const run = file.run;
  return (
    run !== undefined &&
    !run.merged &&
    run.parts.length > 1 &&
    run.parts.every((part) => typeof part.headText === "string")
  );
}

/** What each agent did in the selected file, with the text of a version the result does not hold. */
export function RunParts({
  file,
  run,
}: {
  file: NonNullable<ChangesState["selected"]>;
  run: CodeRun;
}) {
  const parts = file.run?.parts ?? [];
  if (parts.length === 0 || (parts.length === 1 && parts[0]!.taken === "whole")) return null;
  const { baseText } = file;
  const merged = file.run?.merged === true;
  return (
    <ul className="ch-parts" aria-label={t("changes.part.label")}>
      {parts.map((part) => {
        // Before the merge each agent has its own version, and none of them is the file yet.
        const apart =
          part.taken === "none" || part.taken === "part" || (!merged && parts.length > 1);
        const own =
          apart && typeof part.headText === "string"
            ? diffHunks(baseText ?? "", part.headText)
            : [];
        return (
          <li key={part.agent} data-taken={part.taken}>
            <div className="ch-part-head">
              <Agent part={part} />
              <span>
                {part.added > 0 ? <span className="ch-ok">{`+${part.added}`}</span> : null}
                {part.added > 0 && part.removed > 0 ? " " : null}
                {part.removed > 0 ? <span className="ch-err">{`−${part.removed}`}</span> : null}
              </span>
              <KindOf file={part} className="ch-kind" />
              <span className={part.taken === "none" ? "ch-strong" : "ch-muted"}>
                {/* A file of one agent that is not its version was changed after the merge. */}
                {parts.length === 1 && part.taken === "merged"
                  ? t("changes.part.alone")
                  : t(`changes.part.${part.taken}`)}
              </span>
            </div>
            {own.length > 0 ? (
              <details>
                <summary>{t("changes.part.show", { agent: agentName(run, part.agent) })}</summary>
                <div className="ch-diff-box">
                  <div className="ch-lines" data-scroll="both">
                    <HunkLines hunks={own} tab="changes" />
                  </div>
                </div>
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Why nothing can be applied yet, or what applying does. */
function openNote(run: CodeRun, branch: string, left: number): string {
  if (run.stale) return t("changes.footer.runStale", { branch });
  if (!run.verify) return t("changes.footer.runNeedsVerify");
  if (run.state !== "verified" || run.verification?.passed !== true)
    return t("changes.footer.runNeedsChecks");
  return left > 0
    ? t("changes.footer.runLeftOut", { count: left })
    : t("changes.footer.runPassed", { command: run.verification.command });
}

/** What became of a Run that ended without an apply, in the words of its own page. */
const ENDED: Record<string, string> = {
  rejected: "run.footer.rejected",
  cancelling: "run.footer.cancelling",
  cancelled: "run.footer.cancelled",
  superseded: "run.footer.superseded",
};

/** The footer of a Run's Changes tab, for every state of the Run. */
export function RunFooter({
  state,
  run,
  checked,
  off,
  post,
}: {
  state: ChangesState;
  run: CodeRun;
  /** The files that are listed and checked. */
  checked: ChangeFile[];
  off: boolean;
  post: Post;
}) {
  const { host, workspace } = state;
  const branch = run.base.branch || run.base.head.slice(0, 7);
  const conflicts = run.merge.conflicts.filter((item) => !item.resolved).length;
  const open = runIsOpen(run);
  const applied = run.state === "approved";
  // A filter hides files, and only listed ones are applied: the count is over the Run's files.
  const merged = run.merge.commit !== null ? (run.merge.changes?.length ?? 0) : 0;
  const total = applied ? state.files.length : Math.max(merged, state.files.length);
  const left = total - checked.length;
  // The host applies only a verified, current Run (host/src/coderun/apply.rs); the button agrees.
  const canApply =
    run.state === "verified" &&
    !run.stale &&
    conflicts === 0 &&
    run.verification?.passed === true &&
    checked.length > 0;
  const rest = run.applied?.rest?.length ?? 0;
  const openRun = (id: string, label: string) => (
    <button
      type="button"
      className="ch-btn secondary"
      onClick={() => post({ type: "openTab", tab: "run", host, workspace, run: id })}
    >
      {label}
    </button>
  );

  let note: string;
  let buttons: ReactNode;
  if (applied) {
    const when = run.applied ? timeOfDay(run.applied.at, currentLanguage()) : "";
    // Every file is the Run itself; of a choice one revert takes this many (host/src/revert/target.rs).
    const all =
      checked.length === state.files.length && state.who === "everyone" && state.checks === "any";
    const tooMany = !all && checked.length > MAX_REVERT_FILES;
    note = tooMany
      ? t("changes.footer.tooMany", { max: MAX_REVERT_FILES })
      : rest > 0
        ? t("changes.footer.runAppliedPart", { branch, time: when, count: rest })
        : t("changes.footer.runApplied", { branch, time: when });
    buttons = (
      <button
        type="button"
        className="ch-btn primary"
        disabled={checked.length === 0 || tooMany || off}
        onClick={() =>
          post({
            type: "revertPreview",
            host,
            workspace,
            target:
              checked.length > MAX_REVERT_FILES
                ? { kind: "run", run: run.id }
                : {
                    kind: "files",
                    run: run.id,
                    paths: checked.map((file) => file.path),
                    tree: checked[0]!.tree,
                  },
          })
        }
      >
        <span className="codicon codicon-discard" aria-hidden="true" />
        <span>{t("changes.footer.revertFiles", { count: checked.length })}</span>
      </button>
    );
  } else if (!open) {
    note = t(ENDED[run.state] ?? "run.footer.applying");
    buttons =
      run.state === "superseded" && run.successor
        ? openRun(run.successor, t("run.footer.openSuccessor"))
        : openRun(run.id, t("changes.footer.openRun"));
  } else {
    note = openNote(run, branch, left);
    buttons = (
      <>
        {/* What is missing is set, pressed or settled in the Run's own tab. */}
        {run.stale || !run.verify || conflicts > 0
          ? openRun(run.id, t("changes.footer.openRun"))
          : null}
        <button
          type="button"
          className="ch-btn secondary"
          disabled={off}
          onClick={() => post({ type: "runAction", host, run: run.id, action: "reject" })}
        >
          {t("changes.footer.runDiscard")}
        </button>
        <button
          type="button"
          className="ch-btn primary"
          disabled={!canApply || off}
          onClick={() =>
            post({
              type: "runPreview",
              host,
              run: run.id,
              // Every file of the Run is the Run itself: the host lists them, however many.
              ...(left > 0 ? { files: checked.map((file) => file.path) } : {}),
            })
          }
        >
          <span className="codicon codicon-check" aria-hidden="true" />
          <span>{t("changes.footer.runApply", { branch })}</span>
        </button>
        {conflicts > 0 ? (
          <span className="ch-err">
            <span className="codicon codicon-git-merge" aria-hidden="true" />{" "}
            {keep(t("changes.footer.runConflicts", { count: conflicts }))}
          </span>
        ) : null}
      </>
    );
  }
  return (
    <footer className="ch-footer">
      <div className="ch-footer-info">
        <span className="ch-strong">
          {keep(
            open || applied
              ? t("changes.footer.selectedFiles", { selected: checked.length, count: total })
              : t("changes.footer.runFiles", { count: total }),
          )}
        </span>
        <span className="ch-muted">·</span>
        <span className="ch-muted">{keep(note)}</span>
      </div>
      <div className="ch-buttons">{buttons}</div>
    </footer>
  );
}
