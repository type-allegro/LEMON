// The bar of the request below the picture (SPEC.md 8.10): what goes into the folder, what was looked at,
// and the answers. When it is over the bar says so, and is not yellow.
import { useId } from "react";
import { Button } from "../../base/Button.tsx";
import { names } from "../../base/names.ts";
import { whenApplied } from "../../canvas/apply/Main.tsx";
import { AppliedFiles, overTitle } from "../../canvas/apply/Request.tsx";
import { Before, DiscardAsk, DiscardButton, MovedFolders } from "../../canvas/apply/Rest.tsx";
import type { Applying } from "../../canvas/apply/use.ts";
import { useTitle } from "../../cards/parts.tsx";
import { agentOf } from "../../common/asks/use.ts";
import { AgentMarks, KitButton, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useTimeline } from "../state.ts";

/** What was looked at, in one line where all is well. */
function Looked({ view: { rows, checks } }: { view: Applying }) {
  const is = (id: string) => rows.find((row) => row.id === id && row.ok === true);
  const count = checks?.code === "ask.checks.tests" ? Number(checks.args.count) : null;
  const isFree = count !== null && is("checks") && is("shared");
  // That nothing overlaps says too that the folder is as it was.
  const rest = rows.filter(({ id, ok }) =>
    isFree ? !["checks", "shared"].includes(id) && ok !== true : id !== "folder" || ok !== true,
  );
  return (
    <>
      {isFree && <span>{t("apply.page.tests.free", { count })}</span>}
      {rest.map(({ id, ok, title }) => (
        <span key={id} data-ok={ok ?? undefined}>
          {ok !== true && <KitIcon name={ok === null ? "info" : "triangle-alert"} size={15} />}
          {title}
        </span>
      ))}
    </>
  );
}

export interface BarProps {
  view: Applying;
  isChecking: boolean;
  isPicking: boolean;
  onPicking: (picking: boolean) => void;
  hasKeys: boolean;
}

export function Bar({ view, isChecking, isPicking, onPicking, hasKeys }: BarProps) {
  const name = useId();
  const { request, groups, chosen, isPart, isOpen, applied, left, before, stand, rest, moved } =
    view;
  const { answer, aside, again, later, discard } = view;
  const title = useTitle(request);
  const sum = [
    t("apply.page.changes", { count: chosen.groups.length }),
    t("apply.page.files", { count: chosen.files.length }),
  ].join(", ");
  return (
    <article
      className={names("tl-apply-bar", isOpen ? "cd-card" : "tl-apply-over")}
      data-request={request.id}
      data-keys={hasKeys || undefined}
      tabIndex={-1}
      aria-labelledby={name}
    >
      <div>
        <p className="tl-apply-who">
          <AgentMarks agents={request.agents ?? [request.agent]} mono={isOpen} named />
          <span>{agentOf(request)}</span>
        </p>
        <h3 id={name}>{isOpen ? title : overTitle(view, isChecking)}</h3>
      </div>
      <div className="tl-apply-text">
        <b>{sum}</b>
        <Looked view={view} />
        {before && !applied && <Before files={before} />}
      </div>
      {stand && (stand.why !== null || stand.is === "discarded") && (
        <div className="tl-apply-text tl-apply-left">
          {stand.why !== null && <span>{stand.why}</span>}
          {stand.is === "discarded" && <span>{t("apply.rest.stays")}</span>}
        </div>
      )}
      {applied && (
        <div className="tl-apply-text">
          <b>{whenApplied(view)}</b>
          {rest && <span>{rest.text}</span>}
          {rest?.see && (
            <button type="button" className="tl-linkb" onClick={rest.see}>
              {t("apply.rest.see")}
            </button>
          )}
        </div>
      )}
      {applied && (
        <div className="tl-apply-git">
          <AppliedFiles view={view} look="timeline" />
        </div>
      )}
      {(left ?? view.note) && (
        <div className="tl-apply-text tl-apply-left">
          {left && <span>{left}</span>}
          {view.note && <span>{view.note}</span>}
        </div>
      )}
      {discard?.isAsking ? (
        <DiscardAsk discard={discard} className="tl-apply-ask" />
      ) : isOpen ? (
        <div className="tl-apply-answers" role="group" aria-label={t("ask.answer")}>
          <Button
            kind="answer"
            keys={hasKeys ? "Alt A" : undefined}
            busy={answer.busy}
            off={answer.off}
            why={answer.why}
            onClick={answer.press}
          >
            {isPart
              ? t("apply.page.picked", { count: chosen.groups.length })
              : before
                ? t("apply.rest.apply")
                : t("apply.page.apply")}
          </Button>
          {aside && (
            <Button busy={aside.busy} off={aside.off} why={aside.why} onClick={aside.press}>
              {t("apply.aside")}
            </Button>
          )}
          {again && (
            <Button busy={again.busy} off={again.off} onClick={again.press}>
              {t("ask.apply.again")}
            </Button>
          )}
          {groups.length > 1 && (
            <Button
              off={!view.canChoose}
              onClick={() => {
                if (isPicking) view.chooseAll();
                onPicking(!isPicking);
              }}
            >
              {isPicking ? t("apply.page.all") : t("apply.page.one")}
            </Button>
          )}
          {discard && <DiscardButton discard={discard} />}
          {later && (
            <Button off={later.off} why={later.why} onClick={later.press}>
              {t("apply.page.notYet")}
            </Button>
          )}
        </div>
      ) : applied ? (
        <div className="tl-apply-answers">
          <KitButton onClick={() => useTimeline.getState().set({ page: null, tab: "changes" })}>
            {t("apply.page.see")}
          </KitButton>
        </div>
      ) : (
        (again ?? discard) && (
          <div className="tl-apply-answers" role="group" aria-label={t("ask.answer")}>
            {again && (
              <Button busy={again.busy} off={again.off} onClick={again.press}>
                {t("ask.apply.again")}
              </Button>
            )}
            {discard && <DiscardButton discard={discard} />}
          </div>
        )
      )}
      {applied && moved.length > 0 && (
        <div className="tl-apply-moved">
          <MovedFolders moved={moved} />
        </div>
      )}
      {(isOpen || stand) && view.refused && (
        <p className="tl-apply-refused" role="alert">
          <KitIcon name="triangle-alert" size={15} />
          <span>{view.refused}</span>
        </p>
      )}
    </article>
  );
}
