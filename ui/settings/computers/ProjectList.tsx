// The projects that this computer and a paired one both have (docs/desktop.md section 14.13): where the
// plan of each lives, and the choice where both have one.
import { useEffect, useId, useMemo, useRef, type ReactNode, type Ref } from "react";
import { Button, Cut } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useFar } from "../../state/far.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { usePlans } from "../../timeline/day/plans.ts";
import { Refusal } from "../Setting.tsx";
import {
  askKeep,
  followPlans,
  forget,
  keepPlan,
  rowsOf,
  sharedOf,
  useAsked,
  type Kept,
  type Line,
} from "./projects.ts";
import { momentText } from "./state.ts";

/** A sentence with a name in it. A long name ends with dots, and the sentence stays whole. */
function Named({ name, children }: { name: string; children: string }): ReactNode {
  const at = children.lastIndexOf(name);
  if (at < 0) return children;
  return (
    <>
      {children.slice(0, at)}
      <Cut>{name}</Cut>
      {children.slice(at + name.length)}
    </>
  );
}

/** Which plan stays: it stands in the line, and both ends are one press away. */
function Question({
  project,
  line,
  ref,
}: {
  project: string;
  line: Line;
  ref: Ref<HTMLDivElement>;
}) {
  const { keep, isGoing, problem } = useAsked();
  const ready = useHostReady();
  const id = useId();
  const { name } = line.computer;
  const theirs = line.theirs[0]?.plan.title ?? "";
  const own = line.own?.title ?? "";
  const ask =
    keep === "here"
      ? t("computers.project.ask.here")
      : t("computers.project.ask.there", { computer: name });
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-label={ask}
      aria-describedby={`${id}-what`}
      className="settings-question"
    >
      <b>
        <Named name={name}>{ask}</Named>
      </b>
      <p id={`${id}-what`}>
        <Named name={name}>
          {keep === "here"
            ? t("computers.project.what.here", { plan: own, other: theirs, computer: name })
            : t("computers.project.what.there", { plan: theirs, other: own, computer: name })}
        </Named>
      </p>
      <Refusal>{problem && whyNot(problem)}</Refusal>
      <div className="settings-question-buttons">
        <Button off={isGoing} onClick={forget}>
          {t("computers.cancel")}
        </Button>
        <Button
          kind="main"
          busy={isGoing}
          off={!ready && !isGoing}
          onClick={() => void keepPlan(project, line)}
        >
          {t(isGoing ? "computers.project.keeping" : "computers.project.keep")}
        </Button>
      </div>
    </div>
  );
}

function OfComputer({ project, line }: { project: string; line: Line }) {
  const { computer, has, away, plan } = line;
  const { name } = computer;
  const ready = useHostReady();
  const isNamed = useShell((shell) => shell.self !== null);
  const id = useId();
  const canChoose = plan === "both" && away === null;
  const isAsked = useAsked((asked) => asked.line === line.key) && canChoose;
  const isGoing = useAsked((asked) => asked.isGoing);
  const place = useRef<HTMLLIElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const buttons = { here: useRef<HTMLButtonElement>(null), there: useRef<HTMLButtonElement>(null) };
  /** The one that was pressed. The focus goes back there. */
  const pressed = useRef<Kept>("here");
  const was = useRef(isAsked);
  useEffect(() => {
    if (was.current === isAsked) return;
    was.current = isAsked;
    if (isAsked) question.current?.focus();
    // Once there is one plan, the buttons are gone with the question.
    else if (document.activeElement === document.body)
      (buttons[pressed.current].current ?? place.current)?.focus();
  });
  useEffect(() => {
    // The question has its answer: one plan gave way, here or at the other window.
    if (!canChoose && useAsked.getState().line === line.key) forget();
  }, [canChoose, line.key]);

  const said =
    has === "unread"
      ? t("computers.project.unread", { computer: name })
      : has === "nothing"
        ? t("computers.project.missing", { computer: name })
        : t("computers.project.also", { computer: name });
  const keepButton = (keep: Kept, text: string, off = false) => (
    <Button
      ref={buttons[keep]}
      aria-label={text}
      off={!ready || isGoing || off}
      onClick={() => {
        pressed.current = keep;
        askKeep(line.key, keep);
      }}
    >
      <span>
        <Named name={name}>{text}</Named>
      </span>
    </Button>
  );
  return (
    <li
      ref={place}
      tabIndex={-1}
      // The focus comes here once there is one plan: what the line says then is its name.
      aria-labelledby={id}
      data-quiet={away !== null || has === "unread" || undefined}
    >
      <p id={id}>
        <span>
          <Named name={name}>{said}</Named>
        </span>
        {plan === "there" ? (
          <span>
            <Named name={name}>{t("computers.project.plan.there", { computer: name })}</Named>
          </span>
        ) : (
          plan && <span>{t(`computers.project.plan.${plan}`)}</span>
        )}
        {away !== null && <span>{t("computers.project.asOf", { at: momentText(away) })}</span>}
      </p>
      {has === "nothing" && <p>{t("computers.project.missing.why")}</p>}
      {isAsked ? (
        <Question ref={question} project={project} line={line} />
      ) : (
        canChoose && (
          <div className="settings-question-buttons">
            {keepButton("here", t("computers.project.keep.here"), !isNamed)}
            {keepButton("there", t("computers.project.keep.there", { computer: name }))}
          </div>
        )
      )}
    </li>
  );
}

function List() {
  const projects = useData((data) => data.projects);
  const computers = useShell((shell) => shell.computers);
  const far = useFar();
  const shared = useMemo(() => sharedOf(projects, far).map(({ id }) => id), [projects, far]);
  const plans = usePlans(shared);
  const rows = rowsOf(projects, computers, far, plans);
  const id = useId();
  useEffect(() => followPlans(), []);
  useEffect(
    () => () => {
      if (!useAsked.getState().isGoing) forget();
    },
    [],
  );
  return (
    <div role="group" aria-labelledby={id} className="settings-projects">
      <h3 id={id}>{t("computers.projects")}</h3>
      {rows.length === 0 ? (
        <p>{t("computers.projects.none")}</p>
      ) : (
        <ul>
          {rows.map(({ project, lines }) => (
            <li key={project.id}>
              <header>
                <Cut>
                  <b>{project.name}</b>
                </Cut>
                {project.above !== null && (
                  <Cut>
                    <small>{project.above}</small>
                  </Cut>
                )}
              </header>
              <ul>
                {lines.map((line) => (
                  <OfComputer key={line.key} project={project.id} line={line} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Shown while a computer is paired, once the projects of this one are known. */
export function Projects() {
  const isPaired = useShell((shell) => shell.computers.length > 0);
  const isKnown = useData((data) => data.state === "ready");
  return isPaired && isKnown ? <List /> : null;
}
