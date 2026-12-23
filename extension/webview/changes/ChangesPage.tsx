// The `Changes` editor tab (docs/extension.md sections 13.1–13.3): episode, session and Run scopes
// with provenance, confidence, verification chips, filters, inline diff and selective revert.
import { Fragment, useId, useMemo, useState, type KeyboardEvent } from "react";
import {
  MAX_REVERT_FILES,
  type ChangeEdit,
  type ChangeFile,
  type ChangeFileDetail,
  type ChangeScope,
  type PassedCheck,
  type RevertTarget,
  type Reverted,
} from "../../src/shared/changes";
import { ownLabel } from "../../src/format";
import type { EditStep } from "../../src/shared/editStep";
import type { Coded, Confidence } from "../../src/shared/journal";
import type { ChangesState, FailedCheck } from "../../src/shared/messages";
import type { PageProps } from "../App";
import { HostNotice, hostDown } from "../HostNotice";
import { timeOfDay } from "../../src/shared/time";
import { plainLine } from "../../src/window/plainLine";
import { currentLanguage, t, tc } from "../l10n";
import { radioGroupKeyDown, radioTabIndex } from "../radioGroup";
import { HostLine } from "../remote/HostLine";
import { plainCoded } from "../session/presentation";
import { KindOf } from "../runs/KindOf";
import { ButtonGroups } from "../ButtonGroups";
import { keep } from "../words";
import { diffHunks, type DiffHunk } from "./diff";
import { HunkLines } from "./HunkLines";
import { promptLine } from "./promptLine";
import {
  cutAtWord,
  heldEdits,
  RunFooter,
  runIsOpen,
  RunMeta,
  RunParts,
  RunWho,
  versionsApart,
} from "./RunFiles";
import "./changes.css";

/** What a row is about besides its text: in a Run what its result made of the file. */
const kindsOf = (file: ChangeFile) => ({ ...(file.run ?? file), status: file.status });

function fileKey(file: Pick<ChangeFile, "tree" | "path">): string {
  return file.tree ? `${file.tree}/${file.path}` : file.path;
}

function actorClass(actor: string): string {
  switch (actor) {
    case "claude-code":
      return "actor-claude-code";
    case "codex":
      return "actor-codex";
    case "cursor":
      return "actor-cursor";
    case "person":
      return "actor-person";
    case "git":
      return "actor-git";
    default:
      return "actor-other";
  }
}

/** Who wrote a change; an external tool by the label it gave itself (section 3.1). */
function actorName(actor: string, tool: string | undefined): string {
  switch (actor) {
    case "claude-code":
      return t("changes.actor.claudeCode");
    case "codex":
      return t("changes.actor.codex");
    case "cursor":
      return t("changes.actor.cursor");
    case "person":
      return t("changes.actor.person");
    case "git":
      return t("changes.actor.git");
    default:
      return ownLabel(actor, tool) ?? t("changes.actor.other");
  }
}

function actorMark(actor: string): string {
  switch (actor) {
    case "claude-code":
      return t("changes.mark.claudeCode");
    case "codex":
      return t("changes.mark.codex");
    case "cursor":
      return t("changes.mark.cursor");
    case "person":
      return t("changes.mark.person");
    case "git":
      return t("changes.mark.git");
    default:
      return t("changes.mark.other");
  }
}

function statusLetter(status: ChangeFile["status"]): string {
  switch (status) {
    case "added":
      return t("changes.status.added");
    case "deleted":
      return t("changes.status.deleted");
    case "renamed":
      return t("changes.status.renamed");
    default:
      return t("changes.status.modified");
  }
}

function statusTitle(status: ChangeFile["status"]): string {
  switch (status) {
    case "added":
      return t("changes.status.addedLabel");
    case "deleted":
      return t("changes.status.deletedLabel");
    case "renamed":
      return t("changes.status.renamedLabel");
    default:
      return t("changes.status.modifiedLabel");
  }
}

function confidenceText(confidence: Confidence): string {
  switch (confidence.level) {
    case "exact":
      return t("changes.confidenceLabel.exact");
    case "likely":
      return confidence.percent !== null
        ? t("changes.confidenceLabel.likely", { percent: confidence.percent })
        : t("changes.confidenceLabel.likelyNoPercent");
    case "command":
      return t("changes.confidenceLabel.command");
    default:
      return t("changes.confidenceLabel.unattributed");
  }
}

function checkChipClass(file: ChangeFile): string {
  if (file.verification.text.code === "changes.check.conflict") return "ch-chip err";
  switch (file.verification.now) {
    case "passed":
      return "ch-chip ok";
    case "failed":
      return "ch-chip err";
    case "stale":
      return "ch-chip warn";
    default:
      return "ch-chip";
  }
}

function checkIconClass(file: ChangeFile): string {
  if (file.verification.text.code === "changes.check.conflict") return "codicon codicon-git-merge";
  switch (file.verification.now) {
    case "passed":
      return "codicon codicon-pass";
    case "failed":
      return "codicon codicon-error";
    case "stale":
      return "codicon codicon-history";
    default:
      return "codicon codicon-circle-outline";
  }
}

function scopeKey(scope: ChangeScope): string {
  if ("episode" in scope) return `episode:${scope.episode}`;
  if ("session" in scope) return `session:${scope.session}`;
  if ("run" in scope) return `run:${scope.run}`;
  if ("since" in scope) return `since:${scope.since}`;
  if ("node" in scope) return `node:${scope.node}`;
  return `paths:${scope.paths.join(",")}`;
}

function scopeIcon(scope: ChangeScope): string {
  if ("episode" in scope) return "codicon codicon-pulse";
  if ("run" in scope) return "codicon codicon-git-merge";
  if ("session" in scope) return "codicon codicon-history";
  if ("node" in scope) return "codicon codicon-symbol-module";
  return "codicon codicon-files";
}

