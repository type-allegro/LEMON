// The applied card in `My turn` (docs/canvas-timeline.md section 14): it stands in the place of the
// request that was pressed there, with the commit of the files and the push. It is for what the person
// has just done, waits for no answer and has no yellow.
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { announce } from "../../base/Announcer.tsx";
import { Cut } from "../../base/Tooltip.tsx";
import { isFresh, isNewOf, putAway, useKept, type Done } from "../../canvas/apply/done.ts";
import { AppliedFiles, doneTitle } from "../../canvas/apply/Request.tsx";
import { MovedFolders } from "../../canvas/apply/Rest.tsx";
import { goOn } from "../../cards/use.ts";
import { useAbout, useBranch } from "../../common/asks/use.ts";
import { AgentMarks, clockTime } from "../../kit/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";

const NONE: readonly Done[] = [];

/**
 * What was applied in the project on screen and still stands in `My turn`, and whether a card there says
 * or has said that a request was applied.
 */
export function useApplied(): { applied: readonly Done[]; isSaid: (request: string) => boolean } {
  const project = useView((view) => view.project);
  const { done: all, said } = useKept();
  const requests = useData((data) => data.requests);
  const own = all.filter(({ request }) => request.project === project);
  const over = own.filter((one) => requests.some((request) => isNewOf(one, request)));
  const gone = over.map(({ run }) => run).join("\n");
  useEffect(() => {
    if (gone !== "") for (const run of gone.split("\n")) putAway(run);
  }, [gone]);
  return {
    applied: own.length === over.length ? NONE : own.filter((one) => !over.includes(one)),
    isSaid: (id) => said.includes(id) || all.some(({ request }) => request.id === id),
  };
}

export interface DoneCardProps {
  done: Done;
  /** False while a request in the column has the button that comes first. */
  isMain: boolean;
}

export function DoneCard({ done, isMain }: DoneCardProps) {
  const { run, request, files, isPart, at, moved } = done;
  const branch = useBranch(request);
  const title = useAbout(request) ?? tc(request.title);
  const heading = doneTitle({ isPart, branch });
  const name = useId();
  const card = useRef<HTMLElement>(null);
  // Before the list of the requests looks for the next one, which has gone with the pressed button.
  useLayoutEffect(() => {
    if (!isFresh(run)) return;
    const now = document.activeElement;
    const isPressed = now?.closest(`[data-request="${CSS.escape(request.id)}"]`);
    if (now === null || now === document.body || isPressed)
      card.current?.focus({ preventScroll: true });
    // The keys work from everywhere: the focus stays there, and what was done is said.
    else announce(heading);
  }, [run, request.id, heading]);
  return (
    <article
      ref={card}
      className="tl-applied"
      tabIndex={-1}
      aria-labelledby={name}
      data-applied={run}
    >
      <div className="tl-who">
        <AgentMarks agents={request.agents ?? [request.agent]} size={16} named />
        <Cut>{title}</Cut>
        <b>{clockTime(at)}</b>
      </div>
      <h3 id={name}>{heading}</h3>
      <MovedFolders moved={moved} />
      <AppliedFiles
        view={{ applied: { at, files }, request, title }}
        look="timeline"
        isMain={isMain}
      />
      <div className="tl-answers">
        <button
          type="button"
          className="tl-linkb"
          onClick={() => {
            goOn(card.current?.closest<HTMLElement>("[data-region]") ?? null, {
              id: request.id,
              place: 0,
            });
            putAway(run);
          }}
        >
          {t("time.changed.seen")}
        </button>
      </div>
    </article>
  );
}
