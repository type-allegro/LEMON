// The `Revert #n` editor tab (docs/extension.md sections 13.5–13.7): preview, recheck, pause
// notice, apply once (Ctrl+Enter), refusals with side-by-side comparison and ways forward.
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ownLabel } from "../../src/format";
import type { RevertAbout, RevertPreview } from "../../src/shared/changes";
import type { Actor, Coded } from "../../src/shared/journal";
import type { RevertSession, RevertState } from "../../src/shared/messages";
import type { PageProps } from "../App";
import { diffHunks } from "../changes/diff";
import { HunkLines } from "../changes/HunkLines";
import { ActorMark } from "../Common";
import { HostNotice, hostDown } from "../HostNotice";
import { keyLabel, t, tc } from "../l10n";
import { ACTOR_LETTER } from "../format";
import { keep } from "../words";
import "./revert.css";

/** How many lines `30–31` or `10` names; two when the host wrote something else. */
function lineCount(range: string): number {
  const match = /^([0-9]+)(?:[–-]([0-9]+))?$/.exec(range.trim());
  if (!match) return 2;
  return match[2] === undefined ? 1 : Math.max(1, Number(match[2]) - Number(match[1]) + 1);
}

/**
 * The host names lines as a range string. The words around it depend on how many lines it is
 * (`line 10`, `lines 30–31`), so the page chooses the form here and the catalog holds both.
 */
function withLines(coded: Coded): Coded {
  const range = coded.args.lines;
  if (typeof range !== "string") return coded;
  const count = lineCount(range);
  // Somebody else changed several places the revert would touch: the sentence says how many.
  const places = typeof coded.args.places === "number" ? coded.args.places : 1;
  if (coded.code.startsWith("revert.way.hunksEffect")) {
    const keeps =
      places > 1
        ? t("revert.way.keepsPlaces", { count: places })
        : t(coded.code.endsWith("Between") ? "revert.way.keepsBetween" : "revert.way.keeps", {
            count,
            range,
          });
    return { ...coded, args: { ...coded.args, keeps } };
  }
  const first = t("revert.lines", { count, range });
  const lines =
    places === 1
      ? first
      : t(coded.code.endsWith("Untimed") ? "revert.lines.ofPlaces" : "revert.lines.ofPlacesTimed", {
          count: places,
          lines: first,
        });
  return { ...coded, args: { ...coded.args, lines } };
}

/**
 * A host sentence in the person's language. `inRow` is a clause at the right of a file row
 * (`you changed it at 14:25`, beside `created by #24`): it starts in lower case as its neighbours
 * do, while a sentence of the notice starts in capitals (`You changed lines 30–31 at 14:25.`).
 */
function tcRevert(coded: Coded, inRow = false): string {
  if (coded.args.by === "You") {
    const personCodes: Record<string, string> = {
      "revert.refused.laterEdit": "revert.refused.personLaterEdit",
      "revert.refused.laterEditUntimed": "revert.refused.personLaterEditUntimed",
      "revert.refused.betweenEdit": "revert.refused.personBetweenEdit",
      "revert.refused.betweenEditUntimed": "revert.refused.personBetweenEditUntimed",
      "revert.why.changedSince": "revert.why.personChangedSince",
    };
    const personCode = personCodes[coded.code];
    if (personCode) return t(personCode, withLines(coded).args);
  }
  const named =
    coded.args.by === "You"
      ? {
          ...coded,
          args: { ...coded.args, by: t(inRow ? "revert.who.youInRow" : "revert.who.you") },
        }
      : coded;
  return tc(withLines(named));
}

/** The title; `3 episodes` of a revert of several has its own words beside the number of files. */
function titleOf(title: Coded): string {
  const { episodes } = title.args;
  if (typeof episodes !== "number") return tc(title);
  const args = { ...title.args, episodes: t("revert.title.episodes", { count: episodes }) };
  return tc({ ...title, args });
}