function scopeLabel(scope: ChangeScope, state: ChangesState): string {
  if ("episode" in scope) {
    const number =
      state.files.flatMap((f) => f.edits).find((e) => e.episode === scope.episode)?.number ??
      scope.episode;
    return t("changes.scope.episode", { number });
  }
  if ("run" in scope) {
    const number = state.run?.number ?? scope.run;
    return t("changes.scope.run", { number });
  }
  if ("session" in scope) return t("changes.scope.session");
  if ("since" in scope) return t("changes.scope.since");
  if ("node" in scope) return t("changes.scope.node");
  return t("changes.scope.paths");
}

/** `16:10–16:10` is one minute: the range of a session that lasted less than one is written once. */
function collapsedRange(range: Coded["args"][string] | undefined): Coded["args"][string] {
  if (typeof range !== "string") return range ?? "";
  const halves = range.split("–");
  return halves.length === 2 && halves[0] === halves[1] ? (halves[0] ?? range) : range;
}

/** The header sentence; a session or episode that lasted less than a minute shows its time once. */
function formatSummary(summary: Coded): string {
  if (summary.code === "changes.summary.session" && typeof summary.args["episodes"] === "number") {
    return tc({
      ...summary,
      args: {
        ...summary.args,
        range: collapsedRange(summary.args["range"]),
        episodes: t("changes.summary.episodes", { count: summary.args["episodes"] }),
      },
    });
  }
  if (summary.code === "changes.summary.episode") {
    return tc({
      ...summary,
      args: { ...summary.args, range: collapsedRange(summary.args["range"]) },
    });
  }
  return tc(summary);
}

function shortTime(at: number): string {
  return timeOfDay(at, currentLanguage());
}

function commandFromConfidence(confidence: Confidence): string | null {
  if (confidence.level !== "command") return null;
  const cmd = confidence.reason.args["command"];
  return typeof cmd === "string" && cmd.length > 0 ? cmd : null;
}

/**
 * What a revert of listed files undoes (section 13.5): every edit the tab lists for them. A scope of
 * several sessions goes with the filter, so that no edit is taken back that the tab does not list.
 */
function revertScope({ scope, who }: Pick<ChangesState, "scope" | "who">) {
  if ("episode" in scope || "session" in scope || "run" in scope) return scope;
  return who && who !== "everyone" ? { scope, who } : { scope };
}

function targetForFile(of: Pick<ChangesState, "scope" | "who">, file: ChangeFile): RevertTarget {
  return { kind: "file", ...revertScope(of), path: file.path, tree: file.tree };
}

function targetForFiles(
  of: Pick<ChangesState, "scope" | "who">,
  files: ChangeFile[],
): RevertTarget | null {
  if (files.length === 0) return null;
  const tree = files[0]?.tree ?? "";
  // One session can have worked in several checkouts: then each file is sent with its own.
  const named = severalTrees(files)
    ? { files: files.map((f) => ({ path: f.path, tree: f.tree })) }
    : { paths: files.map((f) => f.path), tree };
  return { kind: "files", ...revertScope(of), ...named };
}

function severalTrees(files: readonly Pick<ChangeFile, "tree">[]): boolean {
  return files.some((f) => f.tree !== files[0]?.tree);
}

/**
 * The checkout a file is in, where files of several are listed together (section 13.1): a Run's
 * worktree by its `letter`, another by its path, whose last folder is never cut.
 */
function TreeLabel({ tree, letter }: { tree: string; letter?: string | undefined }) {
  const name = letter ? t("changes.row.worktree", { letter }) : tree || t("changes.row.mainFolder");
  const last = letter ? -1 : name.lastIndexOf("/");
  return (
    <span className="ch-tree" title={tree || name}>
      <span className="codicon codicon-folder" aria-hidden="true" />
      <span className="ch-tree-name">
        {last > 0 ? <span className="ch-tree-dir">{name.slice(0, last)}</span> : null}
        <span>{last > 0 ? name.slice(last) : name}</span>
      </span>
    </span>
  );
}

const CONFIDENCE_ORDER = ["unattributed", "command", "likely", "exact"];

/** The lowest confidence of some edits of a file, as the host gives the file's own. */
function lowestConfidence(edits: readonly ChangeEdit[], file: ChangeFile): Confidence {
  const rank = (c: Confidence) => CONFIDENCE_ORDER.indexOf(c.level) * 1000 + (c.percent ?? 100);
  const known = edits.flatMap((e) => (e.confidence ? [e.confidence] : []));
  return (
    known.reduce<Confidence | null>(
      (low, c) => (low === null || rank(c) < rank(low) ? c : low),
      null,
    ) ?? file.confidence
  );
}

/** The edits a file has under an episode's heading: that episode's; under any other, all. */
function editsUnder(file: ChangeFile, heading: Coded): ChangeEdit[] {
  if (heading.code !== "changes.group.episode") return file.edits;
  const own = file.edits.filter((e) => e.number === heading.args["number"]);
  return own.length > 0 ? own : file.edits;
}

/** The revert that took back the last of `edits`, those a row of `file` is about; none while something
 * of them is in the file. */
function revertOf(file: ChangeFile, edits: ChangeEdit[]): Reverted | undefined {
  if (edits.length === file.edits.length || edits.some((e) => !e.reverted)) return file.reverted;
  return edits.reduce((a, b) => (b.reverted!.event > a.reverted!.event ? b : a)).reverted;
}

/** What an agent or a person wrote, as the plain words of one line (section 6.4). */
const plain = (text: string): string => plainLine(text) || text;

/** Plain words of at most `max` characters: the marks go first, so that none is cut in half. */
const plainCut = (text: string, max: number): string => {
  const words = plain(text);
  return words.length > max ? `${words.slice(0, max - 1)}…` : words;
};

/** The words of the step the host stored with an edit: LEMON's own sentence is in the person's language. */
function stepWords(step: ChangeEdit["step"] | undefined): string | null {
  if (!step) return null;
  return step.textCode ? plainCoded(step.textCode) : plain(step.text);
}

