// What a partial approval left out (docs/inside.md section 5, docs/canvas-timeline.md section 14), and
// the folders that were moved aside for a result (docs/inside.md section 10): the parts that the pages
// of both screens and the card of a request share.
import { useId, useRef, useState } from "react";
import { Button } from "../../base/Button.tsx";
import { isEscape } from "../../base/Field.tsx";
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { useStill, type Reply } from "../../cards/use.ts";
import { focusWhenMade } from "../../common/asks/focus.ts";
import { KitIcon } from "../../kit/KitIcon.tsx";
import { t } from "../../l10n/index.ts";
import type { CodeRunRest } from "../../../shared/coderun.ts";
import type { Moved } from "./done.ts";
import "./rest.css";

/** So many names are listed; how many more there are is said. */
const LISTED = 200;

/** The files of the same work that were applied before: how many, and their names after a press. */
export function Before({ files }: { files: readonly string[] }) {
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  if (files.length === 0) return null;
  return (
    <div className="ap-before">
      <button
        type="button"
        className="ap-count"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={() => setOpen(!isOpen)}
      >
        <KitIcon name={isOpen ? "chevron-down" : "chevron-right"} size={14} />
        {t("apply.rest.before", { count: files.length })}
      </button>
      {isOpen && (
        <ul id={id} className="ap-names">
          {files.slice(0, LISTED).map((path) => (
            <li key={path}>
              <Cut>
                <code>{path}</code>
              </Cut>
            </li>
          ))}
          {files.length > LISTED && (
            <li>{t("changes.files.more", { count: files.length - LISTED })}</li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Where each folder went that stood in the way. */
export function MovedFolders({ moved }: { moved: readonly Moved[] }) {
  if (moved.length === 0) return null;
  return (
    <div className="ap-moved">
      <p>{t("apply.moved", { count: moved.length })}</p>
      <ul className="ap-names">
        {moved.map(({ from, to }) => (
          <li key={from}>
            <Cut>
              <code>{from}</code>
            </Cut>
            <b>
              <KitIcon name="arrow-right" size={13} />
              <span className="ui-unseen">{t("apply.moved.now")}</span>
              <Cut>
                <code>{to}</code>
              </Cut>
            </b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Discarding a rest: the button asks once in its place, and only the answer to that is sent. */
export function useDiscard(rest: CodeRunRest | null, run: string, reply: Reply) {
  const [isAsking, setAsking] = useState(false);
  /** The question was closed with the keys or its button, and the focus goes back to where it was asked. */
  const [isBack, setBack] = useState(false);
  // The second press of a double click must not be the answer.
  const isStill = useStill(isAsking ? "asks" : "");
  if (!rest) return null;
  const now = reply.of("discard");
  return {
    count: rest.files.length,
    isAsking,
    isBack,
    busy: now.busy,
    off: now.off,
    why: now.why,
    isStill,
    ask: () => setAsking(true),
    cancel: () => {
      setAsking(false);
      setBack(true);
    },
    press: () => reply.press("discard", () => reply.send("coderun.reject", { run })),
  };
}
export type Discarding = NonNullable<ReturnType<typeof useDiscard>>;

export const DiscardButton = ({ discard }: { discard: Discarding }) => (
  <Button
    ref={discard.isBack ? focusWhenMade : undefined}
    off={discard.off}
    why={discard.why}
    onClick={discard.ask}
  >
    {t("apply.rest.discard")}
  </Button>
);

/** The question in the place of the answers. The focus is on the button that changes nothing. */
export function DiscardAsk({ discard, className }: { discard: Discarding; className?: string }) {
  const { count, busy, off, why, isStill, cancel, press } = discard;
  const text = useId();
  const box = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={box}
      className={names("ap-ask", className)}
      role="group"
      aria-labelledby={text}
      onKeyDown={(event) => {
        if (!isEscape(event) || busy) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
    >
      <p id={text}>{t("apply.rest.discard.ask", { count })}</p>
      <Button kind="danger" busy={busy} off={off || (!isStill && !busy)} why={why} onClick={press}>
        {t("apply.rest.discard")}
      </Button>
      <Button ref={focusWhenMade} off={busy} onClick={cancel}>
        {t("start.task.cancel")}
      </Button>
    </div>
  );
}
