import { useEffect } from "react";
import { isEscape } from "../base/Field.tsx";
import { Menu } from "../base/Menu.tsx";
import { Cut } from "../base/Tooltip.tsx";
import { KitButton, KitIcon, type Look } from "../kit/index.ts";
import { t, tc } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { Conflict } from "./Conflict.tsx";
import { Part } from "./Part.tsx";
import { Phrase, Quiet, Refused, Unread, useFollow } from "./parts.tsx";
import { nameOf, usePush, type Form } from "./push.ts";
import { WhoFields } from "./who.tsx";

export interface PushLineProps {
  project: string;
  look: Look;
  /** It is there only while there is something to push or to pull, and after a push. */
  isQuiet?: boolean;
  /** False where another part of the same card has the dark button. */
  isMain?: boolean;
  /** It stands in the box of a commit, which names the computer of the folder. */
  isInside?: boolean;
  /** Hears whether its question is open, which has the dark button of the card then. */
  onAsk?: (isAsking: boolean) => void;
}

/** What a quiet line does not say: that there is nothing to push, and why nothing can be. */
const UNSAID: ReadonlySet<Form> = new Set(["unknown", "nowhere", "nothing"]);

type Line = ReturnType<typeof usePush>;

/** The commits that a pull brought in, before what came of the push. */
const Came = ({ line: { came } }: { line: Line }) =>
  came && (
    <p className="git-said">
      <KitIcon name="check" size={14} />
      <span>
        <Phrase text="git.came" args={{ count: came.commits }} code={{ into: came.into }} />
      </span>
    </p>
  );

/** Which remote a branch goes to that follows none: a menu of one choice. */
function Remotes({ line: { remotes, choose, busy, isReady }, remote }: ChoiceProps) {
  const label = t("git.choose.remote");
  return (
    <Menu
      label={label}
      rows={remotes.map((name) => ({
        ...{ id: name, text: name, code: true, chosen: name === remote },
        onChoose: () => choose(name),
      }))}
    >
      <KitButton
        small
        className="git-long"
        off={!isReady || busy}
        aria-label={`${label}: ${remote}`}
      >
        <Cut>
          <code>{remote}</code>
        </Cut>
        <KitIcon name="chevron-down" size={14} />
      </KitButton>
    </Menu>
  );
}
interface ChoiceProps {
  line: Line;
  remote: string;
}

/** The remote has commits that are not here: what the button does, and which part of it it is at. */
function Behind({ line, target }: { line: Line; target: string }) {
  const { behind, into, step, who, refused, isReady, remote, pullAndPush } = line;
  const send = () => void pullAndPush();
  return (
    <div className="git-ask">
      {step === "push" ? (
        <Came line={line} />
      ) : (
        <>
          <p>
            <Phrase
              text={behind === null ? "git.behind.some" : "git.behind"}
              args={behind === null ? undefined : { count: behind }}
              code={{ target }}
            />
          </p>
          <p className="git-note">
            {/* Nobody counted those of a refused push. */}
            <Phrase text="git.behind.then" args={{ count: behind ?? 0 }} code={{ into }} />
          </p>
          {who.isAsked && <WhoFields who={who} busy={step !== null} onSend={send} />}
          {refused !== null && <Refused why={refused} />}
        </>
      )}
      <div className="git-buttons">
        {remote !== null && <Remotes line={line} remote={remote} />}
        <KitButton
          small
          off={!isReady || (step === null && who.isMissing)}
          // Why it is off, for a person who hears it: the note at the two fields (15.3).
          aria-description={step === null && who.isMissing ? t("git.who") : undefined}
          aria-busy={step !== null || undefined}
          aria-disabled={step !== null || undefined}
          data-next=""
          onClick={send}
        >
          {t(step === "pull" ? "git.pull.busy" : step === "push" ? "git.push.busy" : "git.pull")}
        </KitButton>
      </div>
    </div>
  );
}