/** The command an edit was found after, as its confidence names it. */
function commandWords({ confidence }: ChangeEdit): string | null {
  if (confidence?.level !== "command") return null;
  const words = commandFromConfidence(confidence) ?? tc(confidence.reason);
  return words.length > 60 ? `${words.slice(0, 59)}…` : words;
}

/** An edit's heading: its time, and its step, else the command that made it. */
function editHeaderText(edit: ChangeEdit, index: number, showEpisode: boolean): string {
  const time = shortTime(edit.at);
  const step = stepWords(edit.step) ?? commandWords(edit);
  if (showEpisode && edit.number !== null) {
    return step
      ? t("changes.diff.editHeaderEpisodeWithStep", { number: edit.number, index, time, step })
      : t("changes.diff.editHeaderEpisode", { number: edit.number, index, time });
  }
  return step
    ? t("changes.diff.editHeaderWithStep", { index, time, step })
    : t("changes.diff.editHeader", { index, time });
}

/** `Step 2: add a limits module, then Fixed`: the plan step, then what kind of step lists the edit. */
function editStepText(found: EditStep): string {
  const text = plain(found.text);
  return found.kind
    ? t("changes.row.stepThen", {
        number: found.number,
        text,
        kind: t(`changes.stepKind.${found.kind}`),
      })
    : t("changes.row.step", { number: found.number, text });
}

function provenanceLabel(provenance: "claim" | "inference" | "fact"): string {
  switch (provenance) {
    case "claim":
      return t("changes.diff.provenance.claim");
    case "inference":
      return t("changes.diff.provenance.inference");
    default:
      return t("changes.diff.provenance.fact");
  }
}

/**
 * The checks that failed after the selected file's last change, under its diff (section 13.1): the
 * command and its exit code as a `Fact`, and the end of its output.
 */
function FailedChecks({ checks }: { checks: FailedCheck[] }) {
  if (checks.length === 0) return null;
  return (
    <div className="ch-checks">
      {checks.map((check) => (
        <section key={check.command} className="ch-check-fail" aria-label={check.command}>
          <p className="ch-check-head">
            <span className="codicon codicon-error ch-err" aria-hidden="true" />
            <span className="ch-strong">
              {check.exitCode === null
                ? t("changes.diff.checkFailed", { command: check.command })
                : t("changes.diff.checkFailedExit", {
                    command: check.command,
                    code: check.exitCode,
                  })}
            </span>
            <span className="ch-src">
              <span className="codicon codicon-check" aria-hidden="true" />
              <span>{t("changes.diff.provenance.fact")}</span>
            </span>
          </p>
          {check.output ? <pre className="ch-check-output">{check.output}</pre> : null}
        </section>
      ))}
    </div>
  );
}

/** The lines of a diff: number, sign and text, with a head before each of several places. */
function DiffLines({ hunks }: { hunks: DiffHunk[] }) {
  return (
    <div className="ch-lines" data-scroll="both">
      <HunkLines hunks={hunks} tab="changes" />
    </div>
  );
}

