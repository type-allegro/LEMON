// The request at the right of the canvas (SPEC.md 7.8 and chapter 9), what became of it, and below it
// what was looked at.
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { Button } from "../../base/Button.tsx";
import { Frame } from "../../cards/frame.tsx";
import { Known, Source, useTitle } from "../../cards/parts.tsx";
import { Sentence } from "../../common/asks/frame.tsx";
import { CommitBox, folderOfResult } from "../../git/index.ts";
import { KitIcon, Lines, StateMark, type Look } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { Before, DiscardAsk, DiscardButton, MovedFolders } from "./Rest.tsx";
import type { Applying } from "./use.ts";

export interface RequestProps {
  view: Applying;
  /** The person came to it from the page of another result, so the focus goes with it. */
  byPerson: boolean;
}

export function Request({ view, byPerson }: RequestProps) {
  const { request, number, chosen, isPart, isNone, sums, checks, left, before } = view;
  const { answer, aside, again, later, discard } = view;
  const title = useTitle(request);
  const count = chosen.files.length;
  // The answer that was given is off, and the focus would go on to the last file beside the card. It
  // waits here for what comes in the place of the request.
  const asideOff = aside?.off;
  useLayoutEffect(() => {
    const now = document.activeElement;
    if ((answer.off || asideOff) && now?.matches(".cd-end button:disabled"))
      now.closest<HTMLElement>("article[data-request]")?.focus({ preventScroll: true });
  }, [answer.off, asideOff]);
  return (
    <Frame
      request={request}
      number={number}
      byPerson={byPerson}
      title={title}
      isDown
      hasKeys
      refused={view.refused}
      note={view.note}
      answers={
        discard?.isAsking ? (
          <DiscardAsk discard={discard} />
        ) : (
          <>
            <Button
              kind="answer"
              keys="Alt A"
              busy={answer.busy}
              off={answer.off}
              why={answer.why}
              onClick={answer.press}
            >
              {isPart
                ? t("apply.page.only", { count: chosen.groups.length })
                : before
                  ? t("apply.rest.apply")
                  : t("ask.apply", { count })}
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
            {discard && <DiscardButton discard={discard} />}
            {later && (
              <Button off={later.off} why={later.why} onClick={later.press}>
                {t("ask.later")}
              </Button>
            )}
          </>
        )
      }
    >
      {!isNone && <p>{t("card.apply.text", { count })}</p>}
      {before && <Before files={before} />}
      <Known
        rows={[
          sums.added + sums.removed > 0 && {
            id: "lines",
            name: t("card.row.lines"),
            value: <Lines added={sums.added} removed={sums.removed} />,
          },
          checks && {
            id: "checks",
            name: t("card.row.tests"),
            value: (
              <>
                <Sentence said={checks} />{" "}
                {checks.code !== "ask.checks.failed" && <Source of="verified" />}
              </>
            ),
          },
          { id: "undo", name: t("ask.row.undo"), value: t("card.apply.undo") },
        ]}
      />
      {left && (
        <ul className="cd-notes">
          <li>
            <KitIcon name="info" />
            <span>{left}</span>
          </li>
        </ul>
      )}
    </Frame>
  );
}

/** The words over the result once it is in the folder. */
export function doneTitle({ isPart, branch }: Pick<Applying, "isPart" | "branch">): string {
  if (isPart) return t("apply.page.done.part");
  return branch === null ? t("apply.page.done.project") : t("apply.page.done", { branch });
}

/**
 * The commit of the files that were applied, and the push after it (docs/inside.md section 7). The host
 * says which files these are a moment after it applied them.
 */
export function AppliedFiles({
  view: { applied, request, title },
  look,
  isMain,
}: {
  view: Pick<Applying, "applied" | "request" | "title">;
  look: Look;
  /** False where another part of the same place has the dark button. */
  isMain?: boolean;
}) {
  const files = applied?.files ?? [];
  if (files.length === 0) return null;
  return (
    <CommitBox
      project={folderOfResult(request)}
      files={files}
      title={title}
      look={look}
      isMain={isMain}
    />
  );
}

export interface AfterProps {
  view: Applying;
  isChecking: boolean;
}

/** What stands over the result when no request of it is open. */
export function overTitle(view: Applying, isChecking: boolean): string {
  if (view.applied) return doneTitle(view);
  return view.stand?.title ?? (isChecking ? t("start.work.checking") : t("apply.gone"));
}

/** In the place of the request when it is over, or when a rest cannot be answered now. */
export function After({ view, isChecking }: AfterProps) {
  const { applied, stand, before, rest, moved, again, discard } = view;
  const name = useId();
  const card = useRef<HTMLElement>(null);
  // The button that was pressed went with the request, before the host says what it applied. The way on
  // is in this card, not at the last file beside it.
  useEffect(() => {
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  }, []);
  return (
    <article ref={card} className="cd-card cv-apply-after" tabIndex={-1} aria-labelledby={name}>
      <h3 id={name}>{overTitle(view, isChecking)}</h3>
      {stand && (
        <>
          {stand.why !== null && <p>{stand.why}</p>}
          {stand.is === "discarded" && <p>{t("apply.rest.stays")}</p>}
          {before && <Before files={before} />}
          {view.refused !== null && (
            <p className="cd-refused" role="alert">
              <KitIcon name="triangle-alert" size={14} />
              <span>{view.refused}</span>
            </p>
          )}
          {discard?.isAsking ? (
            <DiscardAsk discard={discard} />
          ) : (
            (again ?? discard) && (
              <div className="cv-apply-ways" role="group" aria-label={t("ask.answer")}>
                {again && (
                  <Button busy={again.busy} off={again.off} onClick={again.press}>
                    {t("ask.apply.again")}
                  </Button>
                )}
                {discard && <DiscardButton discard={discard} />}
              </div>
            )
          )}
        </>
      )}
      {applied && (
        <>
          <MovedFolders moved={moved} />
          <AppliedFiles view={view} look="canvas" />
          {rest && (
            <div className="ap-rest">
              <p>{rest.text}</p>
              {rest.see && (
                <Button className="ap-see" onClick={rest.see}>
                  {t("apply.rest.see")}
                </Button>
              )}
            </div>
          )}
          <p className="cv-apply-undo">{t("apply.page.undo")}</p>
        </>
      )}
    </article>
  );
}

export const Rows = ({ rows }: Pick<Applying, "rows">) => (
  <ul className="cv-apply-rows">
    {rows.map(({ id, ok, title, note }) => (
      <li key={id} data-ok={ok ?? undefined}>
        {ok ? (
          <StateMark state="done" />
        ) : (
          <KitIcon name={ok === null ? "info" : "triangle-alert"} />
        )}
        <p>
          <b>{title}</b>
          {note !== undefined && <span>{note}</span>}
        </p>
      </li>
    ))}
  </ul>
);
