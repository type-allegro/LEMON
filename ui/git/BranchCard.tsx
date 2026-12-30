import { useEffect, useRef, useState } from "react";
import type { Branch, BranchPreview, ChangedPath } from "../../shared/app.ts";
import { isEscape } from "../base/Field.tsx";
import { Cut } from "../base/Tooltip.tsx";
import { KitButton, Lines } from "../kit/index.ts";
import { t, tc } from "../l10n/index.ts";
import { PRESS_MS } from "../state/decide.ts";
import { usePreview, type Branches } from "./branches.ts";
import { Conflict } from "./Conflict.tsx";
import { Phrase, Quiet, Refused, Unread, useFollow } from "./parts.tsx";
import { Some } from "./Some.tsx";
import { whenText } from "./when.ts";
import { WhoFields } from "./who.tsx";

/** The commits that come in, the newest first. */
const Commits = ({ data }: { data: BranchPreview }) => (
  <Some
    label={t("git.preview.commits")}
    all={data.commits}
    more={data.moreCommits > 0 && t("git.preview.commits.more", { count: data.moreCommits })}
  >
    {({ commit, title, author, at }) => (
      <li key={commit} className="git-one">
        <Cut>{title}</Cut>
        <span className="git-by">
          <Cut>{author}</Cut>
          <span>{whenText(at)}</span>
        </span>
      </li>
    )}
  </Some>
);

/** What happened to a file. Of one that only changed the lines say it, if git counts any. */
const isPlain = ({ status, added, removed }: ChangedPath) =>
  status === "modified" && added + removed > 0;

const Files = ({ data }: { data: BranchPreview }) => (
  <Some
    label={t("git.preview.files")}
    all={data.files}
    more={data.moreFiles > 0 && t("git.files.more", { count: data.moreFiles })}
  >
    {(file) => (
      <li key={file.path}>
        <Cut>
          <code>{file.path}</code>
        </Cut>
        <span className="git-by">
          {!isPlain(file) && <span>{t(`git.file.${file.status}`)}</span>}
          <Lines added={file.added} removed={file.removed} />
        </span>
      </li>
    )}
  </Some>
);

export interface BranchCardProps {
  id: string;
  project: string;
  row: Branch;
  list: Branches;
  /** An agent works on it: the button asks once more. */
  isAtWork: boolean;
}

/**
 * What applying a branch would do, and the button that does it. Nothing changes before that is pressed.
 */
export function BranchCard({ id, project, row, list, isAtWork }: BranchCardProps) {
  const preview = usePreview(project, row, list);
  const { asked, data, conflicts } = preview;
  const isThere = data !== null && asked.problem === null;
  const follow = useFollow<HTMLDivElement>(`${isThere} ${conflicts !== null}`);
  return (
    <div
      {...follow}
      id={id}
      className="git-preview"
      role="group"
      aria-label={t("git.preview", { branch: row.name })}
    >
      {asked.problem && <Unread {...asked} problem={asked.problem} />}
      {data === null && !asked.problem && <Quiet />}
      {isThere && (
        <>
          {preview.isMoved && (
            <p className="git-note" role="alert">
              {t("git.apply.moved")}
            </p>
          )}
          <h4>{t("git.preview.commits")}</h4>
          <Commits data={data} />
          <h4>{t("git.preview.files")}</h4>
          <Files data={data} />
          {conflicts !== null ? (
            <Conflict
              project={project}
              clash={{ branch: data.branch, into: data.into, files: conflicts }}
              isMain
            />
          ) : (
            <Apply {...{ preview, data, isAtWork }} isOff={list.data?.refused.apply != null} />
          )}
        </>
      )}
    </div>
  );
}

/** What the button does, in one sentence, all it needs, and the button. */
function Apply({
  preview,
  data: { into, branch, how, commits, moreCommits },
  isAtWork,
  isOff,
}: {
  preview: ReturnType<typeof usePreview>;
  data: BranchPreview;
  isAtWork: boolean;
  /** Nothing can be applied now, which the head of the list says. */
  isOff: boolean;
}) {
  const { who, stopped, refused, apply, isReady, isWaiting, isBusy } = preview;
  const [isAsking, setAsking] = useState(false);
  const opened = useRef(0);
  // The question is about an agent that has ended meanwhile.
  const isQuestion = isAsking && isAtWork;
  const question = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasQuestion = useRef(false);
  useEffect(() => {
    if (wasQuestion.current === isQuestion) return;
    wasQuestion.current = isQuestion;
    // An Enter that is held presses nothing: the question has the focus and none of its buttons.
    if (isQuestion) question.current?.focus({ focusVisible: false });
  }, [isQuestion]);

  const cancel = () => {
    setAsking(false);
    button.current?.focus();
  };
  function press(): void {
    if (isWaiting) return;
    if (isAtWork && !isAsking) {
      opened.current = performance.now();
      setAsking(true);
      return;
    }
    // The second press of a double click is no answer: nobody has read the question yet.
    if (isAsking && performance.now() - opened.current < PRESS_MS) return;
    void apply().then(() => setAsking(false));
  }

  return (
    <div
      ref={question}
      className="git-ask"
      role={isQuestion ? "group" : undefined}
      aria-label={isQuestion ? t("git.apply.works", { branch, into }) : undefined}
      tabIndex={isQuestion ? -1 : undefined}
      onKeyDown={(event) => {
        if (!isQuestion || !isEscape(event) || isBusy) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
    >
      <p>
        <Phrase
          text={how === "forward" ? "git.preview.forward" : "git.preview.merge"}
          args={{ count: commits.length + moreCommits }}
          code={{ into }}
        />
      </p>
      {!isOff && (
        <>
          {who.isAsked && !stopped && <WhoFields who={who} busy={isBusy} onSend={press} />}
          {refused !== null && <Refused why={refused} />}
          {stopped && <p className="git-stopped">{tc(stopped)}</p>}
          {isQuestion && (
            <p className="git-over">
              <Phrase text="git.apply.works" code={{ branch, into }} />
            </p>
          )}
          <div className="git-buttons">
            <KitButton
              ref={button}
              small
              kind="dark"
              className="git-long"
              off={!isReady || stopped !== null || who.isMissing}
              // Why it is off, for a person who hears it: the note at the two fields (15.3).
              aria-description={who.isMissing ? t("git.who") : undefined}
              aria-label={isBusy ? undefined : t("git.apply", { into })}
              aria-busy={isWaiting || undefined}
              aria-disabled={isWaiting || undefined}
              data-next=""
              onClick={press}
            >
              {isBusy ? (
                t("git.apply.busy")
              ) : (
                <span className="git-line">
                  <Phrase text="git.apply" code={{ into }} />
                </span>
              )}
            </KitButton>
            {isQuestion && !isBusy && (
              <KitButton small onClick={cancel}>
                {t("git.push.no")}
              </KitButton>
            )}
          </div>
        </>
      )}
    </div>
  );
}