/** The branch follows none, and there are several remotes: the person says which one it goes to. */
function Choice({ line, remote }: ChoiceProps) {
  const { status, busy, refused, isReady, pushTo } = line;
  return (
    <div className="git-ask">
      <Came line={line} />
      <p className="git-note">
        <Phrase text="git.choose" code={{ branch: status?.branch ?? "" }} />
      </p>
      {refused !== null && <Refused why={refused} />}
      <div className="git-buttons">
        <Remotes line={line} remote={remote} />
        <KitButton
          small
          className="git-long"
          off={!isReady}
          aria-label={busy ? undefined : t("git.choose.push", { remote })}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          data-next=""
          onClick={() => void pushTo()}
        >
          {busy ? (
            t("git.push.busy")
          ) : (
            <span className="git-line">
              <Phrase text="git.choose.push" code={{ remote }} />
            </span>
          )}
        </KitButton>
      </div>
    </div>
  );
}

/**
 * Pushes the branch of a project: a button that names what it sends and where, the question in its
 * place, and what came of it. Commits that only the remote has come in first, and a branch that follows
 * none goes to the remote that is chosen. Where a push has no place to go to, it says why.
 */
export const PushLine = (props: PushLineProps) => <Line key={props.project} {...props} />;

function Line(props: PushLineProps) {
  const { project, look, isQuiet = false, isMain = true, isInside, onAsk } = props;
  useLanguage();
  const line = usePush(project);
  const { known, status, target, pushed, form, busy, refused, isReady, ask, push, cancel } = line;
  const { clash, place, remote } = line;
  const follow = useFollow<HTMLDivElement>(form);
  const to = { remote: target?.remote ?? "", branch: target?.branch ?? "" };
  const common = { target: nameOf(to) };
  const isAsking = form === "asks";
  useEffect(() => {
    if (!isAsking) return;
    onAsk?.(true);
    return () => onAsk?.(false);
  }, [onAsk, isAsking]);
  if (isQuiet && UNSAID.has(form)) return null;
  return (
    <Part
      {...follow}
      {...{ project, look, isInside }}
      own="git-push"
      label={t("git.push.yes")}
      data-git="push"
      data-form={form}
    >
      {form === "unknown" &&
        (known.problem ? <Unread {...known} problem={known.problem} /> : <Quiet />)}
      {form === "nowhere" && status?.refused.push && (
        <p className="git-note">{tc(status.refused.push)}</p>
      )}
      {form === "nothing" && (
        <p className="git-note">
          <Phrase text="git.push.none" code={common} />
        </p>
      )}
      {form === "choose" && remote !== null && <Choice line={line} remote={remote} />}
      {form === "behind" && place && <Behind line={line} target={nameOf(place)} />}
      {form === "clash" && clash && <Conflict {...{ project, clash }} isPush />}
      {form === "pushed" && pushed && (
        <>
          <Came line={line} />
          <p className="git-said">
            <KitIcon name="check" size={14} />
            <span>
              <Phrase
                text={pushed.commits > 0 ? "git.push.done" : "git.push.none"}
                code={{ target: nameOf(pushed) }}
              />
            </span>
          </p>
        </>
      )}
      {form === "ready" && target && (
        <>
          <Came line={line} />
          {refused !== null && <Refused why={refused} />}
          <div className="git-buttons">
            <KitButton
              small
              className="git-long"
              // The parts of the sentence are boxes, and a name made of them has spaces between them.
              aria-label={t("git.push", { count: target.ahead, ...common })}
              off={!isReady}
              data-next=""
              onClick={ask}
            >
              <span className="git-line">
                <Phrase text="git.push" args={{ count: target.ahead }} code={common} />
              </span>
            </KitButton>
          </div>
        </>
      )}
      {form === "asks" && target && (
        <div
          className="git-ask"
          role="group"
          aria-label={t("git.push.ask", { count: target.ahead, ...to })}
          tabIndex={-1}
          data-next=""
          onKeyDown={(event) => {
            if (!isEscape(event) || busy) return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }}
        >
          <p>
            <Phrase text="git.push.ask" args={{ count: target.ahead }} code={to} />
          </p>
          {!target.follows && (
            <p className="git-note">
              <Phrase text="git.push.follows" code={common} />
            </p>
          )}
          <div className="git-buttons">
            <KitButton
              small
              kind={isMain ? "dark" : "plain"}
              off={!isReady}
              aria-busy={busy || undefined}
              aria-disabled={busy || undefined}
              onClick={() => void push()}
            >
              {t(busy ? "git.push.busy" : "git.push.yes")}
            </KitButton>
            {!busy && (
              <KitButton small onClick={cancel}>
                {t("git.push.no")}
              </KitButton>
            )}
          </div>
        </div>
      )}
    </Part>
  );
}