/** A refusal in three parts, as the mockup sets it: the reason, what happened, and its outcome. */
function refusalParts(text: string): { title: string; body: string; outcome: string } {
  const outcome = t("revert.refused.outcome");
  const closed = text.endsWith(outcome);
  const rest = closed ? text.slice(0, text.length - outcome.length).trim() : text;
  const cut = /[.。] +/.exec(rest);
  if (!cut) return { title: rest, body: "", outcome: closed ? outcome : "" };
  const at = cut.index + 1;
  return {
    title: rest.slice(0, at),
    body: rest.slice(at).trim(),
    outcome: closed ? outcome : "",
  };
}

type PreviewFile = RevertPreview["files"][number];

/** Every file of a line that names only the first of them: its tooltip. */
const namesOf = ({ args }: Coded) => (typeof args.names === "string" ? args.names : undefined);

/** `<tree>/<path>`, or the path alone in the main folder: how the host names a file. */
const fileKey = (file: Pick<PreviewFile, "tree" | "path">) =>
  file.tree ? `${file.tree}/${file.path}` : file.path;

/** The file a state or the page names; an older extension names it by its path alone. */
const fileOf = (files: PreviewFile[], name: string | null) =>
  files.find((f) => fileKey(f) === name) ?? files.find((f) => f.path === name);

/** The file the page opens on: the one the state names, the refused one, else the first. */
const firstShown = (files: PreviewFile[], named: string | null): string | null => {
  const file = fileOf(files, named) ?? files.find((f) => f.action === "refused") ?? files[0];
  return file ? fileKey(file) : null;
};

function firstKnown(actor: string | undefined): Actor | null {
  return actor !== undefined && knownActor(actor) ? actor : null;
}

const knownActor = (actor: string): actor is Actor => actor in ACTOR_LETTER;

/**
 * An actor's mark and name; an actor LEMON has no name for shows only its name, and an external
 * tool the label it gave itself (`tool`, section 3.1).
 */
function WhoLabel({ actor, tool }: { actor: string; tool?: string | undefined }) {
  return (
    <span className="rv-who">
      {knownActor(actor) ? <ActorMark actor={actor} /> : null}
      <span>
        {ownLabel(actor, tool) ??
          t(knownActor(actor) ? `revert.actor.${actor}` : "revert.actor.other")}
      </span>
    </span>
  );
}

const actorName = (actor: string): string =>
  t(knownActor(actor) ? `revert.actor.${actor}` : "revert.actor.other");

/** `Codex #12`, by the session's newest episode, or `Codex`. */
function agentName({ actor, number }: RevertSession): string {
  const who = actorName(actor);
  return number === undefined ? who : t("revert.banner.agent", { who, number });
}

/** `Codex · “Write tests”`, and the agent of a session without a title. */
function sessionName(session: RevertSession): string {
  const title = session.title.trim();
  if (!title) return agentName(session);
  return t("revert.banner.session", { who: actorName(session.actor), title });
}

