import { useState } from "react";
import { GrowField, isEnter } from "../base/Field.tsx";
import { tip } from "../base/Tooltip.tsx";
import { KitButton, KitIcon, type Look } from "../kit/index.ts";
import { t, tc } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { holdsCtrl } from "../state/keys.ts";
import { shortOf, useCommit, useSet } from "./commit.ts";
import { Part } from "./Part.tsx";
import { Phrase, Quiet, Refused, Unread, useFiles, useFollow } from "./parts.tsx";
import { PushLine } from "./PushLine.tsx";
import { WhoFields } from "./who.tsx";

export interface CommitBoxProps {
  project: string;
  /** The files of the set, by their paths in the project. */
  files: readonly string[];
  /** What the message begins as: the title of the task. */
  title: string;
  look: Look;
  /** False where another part of the same card has the dark button. */
  isMain?: boolean;
}

/** As many characters as the host takes. */
const MOST = 10_000;
const COMMIT = "Ctrl Enter";
const NO_FILES = [] as const;

/**
 * Commits the files of a set, and offers to push what is committed. It takes the width of the place
 * it stands in. The message is kept while the window is open.
 */
export function CommitBox(props: CommitBoxProps) {
  // Another set is another box: what came of the one does not count for the other.
  return <Box key={useSet(props.project, props.files, props.title)} {...props} />;
}

function Box({ project, files, title, look, isMain = true }: CommitBoxProps) {
  useLanguage();
  const box = useCommit(project, files, title);
  const { known, status, count, made, stopped, isWriting } = box;
  const { message, type, who, busy, off, refused, press } = box;
  const differing = useFiles(status?.files ?? NO_FILES, status?.more);
  const committed = useFiles(made?.files ?? NO_FILES);
  const follow = useFollow<HTMLDivElement>(`${made?.commit} ${isWriting}`);
  const [isPushing, setPushing] = useState(false);

  const nothing =
    // A folder without a repository has nothing that differs, and that is not the reason.
    status?.repository === "none" && stopped ? tc(stopped) : t("git.commit.none");
  return (
    <Part
      {...follow}
      {...{ project, look }}
      own="git-commit"
      label={t("git.commit")}
      data-git="commit"
    >
      {made && (
        <>
          <div className="git-made">
            <KitIcon name="check" size={14} />
            <code {...tip(made.commit)}>{shortOf(made.commit)}</code>
            {committed.count}
            <PushLine {...{ project, look, isMain }} isInside />
          </div>
          {committed.rows}
        </>
      )}
      {status === null &&
        !made &&
        !isWriting &&
        (known.problem ? <Unread {...known} problem={known.problem} /> : <Quiet />)}
      {status !== null && !made && count === 0 && <p className="git-note">{nothing}</p>}
      {isWriting && (
        <div
          className="git-write"
          onKeyDown={(event) => {
            if (!holdsCtrl(event) || !isEnter(event)) return;
            event.preventDefault();
            void press();
          }}
        >
          <GrowField
            className="git-field"
            label={t("git.message.name")}
            hint={t("git.message")}
            value={message}
            onType={type}
            maxLength={MOST}
            readOnly={busy}
          />
          {who.isAsked && !stopped && (
            <WhoFields who={who} busy={busy} onSend={() => void press()} />
          )}
          {refused !== null && !stopped && <Refused why={refused} />}
          <div className="git-foot">
            {status ? differing.count : <Quiet />}
            {status !== null && status.branch !== null && (
              <span className="git-branch git-line">
                <Phrase text="git.branch" code={{ branch: status.branch }} />
              </span>
            )}
            {!stopped && (
              <KitButton
                small
                // A push that stands above it, or asks its question, has the dark one.
                kind={isMain && !made && !isPushing ? "dark" : "plain"}
                className="git-end"
                keys={COMMIT}
                off={off}
                // Why it is off, for a person who hears it: the note at the two fields (15.3).
                aria-description={who.isMissing ? t("git.who") : undefined}
                aria-busy={busy || undefined}
                aria-disabled={busy || undefined}
                onClick={() => void press()}
              >
                {t(busy ? "git.commit.busy" : "git.commit")}
              </KitButton>
            )}
          </div>
          {stopped && <p className="git-stopped">{tc(stopped)}</p>}
          {differing.rows}
        </div>
      )}
      {/* Without a commit of its own the box says nothing of a push that cannot be. The push asks git
          too, and only once the box has its answer: what cannot be read is asked and said once. */}
      {!made && status !== null && (
        <PushLine {...{ project, look, isMain }} isInside isQuiet onAsk={setPushing} />
      )}
    </Part>
  );
}