/** What a revert took back: every revert LEMON makes is the person's. */
function RevertedMark({ text }: { text: string }) {
  return (
    <span className="ch-reverted">
      <span className="codicon codicon-discard" aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
}

/** How many edits of a file are open; the older ones are behind one button. */
const OPEN_EDITS = 3;

/**
 * The edits of the selected file (section 13.1), each as a block with its own diff: what `Revert this
 * edit` takes away. An older host sends no diff of an edit: then the headings stand over the combined
 * diff of the scope. So they do for a file of a Run: what is applied is the merged result, which can
 * differ from what the edits did.
 */
function EditBlocks({
  file,
  showEpisode,
  off,
  onRevert,
  run,
}: {
  file: ChangeFileDetail;
  showEpisode: boolean;
  off: boolean;
  onRevert: (event: number) => void;
  /** A Run's file: the edits its result holds, and whether none of them can be taken back alone. */
  run?: { edits: ChangeEdit[]; fixed: boolean };
}) {
  const [all, setAll] = useState(false);
  const { baseText, headText, status } = file;
  const edits = run?.edits ?? file.edits;
  const own = !run && edits.length > 0 && edits.every((e) => e.diff !== undefined);
  const revertable = (edit: ChangeEdit) => edit.revertable === true && !run?.fixed;
  const noText =
    (baseText === null && status !== "added") || (headText === null && status !== "deleted");
  // Nobody can say what the file was before its first edit here: a diff would call all of it new.
  const unrecorded = !run && file.base === null && status !== "added";
  const why = (first: boolean) =>
    t(unrecorded && first ? "changes.revertable.noVersion" : "changes.diff.binaryOrLarge");
  const combined = useMemo(
    () => (own || noText ? [] : diffHunks(baseText ?? "", headText ?? "")),
    [own, noText, baseText, headText],
  );
  const older = own ? Math.max(0, edits.length - OPEN_EDITS) : 0;
  const from = all ? 0 : older;

  return (
    <div className="ch-diff-box">
      {file.assumedHead ? <p className="ch-note">{t("changes.assumedHead")}</p> : null}
      {older > 0 ? (
        <button
          type="button"
          className="ch-older"
          aria-expanded={all}
          onClick={() => setAll((was) => !was)}
        >
          <span
            className={`codicon codicon-chevron-${all ? "down" : "right"}`}
            aria-hidden="true"
          />
          <span>
            {t(all ? "changes.diff.hideOlder" : "changes.diff.showOlder", { count: older })}
          </span>
        </button>
      ) : null}
      {edits.slice(from).map((edit, i) => (
        <div key={edit.event} className="ch-edit">
          <div className="ch-hunk">
            <span className="ch-hunk-who">
              <span className="ch-hunk-mark" aria-hidden="true">
                <span className={`ch-mark ${actorClass(edit.actor)}`}>{actorMark(edit.actor)}</span>
              </span>
              <span>{keep(editHeaderText(edit, from + i + 1, showEpisode))}</span>
            </span>
            {edit.agent ? <span>{t("changes.row.worktree", { letter: edit.agent })}</span> : null}
            {edit.step ? (
              <span className={`ch-src ${edit.step.provenance}`}>
                {provenanceLabel(edit.step.provenance)}
              </span>
            ) : null}
            <span
              className="ch-hunk-actions"
              title={edit.revertable === true || run?.fixed ? undefined : tc(edit.revertable)}
            >
              {edit.reverted ? (
                <RevertedMark text={t("changes.diff.reverted", { at: edit.reverted.at })} />
              ) : revertable(edit) ? (
                <button
                  type="button"
                  className="link"
                  disabled={off}
                  onClick={() => onRevert(edit.event)}
                >
                  {t("changes.diff.revertEdit")}
                </button>
              ) : null}
            </span>
          </div>
          {!own ? null : !edit.diff ? (
            <p className="ch-note">{why(from + i === 0)}</p>
          ) : (
            <>
              {edit.diff.hunks.length > 0 ? (
                <DiffLines hunks={edit.diff.hunks} />
              ) : edit.diff.more === 0 ? (
                <p className="ch-note">{t("changes.diff.noChanges")}</p>
              ) : null}
              {edit.diff.more > 0 ? (
                <p className="ch-note">{t("changes.diff.more", { count: edit.diff.more })}</p>
              ) : null}
            </>
          )}
        </div>
      ))}
      {own ? null : run && versionsApart(file) ? (
        <p className="ch-note">{t("changes.diff.runApart")}</p>
      ) : noText ? (
        <p className="ch-note">{why(true)}</p>
      ) : combined.length === 0 ? (
        <p className="ch-note">{t("changes.diff.noChanges")}</p>
      ) : (
        <DiffLines hunks={combined} />
      )}
    </div>
  );
}

function passedText(check: PassedCheck): string {
  const { command, passed, total } = check;
  return passed !== null && total !== null
    ? t("changes.diff.checkPassedCount", { command, passed, total })
    : t("changes.diff.checkPassed", { command });
}

/**
 * A scope with no changed file (section 6.10): what is not there and why, and the one action that
 * moves on, in the middle of the page in place of the list, the detail and the footer. A filter
 * that matches nothing resets the filters; a session scope opens the session, which shows what it
 * did instead; any other scope opens the Project Map.
 */
function EmptyScope({
  state,
  filtered,
  post,
}: {
  state: ChangesState;
  filtered: boolean;
  post: PageProps<ChangesState>["api"]["postMessage"];
}) {
  const heading = useId();
  const scope = state.scope;
  const title = filtered
    ? t("changes.list.empty")
    : "session" in scope
      ? t("changes.empty.session")
      : "episode" in scope
        ? t("changes.empty.episode")
        : "run" in scope
          ? t("changes.empty.run", { number: state.run?.number ?? scope.run })
          : t("changes.list.emptyNone");
  const filters = () =>
    post({
      type: "changes",
      host: state.host,
      workspace: state.workspace,
      scope,
      who: "everyone",
      checks: "any",
    });
  const open = () => {
    if ("session" in scope) post({ type: "select", host: state.host, session: scope.session });
    else post({ type: "openTab", tab: "map", host: state.host, workspace: state.workspace });
  };
  return (
    <div className="ch-body ch-body-empty" data-scroll>
      <section
        className="ch-empty-state"
        aria-labelledby={heading}
        data-empty={filtered ? "filtered" : "scope"}
      >
        <span className="codicon codicon-history ch-empty-icon" aria-hidden="true" />
        <h2 id={heading}>{title}</h2>
        <p>{t(filtered ? "changes.empty.filteredWhy" : "changes.empty.why")}</p>
        <button type="button" className="ch-btn secondary" onClick={filtered ? filters : open}>
          {filtered
            ? t("changes.list.emptyAction")
            : "session" in scope
              ? t("changes.empty.openSession")
              : t("changes.list.emptyNoneAction")}
        </button>
      </section>
    </div>
  );
}

export function ChangesPage({ state, api }: PageProps<ChangesState>) {
  const filesByKey = useMemo(() => {
    const map = new Map<string, ChangeFile>();
    for (const f of state.files) map.set(fileKey(f), f);
    return map;
  }, [state.files]);

  const checkedSet = useMemo(() => new Set(state.checked), [state.checked]);
  const selectedKey = state.selected ? fileKey(state.selected) : null;
  const isSession = "session" in state.scope;
  const isEpisode = "episode" in state.scope;
  const isRun = "run" in state.scope;
  /** The scope lists the files nobody reported a change of too: no revert of it touches them. */
  const listsOutside = isSession || "since" in state.scope;
  const summaryActor = state.summaryActor ?? state.files[0]?.edits[0]?.actor;

  const ofTrees = severalTrees(state.files);
  /** The letter of the Run's agent that made an edit: its worktree has the same (section 14). */
  const letterOf = (edit: ChangeEdit | undefined) =>
    isRun ? state.run?.agents.find((a) => a.session === edit?.session)?.letter : undefined;

  const outsidePaths = useMemo(
    () => state.files.filter((f) => f.confidence.level === "unattributed").map(fileKey),
    [state.files],
  );

  const postChanges = (patch: {
    scope?: ChangeScope;
    who?: string;
    checks?: string;
    file?: string;
    checked?: string[];
  }) => {
    api.postMessage({
      type: "changes",
      host: state.host,
      workspace: state.workspace,
      scope: patch.scope ?? state.scope,
      who: patch.who ?? state.who,
      checks: patch.checks ?? state.checks,
      ...(patch.file !== undefined ? { file: patch.file } : {}),
      ...(patch.checked !== undefined ? { checked: patch.checked } : {}),
    });
  };

  const toggleChecked = (file: ChangeFile) => {
    const key = fileKey(file);
    const next = checkedSet.has(key)
      ? state.checked.filter((k) => k !== key)
      : [...state.checked, key];
    postChanges({ ...(selectedKey ? { file: selectedKey } : {}), checked: next });
  };

  const selectFile = (file: ChangeFile) => {
    postChanges({ file: fileKey(file), checked: state.checked });
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (state.files.length === 0) return;
    event.preventDefault();
    const current = state.files.findIndex((f) => fileKey(f) === selectedKey);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIdx = current < 0 ? 0 : (current + delta + state.files.length) % state.files.length;
    const target = state.files[nextIdx];
    if (target) selectFile(target);
  };

  const run = isRun ? state.run : null;
  // The files of a Run that is not applied are chosen for `Apply`, all others for `Revert`.
  const unapplied = run !== null && !run.applied;
  const checkable = (file: ChangeFile) =>
    unapplied
      ? runIsOpen(run)
      : file.revertable === true && !(listsOutside && file.confidence.level === "unattributed");
  const checkedFiles = state.files.filter(
    (f) => checkedSet.has(fileKey(f)) && (unapplied ? checkable(f) : f.revertable === true),
  );
  // The changes a session's list shows: a file stands once under each episode that changed it.
  const rows =
    state.groups.length > 0
      ? state.groups.flatMap((g) =>
          g.files.flatMap((key) => {
            const file = filesByKey.get(key);
            return file ? [{ file, edits: editsUnder(file, g.title) }] : [];
          }),
        )
      : state.files.map((file) => ({ file, edits: file.edits }));
  /** The files and the rows something of the scope's changes is in; the others a revert took back. */
  const inPlace = state.files.filter((f) => !f.reverted).length;
  const rowsInPlace = rows.filter(({ file, edits }) => !revertOf(file, edits));
  const reverted = state.files.length - inPlace;
  const checkedKeys = new Set(checkedFiles.map(fileKey));
  const checkedRows = rowsInPlace.filter(({ file }) => checkedKeys.has(fileKey(file))).length;
  // One revert takes this many named files (host/src/revert/target.rs); more is said, not cut.
  const tooMany = !isRun && checkedFiles.length > MAX_REVERT_FILES;

  /** `edits`: the ones the row is about, those of one episode under that episode's heading. */
  const renderRow = (file: ChangeFile, rowId: string, edits = file.edits) => {
    const part = edits.length < file.edits.length;
    // What is taken back of the edits the row is about: all of them, or some.
    const back = edits.filter((e) => e.reverted);
    const gone = revertOf(file, edits);
    const count = (of: "added" | "removed") =>
      part ? edits.reduce((n, e) => n + (e.reverted ? 0 : e[of]), 0) : file[of];
    const [added, removed] = [count("added"), count("removed")];
    const confidence = part ? lowestConfidence(edits, file) : file.confidence;
    const key = fileKey(file);
    const isSel = selectedKey === key;
    const isChecked = checkedSet.has(key);
    const unattributed = file.confidence.level === "unattributed";
    const firstEdit = edits[0];
    const lastEdit = edits[edits.length - 1];
    const writer = lastEdit ?? firstEdit;
    const actor = writer?.actor ?? "other";
    const command = commandFromConfidence(confidence);
    const canCheck = checkable(file);
    const instr = firstEdit?.instruction ?? null;
    // Inside one episode the page's heading has the words of the prompt.
    const askedWords = instr && !isEpisode ? instr : null;
    const asked = firstEdit ? promptLine(firstEdit, askedWords && plainCut(askedWords, 48)) : null;
    // Why the file changed: the step of the agent's plan it belongs to, else the prompt of the
    // turn. Inside one episode every file has the same prompt, and under an episode's heading in a
    // session so does the heading: there only a step says more.
    const found = (lastEdit ?? firstEdit) && state.editSteps?.[(lastEdit ?? firstEdit)!.event];
    const stepText =
      (found ? editStepText(found) : null) ??
      stepWords(lastEdit?.step) ??
      stepWords(firstEdit?.step) ??
      (isEpisode || isSession || !instr ? null : plainCut(instr, 60));
    const letter = letterOf(lastEdit ?? firstEdit);
    // The line above it says a Run's worktree already.
    const ofTree = ofTrees && !letter;
    const ofRun = run !== null && file.run !== undefined;
    const epNum = lastEdit?.number ?? firstEdit?.number ?? null;
    // The step of the newest edit the Run's result holds; its prompt stands in the line below.
    const heldEdit = ofRun ? heldEdits(file).at(-1) : undefined;
    const heldStep = heldEdit && state.editSteps?.[heldEdit.event];
    const runStep = heldStep ? editStepText(heldStep) : (heldEdit?.step?.text ?? null);
    return (
      <li key={rowId} className={`ch-row${isSel ? " sel" : ""}${gone ? " ch-gone" : ""}`}>
        <input
          type="checkbox"
          className="ch-check"
          checked={isChecked && !gone}
          disabled={!canCheck || gone !== undefined}
          aria-label={t(unapplied ? "changes.list.selectApply" : "changes.list.selectFile", {
            path: ofTrees ? key : file.path,
          })}
          onChange={() => toggleChecked(file)}
        />
        <button
          type="button"
          className="ch-row-btn"
          aria-current={isSel ? "true" : undefined}
          onClick={() => selectFile(file)}
        >
          <span className="ch-top">
            <span className={`ch-fst ch-fst-${file.status}`} title={statusTitle(file.status)}>
              {statusLetter(file.status)}
            </span>
            <span className="mono ch-path" title={ofTrees ? key : file.path}>
              {file.path}
            </span>
            <span className="ch-pm">
              {added > 0 ? <span className="ch-ok">{`+${added}`}</span> : null}
              {added > 0 && removed > 0 ? " " : null}
              {removed > 0 ? <span className="ch-err">{`−${removed}`}</span> : null}
              <KindOf file={kindsOf(file)} className="ch-kind" spaced={added > 0 || removed > 0} />
            </span>
            <span className={checkChipClass(file)}>
              <span className={checkIconClass(file)} aria-hidden="true" />
              <span>{keep(tc(file.verification.text))}</span>
            </span>
          </span>

          {ofRun ? (
            <>
              <RunWho file={file} run={run} step={runStep} command={command} />
              <RunMeta file={file} run={run} confidence={confidenceText(file.confidence)} />
            </>
          ) : null}
          {ofRun ? null : (
            <span className={`ch-who${unattributed ? " ch-unattributed" : ""}`}>
              {unattributed ? (
                <>
                  <span className="codicon codicon-question" aria-hidden="true" />
                  <span
                    title={`${t("changes.row.confidenceLabel")}: ${tc(file.confidence.reason)}`}
                  >
                    {t("changes.actor.unattributed")}
                  </span>
                  <span className="ch-sep">·</span>
                  <span className="ch-muted">{t("changes.row.unattributedMeta")}</span>
                </>
              ) : command ? (
                <>
                  <span className="codicon codicon-terminal" aria-hidden="true" />
                  <code className="ch-gives" title={command}>
                    {command}
                  </code>
                  <span className="ch-sep">·</span>
                  <span>{actorName(actor, writer?.tool)}</span>
                </>
              ) : (
                <>
                  <span className={`ch-mark ${actorClass(actor)}`} aria-hidden="true">
                    {actorMark(actor)}
                  </span>
                  <span>{actorName(actor, writer?.tool)}</span>
                  {letter ? (
                    <>
                      <span className="ch-sep">·</span>
                      <span className="ch-muted">{t("changes.row.worktree", { letter })}</span>
                    </>
                  ) : null}
                  {stepText ? (
                    <>
                      <span className="ch-sep">·</span>
                      <span className="ch-gives" title={stepText}>
                        {stepText}
                      </span>
                    </>
                  ) : null}
                </>
              )}
            </span>
          )}

          {gone ? (
            <span className="ch-instr">
              <RevertedMark text={t("changes.row.reverted", { at: gone.at })} />
            </span>
          ) : null}

          {!ofRun && (!unattributed || ofTree) ? (
            <span className="ch-instr">
              {[
                ofTree ? <TreeLabel tree={file.tree} /> : null,
                unattributed ? null : isSession && epNum !== null ? (
                  <span>{t("changes.row.episode", { number: epNum })}</span>
                ) : asked ? (
                  <span
                    className={askedWords ? "ch-gives" : undefined}
                    title={askedWords ? plain(askedWords) : undefined}
                  >
                    {asked}
                  </span>
                ) : null,
                edits.length > 0 ? (
                  <span>
                    {t("changes.row.edits", { count: edits.length })}
                    {!gone && back.length > 0
                      ? `, ${t("changes.row.someReverted", { count: back.length })}`
                      : null}
                  </span>
                ) : null,
                unattributed ? null : (
                  <span title={`${t("changes.row.confidenceLabel")}: ${tc(confidence.reason)}`}>
                    {confidenceText(confidence)}
                  </span>
                ),
              ]
                .filter((part) => part !== null)
                .map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 ? <span className="ch-sep">·</span> : null}
                    {part}
                  </Fragment>
                ))}
            </span>
          ) : null}
        </button>
      </li>
    );
  };

  const selected: ChangeFileDetail | null = state.selected;
  // A scope with no file is one empty state in place of the list, the detail and the footer: a
  // filter that matches nothing offers to reset it, a scope with nothing offers the way on.
  const empty = state.files.length === 0;
  const filtered = state.who !== "everyone" || state.checks !== "any";
  /** Every file of the scope was reverted; a filter can hide one that was not. */
  const nothingLeft = !filtered && !empty && inPlace === 0;
  // A file nobody is known to have changed has no edit to undo.
  const selectedFileTarget =
    selected && (isRun || selected.edits.length > 0) ? targetForFile(state, selected) : null;
  // In a Run that is not applied nothing is in the folder yet: there is nothing to revert, and an
  // edit a merged result was made from is changed in the Run, not in its worktree.
  const selectedOfRun = run !== null && selected?.run !== undefined;
  const editsAreFixed = unapplied && (!runIsOpen(run) || selected?.run?.merged === true);
  const selectedEdits = selected ? (selectedOfRun ? heldEdits(selected) : selected.edits) : [];
  const selectedPrompt = plain(selectedEdits[0]?.instruction?.trim() ?? "");
  // Desktop's link is down: what was loaded stays, its writes are off (section 15.4).
  const off = state.linkDown === true || hostDown(state.reach);

  const header = (
    <header className="ch-head">
      <div className="ch-title-row">
        <h1>{t("changes.title")}</h1>
        <div
          className="ch-seg"
          role="radiogroup"
          aria-label={t("changes.scope.aria")}
          onKeyDown={radioGroupKeyDown}
        >
          {state.scopes.map((s, index) => {
            const key = scopeKey(s);
            const active = key === scopeKey(state.scope);
            const anyActive = state.scopes.some((o) => scopeKey(o) === scopeKey(state.scope));
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={radioTabIndex(active, anyActive, index === 0)}
                className={`ch-seg-btn${active ? " on" : ""}`}
                onClick={() => postChanges({ scope: s })}
              >
                <span className={scopeIcon(s)} aria-hidden="true" />
                <span>{scopeLabel(s, state)}</span>
              </button>
            );
          })}
        </div>
        <div className="ch-filters">
          <select
            className="ch-select"
            aria-label={t("changes.filter.who")}
            value={state.who || "everyone"}
            onChange={(e) => postChanges({ who: e.target.value })}
          >
            <option value="everyone">
              {t("changes.filter.whoLabel", { value: t("changes.filter.who.everyone") })}
            </option>
            <option value="claude-code">
              {t("changes.filter.whoLabel", { value: t("changes.filter.who.claudeCode") })}
            </option>
            <option value="codex">
              {t("changes.filter.whoLabel", { value: t("changes.filter.who.codex") })}
            </option>
            <option value="cursor">
              {t("changes.filter.whoLabel", { value: t("changes.filter.who.cursor") })}
            </option>
            <option value="you">
              {t("changes.filter.whoLabel", { value: t("changes.filter.who.you") })}
            </option>
          </select>
          <select
            className="ch-select"
            aria-label={t("changes.filter.checks")}
            value={state.checks || "any"}
            onChange={(e) => postChanges({ checks: e.target.value })}
          >
            <option value="any">
              {t("changes.filter.checksLabel", { value: t("changes.filter.checks.any") })}
            </option>
            <option value="passed">
              {t("changes.filter.checksLabel", { value: t("changes.filter.checks.passed") })}
            </option>
            <option value="failed">
              {t("changes.filter.checksLabel", { value: t("changes.filter.checks.failed") })}
            </option>
            <option value="notChecked">
              {t("changes.filter.checksLabel", { value: t("changes.filter.checks.notChecked") })}
            </option>
          </select>
        </div>
      </div>
      <p className="ch-summary">
        {isRun ? (
          <span className="codicon codicon-git-merge" aria-hidden="true" />
        ) : summaryActor ? (
          <span className={`ch-mark ${actorClass(summaryActor)}`} aria-hidden="true">
            {actorMark(summaryActor)}
          </span>
        ) : null}
        <span>
          {keep(
            reverted > 0
              ? `${formatSummary(state.summary)} · ${t("changes.summary.reverted", { count: reverted })}`
              : formatSummary(state.summary),
          )}
        </span>
      </p>
      <HostLine host={state.host} down={off} />
    </header>
  );

  if (empty) {
    return (
      <div className="ch-root">
        <HostNotice reach={state.reach} now={state.now} post={api.postMessage} />
        {header}
        <EmptyScope state={state} filtered={filtered} post={api.postMessage} />
      </div>
    );
  }

  return (
    <div className="ch-root">
      <HostNotice reach={state.reach} now={state.now} post={api.postMessage} />
      {header}

      <div className="ch-body">
        <section className="ch-list" aria-label={t("changes.list.aria")}>
          <div className="ch-cols">
            <span>{t("changes.list.colFile")}</span>
            <span>{t("changes.list.colChecks")}</span>
          </div>
          <ul className="ch-rows" data-scroll onKeyDown={onListKeyDown}>
            {state.groups.length > 0
              ? state.groups.flatMap((group, gIdx) => {
                  const isOutside = group.title.code === "changes.group.notFromSession";
                  const items = group.files
                    .map((p) => filesByKey.get(p))
                    .filter((f): f is ChangeFile => f !== undefined);
                  if (items.length === 0) return [];
                  return [
                    <li key={`g-${gIdx}`} className="ch-group">
                      {isOutside ? (
                        <>
                          <span className="ch-group-title">
                            {t("changes.group.notFromSessionTitle")}
                          </span>
                          <span className="ch-group-sub">
                            {t("changes.group.notFromSessionSub")}
                          </span>
                        </>
                      ) : (
                        <span className="ch-group-title">{keep(tc(group.title))}</span>
                      )}
                    </li>,
                    ...items.map((file, fIdx) =>
                      renderRow(
                        file,
                        `g-${gIdx}-${fIdx}-${fileKey(file)}`,
                        editsUnder(file, group.title),
                      ),
                    ),
                  ];
                })
              : state.files.map((file, idx) => renderRow(file, `f-${idx}-${fileKey(file)}`))}
          </ul>
        </section>

        <section className="ch-diff" data-scroll aria-label={t("changes.diff.aria")}>
          {!selected ? (
            <div className="ch-empty">
              <p className="ch-muted">{t("changes.diff.empty")}</p>
              {state.files[0] ? (
                <button
                  type="button"
                  className="ch-btn secondary"
                  onClick={() => selectFile(state.files[0]!)}
                >
                  {t("changes.diff.emptyAction")}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="ch-d-head">
                <span className="mono ch-strong">{selected.path}</span>
                {ofTrees ? (
                  <TreeLabel tree={selected.tree} letter={letterOf(selected.edits.at(-1))} />
                ) : null}
                {selected.status === "added" ? (
                  <span className="ch-chip">{t("changes.diff.newFile")}</span>
                ) : selected.status === "deleted" ? (
                  <span className="ch-chip err">{t("changes.diff.deletedFile")}</span>
                ) : null}
                <KindOf file={kindsOf(selected)} className="ch-chip" />
                <span>
                  {selected.added > 0 ? (
                    <span className="ch-ok">{`+${selected.added}`}</span>
                  ) : null}
                  {selected.added > 0 && selected.removed > 0 ? " " : null}
                  {selected.removed > 0 ? (
                    <span className="ch-err">{`−${selected.removed}`}</span>
                  ) : null}
                </span>
                <span className={checkChipClass(selected)}>
                  <span className={checkIconClass(selected)} aria-hidden="true" />
                  <span>{keep(tc(selected.verification.text))}</span>
                </span>
                <span className="ch-d-actions">
                  <ButtonGroups>
                    {/* The worktrees of a Run that ended without an apply are gone. */}
                    {unapplied && !runIsOpen(run) ? null : (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          api.postMessage({
                            type: "openFile",
                            host: state.host,
                            workspace: state.workspace,
                            tree: selected.tree,
                            path: selected.path,
                          })
                        }
                      >
                        {t("changes.diff.openFile")}
                      </button>
                    )}
                    {selected.head !== null ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          api.postMessage({
                            type: "showDiff",
                            host: state.host,
                            workspace: state.workspace,
                            version: selected.head as number,
                          })
                        }
                      >
                        {t("changes.diff.openDiffEditor")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        api.postMessage({
                          type: "openTab",
                          tab: "impact",
                          host: state.host,
                          workspace: state.workspace,
                          paths: [selected.path],
                        })
                      }
                    >
                      {t("changes.diff.showImpact")}
                    </button>
                    {selected.revertable === true && selectedFileTarget ? (
                      <button
                        type="button"
                        className="link"
                        disabled={off}
                        onClick={() =>
                          api.postMessage({
                            type: "revertPreview",
                            host: state.host,
                            workspace: state.workspace,
                            target: selectedFileTarget,
                          })
                        }
                      >
                        {t("changes.diff.revertFile")}
                      </button>
                    ) : null}
                  </ButtonGroups>
                </span>
              </div>

              <p className="ch-d-why">
                <span className="ch-src">
                  <span className="codicon codicon-check" aria-hidden="true" />
                  <span>{t("changes.diff.provenance.fact")}</span>
                </span>
                {selectedOfRun && selectedEdits.length === 0 ? null : (
                  <span title={(selectedOfRun && selectedPrompt) || undefined}>
                    {keep(
                      selected.confidence.level === "unattributed"
                        ? t("changes.diff.whyUnattributed")
                        : selected.status === "added" && selectedPrompt
                          ? t("changes.diff.whyCreated", {
                              prompt: (selectedOfRun
                                ? cutAtWord(selectedPrompt, 160)
                                : selectedPrompt
                              ).replace(/(?<!\.)\.$/, ""),
                            })
                          : t("changes.diff.whyEdited", { count: selectedEdits.length }),
                    )}
                  </span>
                )}
                {(selected.checks ?? []).map((check) => (
                  <span key={check.command}>{keep(passedText(check))}</span>
                ))}
                <span className="ch-muted">{keep(tc(selected.confidence.reason))}</span>
              </p>

              {selectedOfRun ? <RunParts file={selected} run={run} /> : null}

              {selected.revertable !== true && !unapplied ? (
                <p className="ch-muted">
                  {keep(t("changes.diff.notRevertable", { reason: tc(selected.revertable) }))}
                </p>
              ) : null}

              <EditBlocks
                key={selectedKey}
                file={selected}
                showEpisode={isSession}
                off={off}
                onRevert={(event) =>
                  api.postMessage({
                    type: "revertPreview",
                    host: state.host,
                    workspace: state.workspace,
                    target: { kind: "edit", event },
                  })
                }
                {...(selectedOfRun ? { run: { edits: selectedEdits, fixed: editsAreFixed } } : {})}
              />
              <FailedChecks checks={state.failedChecks?.[fileKey(selected)] ?? []} />
            </>
          )}
        </section>
      </div>

      {run ? (
        <RunFooter
          state={state}
          run={run}
          checked={checkedFiles}
          off={off}
          post={api.postMessage}
        />
      ) : (
        <footer className="ch-footer">
          <div className="ch-footer-info">
            <span className="ch-strong">
              {keep(
                isSession
                  ? t("changes.footer.selectedChanges", {
                      selected: checkedRows,
                      count: rowsInPlace.length,
                    })
                  : t("changes.footer.selectedFiles", {
                      selected: checkedFiles.length,
                      count: inPlace,
                    }),
              )}
            </span>
            <span className="ch-muted">·</span>
            <span className="ch-muted">
              {tooMany
                ? t(
                    isSession || isEpisode
                      ? "changes.footer.tooManyWhole"
                      : "changes.footer.tooMany",
                    { max: MAX_REVERT_FILES },
                  )
                : listsOutside && outsidePaths.length > 0
                  ? t(
                      isSession
                        ? "changes.footer.outsideLeftAlone"
                        : "changes.footer.unknownLeftAlone",
                      { paths: outsidePaths.join(", ") },
                    )
                  : t("changes.footer.previewNote")}
            </span>
          </div>

          <div className="ch-buttons">
            {isSession && "session" in state.scope ? (
              <>
                <button
                  type="button"
                  className="ch-btn secondary"
                  disabled={off || nothingLeft}
                  onClick={() =>
                    api.postMessage({
                      type: "revertPreview",
                      host: state.host,
                      workspace: state.workspace,
                      target: {
                        kind: "session",
                        session: (state.scope as { session: number }).session,
                      },
                    })
                  }
                >
                  {t("changes.footer.revertSession")}
                </button>
                <button
                  type="button"
                  className="ch-btn primary"
                  disabled={checkedFiles.length === 0 || tooMany || off}
                  onClick={() => {
                    const target = targetForFiles(state, checkedFiles);
                    if (target) {
                      api.postMessage({
                        type: "revertPreview",
                        host: state.host,
                        workspace: state.workspace,
                        target,
                      });
                    }
                  }}
                >
                  <span className="codicon codicon-discard" aria-hidden="true" />
                  <span>{t("changes.footer.revertChanges", { count: checkedRows })}</span>
                </button>
              </>
            ) : (
              <>
                {isEpisode && "episode" in state.scope ? (
                  <button
                    type="button"
                    className="ch-btn secondary"
                    disabled={off || nothingLeft}
                    onClick={() =>
                      api.postMessage({
                        type: "revertPreview",
                        host: state.host,
                        workspace: state.workspace,
                        target: {
                          kind: "episode",
                          episode: (state.scope as { episode: number }).episode,
                        },
                      })
                    }
                  >
                    {t("changes.footer.revertEpisode")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ch-btn primary"
                  disabled={checkedFiles.length === 0 || tooMany || off}
                  onClick={() => {
                    const target = targetForFiles(state, checkedFiles);
                    if (target) {
                      api.postMessage({
                        type: "revertPreview",
                        host: state.host,
                        workspace: state.workspace,
                        target,
                      });
                    }
                  }}
                >
                  <span className="codicon codicon-discard" aria-hidden="true" />
                  <span>{t("changes.footer.revertFiles", { count: checkedFiles.length })}</span>
                </button>
              </>
            )}
          </div>
        </footer>
      )}
    </div>
  );
}