/** What the notice says of the sessions the apply pauses first. */
function PauseNotice({ asked, known }: { asked: number[]; known: RevertSession[] }) {
  const of = (id: number) => known.find((s) => s.session === id);
  const [only] = asked;
  if (asked.length === 1 && only !== undefined) {
    const session = of(only);
    if (!session) return <p>{t("revert.banner.pauseNotice")}</p>;
    const title = session.title.trim();
    return (
      <p>
        {keep(
          title
            ? t("revert.banner.pauseNamed", { who: actorName(session.actor), title })
            : t("revert.banner.pauseAgent", { who: agentName(session) }),
        )}
      </p>
    );
  }
  return (
    <>
      <p>{keep(t("revert.banner.pauseSeveral", { count: asked.length }))}</p>
      <ul className="rv-sessions">
        {asked.map((id) => {
          const session = of(id);
          return (
            <li key={id}>
              <span>
                {keep(session ? sessionName(session) : t("revert.banner.sessionUnknown"))}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * The line under the title: who made the change, when it ended, where, and where the person opened
 * the revert from. Every part is left out when the host or the extension did not say it.
 */
function Subtitle({
  about,
  tool,
  files,
  from,
  working,
}: {
  about: RevertAbout | undefined;
  /** The label of the external tool among the actors, when the extension knows it. */
  tool: string | undefined;
  files: number;
  from: "changes" | undefined;
  /** The page says below that the session still works here: then its last edit is no end. */
  working: boolean;
}) {
  if (!about) return null;
  const parts: ReactNode[] = [];
  if (about.actors.length > 0) {
    parts.push(
      <span key="who" className="rv-who-list">
        {about.actors.map((actor) => (
          <WhoLabel key={actor} actor={actor} tool={tool} />
        ))}
      </span>,
    );
  }
  if (about.at !== null)
    parts.push(
      <span key="at">
        {keep(t(working ? "revert.sub.lastEdit" : "revert.sub.ended", { time: about.at }))}
      </span>,
    );
  if (about.workspace && files === 0) parts.push(<span key="where">{about.workspace}</span>);
  else if (about.workspace) {
    const count = t("revert.list.fileCount", { count: files });
    parts.push(
      <span key="where">
        {keep(
          about.branch
            ? t("revert.sub.inBranch", {
                files: count,
                workspace: about.workspace,
                branch: about.branch,
              })
            : t("revert.sub.in", { files: count, workspace: about.workspace }),
        )}
      </span>,
    );
  }
  if (from) parts.push(<span key="from">{t(`revert.sub.from.${from}`)}</span>);
  if (parts.length === 0) return null;
  return (
    <p className="rv-sub">
      {parts.flatMap((part, i) =>
        i === 0
          ? [part]
          : [
              <span key={`sep-${i}`} className="rv-sep">
                ·
              </span>,
              part,
            ],
      )}
    </p>
  );
}

/**
 * Whether the revert writes the file. This host lists only such files; an older one also those that
 * are as they were before the change already, and no count is of these.
 */
function isWritten(file: PreviewFile): boolean {
  if (file.action === "delete") return file.current.sha256 !== null;
  return file.action === "refused" || file.why.code !== "revert.why.same";
}

function actionLabel(action: PreviewFile["action"]): string {
  switch (action) {
    case "delete":
      return t("revert.action.delete");
    case "recreate":
      return t("revert.action.recreate");
    case "refused":
      return t("revert.action.refused");
    default:
      return t("revert.action.restore");
  }
}

/** How many files a sentence names; its tooltip has all. */
const NAMED = 3;

/** What git still has staged of the files of the revert, which LEMON leaves alone (section 13.5). */
function StagedNote({ files, className }: { files: string[]; className?: string }) {
  if (files.length === 0) return null;
  const count = files.length;
  const paths = files.slice(0, NAMED).join(", ");
  const more = count - NAMED;
  return (
    <p className={className} title={more > 0 ? files.join("\n") : undefined}>
      {className ? <span className="codicon codicon-info rv-muted" aria-hidden="true" /> : null}
      <span>
        {keep(
          more > 0
            ? t("revert.also.stagedMore", { count, paths, more })
            : t("revert.also.staged", { count, paths }),
        )}
      </span>
    </p>
  );
}

/** The sentence of a file that gets another kind back and no other text: `why` says which. */
function kindAlone(file: RevertPreview["files"][number]): string | undefined {
  const kind = /^revert\.why\.(link|noLink|program|noProgram)$/.exec(file.why.code)?.[1];
  return kind && `revert.diff.same.${kind}`;
}

export function RevertPage({ state, api, subscribe }: PageProps<RevertState>) {
  const { preview, stage, recheckedAt, result } = state;
  const isRefused = !preview.ok || stage === "refused";
  const isApplied = stage === "applied";
  // Files the revert left as they were: they changed while it ran, or could not be written.
  const left = isApplied ? (result?.partial ?? []) : [];
  const isApplying = stage === "applying";
  // Before the apply it stands under `ALSO`, after it in the banner that tells the result.
  const staged = isRefused || isApplied ? [] : (preview.staged ?? []);
  const stillStaged = <StagedNote files={isApplied ? (result?.staged ?? []) : []} />;

  const [selectedPath, setSelectedPath] = useState<string | null>(() =>
    firstShown(preview.files, state.selected),
  );

  const [retireIds, setRetireIds] = useState<number[]>(() =>
    preview.also
      .filter((a) => a.kind === "retire" && a.decision !== undefined && a.checked !== false)
      .map((a) => a.decision as number),
  );

  // Sync defaults when a new preview arrives (e.g. after picking a way forward or Preview again).
  useEffect(() => {
    setSelectedPath((prev) =>
      firstShown(preview.files, fileOf(preview.files, state.selected) ? state.selected : prev),
    );
    setRetireIds(
      preview.also
        .filter((a) => a.kind === "retire" && a.decision !== undefined && a.checked !== false)
        .map((a) => a.decision as number),
    );
  }, [preview.id, preview.files, preview.also, state.selected]);

  const selectedIndex = useMemo(() => {
    const idx = preview.files.findIndex((f) => fileKey(f) === selectedPath);
    return idx >= 0 ? idx : 0;
  }, [preview.files, selectedPath]);

  const selectedFile: PreviewFile | undefined = preview.files[selectedIndex];
  // The mark on each head of the comparison: the agent whose change is undone, and who changed the
  // lines since. An older host does not say the second beside the file: then it is the person for
  // their own save, else the actor the refusal names.
  const leftActor = firstKnown(preview.about?.actors[0]);
  const right = selectedFile?.conflict?.right;
  const rightActor = /^revert\.conflict\.(now|then)Save/.test(right?.label.code ?? "")
    ? ("person" as const)
    : firstKnown(
        right?.actor ??
          (typeof preview.refusal?.args.actor === "string"
            ? preview.refusal.args.actor
            : undefined),
      );
  // The right side of a change made between two of the edits is not what the file holds now.
  const between = right?.label.code.startsWith("revert.conflict.then") ?? false;
  // A line that both sides hold is not what the later change added: only the others get a "+".
  const leftLines = useMemo(
    () => new Set(selectedFile?.conflict?.left.lines ?? []),
    [selectedFile],
  );

  // After a revert that left files alone, pressing again would only return the same result: the way
  // on is `Preview again` in the notice.
  const canApply =
    preview.ok && !isRefused && !isApplying && left.length === 0 && !hostDown(state.reach);

  const triggerApply = useCallback(() => {
    if (!canApply) return;
    api.postMessage({
      type: "revertApply",
      host: state.host,
      workspace: state.workspace,
      preview: preview.id,
      digest: preview.digest,
      retire: retireIds,
    });
  }, [api, canApply, preview.digest, preview.id, retireIds, state.host, state.workspace]);

  useEffect(
    () =>
      subscribe((signal) => {
        if (signal.type === "key" && signal.command === "revert") triggerApply();
      }),
    [subscribe, triggerApply],
  );

  // The way on in the notice of a revert that left files alone, or that was refused while no way
  // forward on the page says the same: the ways stand beside the refused file, when it is chosen.
  const offered =
    selectedFile?.action === "refused" &&
    preview.ways.some(({ label }) => label.code === "revert.way.again");
  const again = (
    <p>
      <button
        type="button"
        className="link"
        onClick={() =>
          api.postMessage({
            type: "revertPreview",
            host: state.host,
            workspace: state.workspace,
            target: preview.target,
          })
        }
      >
        {t("revert.banner.again")}
      </button>
    </p>
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      triggerApply();
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (preview.files.length === 0) return;
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = (selectedIndex + delta + preview.files.length) % preview.files.length;
    const target = preview.files[next];
    if (target) setSelectedPath(fileKey(target));
  };

  const toggleRetire = (id: number) => {
    setRetireIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const hunks = useMemo(() => {
    if (!selectedFile || selectedFile.action === "refused") return [];
    const before = selectedFile.current.text;
    const after = selectedFile.result?.text ?? null;
    if (selectedFile.action === "delete") {
      return before !== null ? diffHunks(before, "") : [];
    }
    if (selectedFile.action === "recreate") {
      return after !== null ? diffHunks("", after) : [];
    }
    if (before === null || after === null) return [];
    return diffHunks(before, after);
  }, [selectedFile]);

  // The moment of the recheck is written by the same `{time, time}` of the catalog as the times the
  // host's sentences carry (Unix milliseconds in `args.time`), so one screen shows one local clock.
  const checkedAt = recheckedAt ?? state.now;
  const revertKey = keyLabel("revert");
  const leftSet = new Set(left);
  const ofTrees = preview.files.some((f) => f.tree !== preview.files[0]?.tree);
  /** How many files the revert is of: in the title's line, the banner, the list and the button. */
  const count = preview.files.filter(isWritten).length;

  return (
    <div className="rv-root" onKeyDown={onKeyDown}>
      <HostNotice reach={state.reach} now={state.now} post={api.postMessage} />
      <header className="rv-head">
        <div className="rv-title">
          <span className="codicon codicon-discard" aria-hidden="true" />
          <h1>{titleOf(preview.title)}</h1>
        </div>
        <Subtitle
          about={preview.about}
          tool={state.ownTool}
          files={count}
          from={state.from}
          working={preview.pause !== null}
        />

        <div className="rv-pipeline">
          <span className="rv-st done">
            <span className="rv-num">
              <span className="codicon codicon-check" aria-hidden="true" />
            </span>
            <span>{isRefused ? t("revert.stage.previewShort") : t("revert.stage.preview")}</span>
          </span>
          <span className="rv-bar" aria-hidden="true" />
          <span className={`rv-st ${isRefused ? "bad" : "done"}`}>
            <span className="rv-num">
              <span
                className={`codicon ${isRefused ? "codicon-close" : "codicon-check"}`}
                aria-hidden="true"
              />
            </span>
            <span>
              {isRefused
                ? t("revert.stage.recheckRefused", { time: checkedAt })
                : recheckedAt !== null || stage === "rechecked" || isApplied
                  ? t("revert.stage.recheckPassed", { time: checkedAt })
                  : t("revert.stage.recheckPending")}
            </span>
          </span>
          <span className="rv-bar" aria-hidden="true" />
          <span className={`rv-st ${isApplied ? "done" : isRefused ? "" : "now"}`}>
            <span className="rv-num">
              {isApplied ? <span className="codicon codicon-check" aria-hidden="true" /> : "3"}
            </span>
            <span>
              {isApplied
                ? t("revert.stage.applied")
                : isApplying
                  ? t("revert.stage.applying")
                  : isRefused
                    ? t("revert.stage.applyNotRun")
                    : t("revert.stage.applyOnce")}
            </span>
          </span>
        </div>
      </header>

      <div className="rv-banners">
        {isApplied && result && left.length > 0 ? (
          <div className="rv-banner rv-warn-box" role="alert">
            <span className="codicon codicon-warning rv-warn" aria-hidden="true" />
            <div className="rv-banner-body">
              <p className="rv-strong">
                {keep(t("revert.banner.partialDone", { count: result.files.length }))}{" "}
                {keep(t("revert.banner.partialLeft", { count: left.length }))}
              </p>
              <p className="rv-left">
                {t("revert.banner.partialBody", { paths: left.join(", ") })}
              </p>
              {stillStaged}
              {again}
            </div>
          </div>
        ) : isApplied && result ? (
          <div className="rv-banner rv-ok-box" role="status">
            <span className="codicon codicon-pass rv-ok" aria-hidden="true" />
            <div className="rv-banner-body">
              <p className="rv-strong">
                {keep(t("revert.banner.appliedTitle", { count: result.files.length }))}
              </p>
              <p>
                {keep(
                  result.number === undefined
                    ? t("revert.banner.appliedAlone")
                    : t("revert.banner.appliedBody", { number: result.number }),
                )}
              </p>
              {stillStaged}
            </div>
          </div>
        ) : isRefused ? (
          <div className="rv-banner rv-danger-box" role="alert">
            <span className="codicon codicon-error rv-err" aria-hidden="true" />
            <div className="rv-banner-body">
              {(() => {
                const parts = refusalParts(
                  preview.refusal ? tcRevert(preview.refusal) : t("revert.refused.nothing"),
                );
                return (
                  <>
                    <p className="rv-strong">{keep(parts.title)}</p>
                    {parts.body || parts.outcome ? (
                      <p>
                        {keep(parts.body)}
                        {parts.body && parts.outcome ? " " : null}
                        {parts.outcome ? <strong>{parts.outcome}</strong> : null}
                      </p>
                    ) : null}
                  </>
                );
              })()}
              {!offered && again}
            </div>
          </div>
        ) : (
          <div className="rv-banner rv-ok-box" role="status">
            <span className="codicon codicon-pass rv-ok" aria-hidden="true" />
            <div className="rv-banner-body">
              {count > 0 ? (
                <p className="rv-strong">{keep(t("revert.banner.okTitle", { count }))}</p>
              ) : null}
              <p>{keep(t("revert.banner.okBody", { time: checkedAt }))}</p>
            </div>
          </div>
        )}

        {preview.pause && !isApplied ? (
          <div className="rv-banner rv-warn-box" role="note">
            <span className="codicon codicon-debug-pause rv-warn" aria-hidden="true" />
            <div className="rv-banner-body">
              <PauseNotice
                asked={preview.pause.sessions ?? [preview.pause.session]}
                known={state.pauseSessions ?? []}
              />
            </div>
          </div>
        ) : null}

        {state.paused && state.paused.length > 0 ? (
          <div className="rv-banner rv-warn-box" role="note">
            <span className="codicon codicon-debug-pause rv-warn" aria-hidden="true" />
            <div className="rv-banner-body">
              <p>{t("revert.banner.paused", { count: state.paused.length })}</p>
              <ul className="rv-sessions">
                {state.paused.map((session) => (
                  <li key={session.session}>
                    <span>{sessionName(session)}</span>
                    <button
                      type="button"
                      className="rv-btn sm secondary"
                      disabled={isApplying || hostDown(state.reach)}
                      aria-label={t("revert.banner.continueNamed", { name: sessionName(session) })}
                      onClick={() =>
                        api.postMessage({
                          type: "continue",
                          host: state.host,
                          session: session.session,
                        })
                      }
                    >
                      {t("revert.banner.continue")}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </div>

      <div className="rv-body" data-scroll>
        <section className="rv-list" data-scroll aria-label={t("revert.list.aria")}>
          <div className="rv-sec-h">
            <span>{isRefused ? t("revert.list.headingRefused") : t("revert.list.headingOk")}</span>
            <span className="rv-aside">{keep(t("revert.list.fileCount", { count }))}</span>
          </div>
          {preview.files.length === 0 ? (
            <div className="rv-empty">
              <p className="rv-muted">{t("revert.list.empty")}</p>
              <button
                type="button"
                className="link"
                onClick={() =>
                  api.postMessage({
                    type: "openTab",
                    tab: "changes",
                    host: state.host,
                    workspace: state.workspace,
                  })
                }
              >
                {t("revert.list.emptyAction")}
              </button>
            </div>
          ) : (
            <ul className="rv-files" onKeyDown={onListKeyDown}>
              {preview.files.map((file, idx) => {
                const isSel = idx === selectedIndex;
                const isLeft = leftSet.has(fileKey(file));
                // The agents and steps that made the file of an applied Run, unless the row's own
                // clause names all there is to say.
                const made =
                  (file.by ?? []).some((m) => m.step) || !file.why.args.by ? file.by : [];
                const actClass = isLeft
                  ? "left"
                  : file.action === "delete"
                    ? "del"
                    : file.action === "refused"
                      ? "refused"
                      : file.action === "recreate"
                        ? "recreate"
                        : "restore";
                return (
                  <li key={`${file.tree}/${file.path}`}>
                    <button
                      type="button"
                      className={`rv-item-btn${isSel ? " sel" : ""}`}
                      aria-current={isSel ? "true" : undefined}
                      onClick={() => setSelectedPath(fileKey(file))}
                    >
                      <span className={`rv-act ${actClass}`}>
                        {isLeft ? t("revert.action.left") : actionLabel(file.action)}
                      </span>
                      <span className="rv-file">
                        <span className="mono rv-path" title={ofTrees ? fileKey(file) : file.path}>
                          {file.path}
                        </span>
                        {ofTrees ? (
                          <span className="rv-by">
                            <span className="codicon codicon-folder" aria-hidden="true" />
                            <span className="rv-gives">
                              {file.tree || t("revert.list.mainFolder")}
                            </span>
                          </span>
                        ) : null}
                        {(made ?? []).map((m, i) => (
                          <span key={`by-${i}`} className="rv-by">
                            <WhoLabel actor={m.actor} />
                            {m.step ? (
                              <span className="rv-gives" title={m.step}>
                                · {m.step}
                              </span>
                            ) : null}
                          </span>
                        ))}
                      </span>
                      <span className="rv-detail">
                        {keep(isLeft ? t("revert.why.left") : tcRevert(file.why, true))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {preview.also.length > 0 || staged.length > 0 ? (
            <div className="rv-side">
              <div className="rv-sec-h">
                <span>{t("revert.also.heading")}</span>
              </div>
              {preview.also.map((item, idx) =>
                item.kind === "retire" && item.decision !== undefined ? (
                  <label key={`also-${idx}`} className="rv-check">
                    <input
                      type="checkbox"
                      checked={retireIds.includes(item.decision)}
                      disabled={isApplied || isApplying}
                      onChange={() => toggleRetire(item.decision as number)}
                    />
                    <span>{keep(tc(item.text))}</span>
                  </label>
                ) : (
                  <p key={`also-${idx}`} className="rv-check" title={namesOf(item.text)}>
                    <span className="codicon codicon-info rv-muted" aria-hidden="true" />
                    <span>{keep(tc(item.text))}</span>
                  </p>
                ),
              )}
              <StagedNote files={staged} className="rv-check" />
            </div>
          ) : null}
        </section>

        <section
          className="rv-diff"
          data-scroll
          aria-label={selectedFile ? t("revert.diff.aria", { path: selectedFile.path }) : ""}
        >
          {selectedFile ? (
            <>
              <div className="rv-d-head">
                <span className="mono rv-strong">
                  {ofTrees ? fileKey(selectedFile) : selectedFile.path}
                </span>
                <span className="rv-muted">
                  {selectedFile.action === "refused"
                    ? t(between ? "revert.diff.refusedThen" : "revert.diff.refusedCompared")
                    : t("revert.diff.afterCompared")}
                </span>
                <span className="rv-d-actions">
                  <button
                    type="button"
                    className="link"
                    disabled={selectedFile.cut === true}
                    onClick={() =>
                      api.postMessage({
                        type: "showDiff",
                        host: state.host,
                        workspace: state.workspace,
                        version: selectedIndex,
                      })
                    }
                  >
                    {t("revert.diff.openSideBySide")}
                  </button>
                </span>
              </div>

              {selectedFile.action === "refused" ? (
                <>
                  {selectedFile.conflict ? (
                    <div className="rv-compare">
                      <div className="rv-compare-col">
                        <p className="rv-strong rv-col-head">
                          {leftActor ? <ActorMark actor={leftActor} /> : null}
                          <span>{keep(tc(selectedFile.conflict.left.label))}</span>
                        </p>
                        <div className="rv-diff-box">
                          {selectedFile.conflict.left.lines.map((line, i) => (
                            <div key={`l-${i}`} className="rv-dl">
                              <span className="rv-n">{selectedFile.conflict!.left.start + i}</span>
                              <span className="rv-sg"> </span>
                              <pre>{line}</pre>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="rv-compare-col">
                        <p className="rv-strong rv-col-head">
                          {rightActor ? <ActorMark actor={rightActor} /> : null}
                          <span>{keep(tc(selectedFile.conflict.right.label))}</span>
                        </p>
                        <div className="rv-diff-box">
                          {selectedFile.conflict.right.lines.map((line, i) => (
                            <div
                              key={`r-${i}`}
                              className={`rv-dl${leftLines.has(line) ? "" : " add"}`}
                            >
                              <span className="rv-n">{selectedFile.conflict!.right.start + i}</span>
                              <span className="rv-sg">{leftLines.has(line) ? " " : "+"}</span>
                              <pre>{line}</pre>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {preview.ways.length > 0 ? (
                    <div className="rv-ways">
                      <div className="rv-sec-h">
                        <span>{t("revert.ways.heading")}</span>
                      </div>
                      {preview.ways.map((way, idx) => (
                        <div key={`way-${idx}`} className="rv-way-row">
                          <button
                            type="button"
                            className="rv-btn sm secondary"
                            onClick={() =>
                              api.postMessage({
                                type: "revertPreview",
                                host: state.host,
                                workspace: state.workspace,
                                target: way.target ?? preview.target,
                              })
                            }
                          >
                            {tc(way.label)}
                          </button>
                          <span className="rv-muted">{keep(tcRevert(way.effect))}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="rv-diff-box">
                  {selectedFile.cut ? (
                    <p className="rv-note">{t("revert.diff.cut")}</p>
                  ) : selectedFile.current.text === null && selectedFile.result?.text === null ? (
                    <p className="rv-note">{t("revert.diff.binaryNotice")}</p>
                  ) : hunks.length === 0 ? (
                    <p className="rv-note">
                      {selectedFile.action === "delete"
                        ? t("revert.diff.deletedNotice")
                        : selectedFile.action === "recreate"
                          ? t("revert.diff.recreatedNotice")
                          : t(kindAlone(selectedFile) ?? "revert.diff.noDiff")}
                    </p>
                  ) : (
                    <HunkLines hunks={hunks} tab="revert" />
                  )}
                </div>
              )}
            </>
          ) : null}
        </section>
      </div>

      <footer className="rv-footer">
        <span className="rv-muted">
          {isApplied
            ? t(left.length > 0 ? "revert.footer.partial" : "revert.footer.applied")
            : isRefused
              ? t("revert.footer.refused")
              : t("revert.footer.ok")}
        </span>
        <span className="rv-buttons">
          <button
            type="button"
            className="rv-btn secondary"
            onClick={() =>
              api.postMessage({
                type: "openTab",
                tab: "changes",
                host: state.host,
                workspace: state.workspace,
              })
            }
          >
            {t("revert.footer.cancel")}
          </button>
          {count > 0 ? (
            <button
              type="button"
              className="rv-btn primary"
              disabled={!canApply}
              onClick={triggerApply}
            >
              <span className="codicon codicon-discard" aria-hidden="true" />
              <span>
                {isApplying ? t("revert.footer.applying") : t("revert.footer.apply", { count })}
              </span>
              {canApply && revertKey ? <span className="rv-kbd">{revertKey}</span> : null}
            </button>
          ) : null}
        </span>
      </footer>
    </div>
  );
}
