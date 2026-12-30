// The two ways to pair, and the one that is open in their place (docs/desktop.md section 14.13).
import { useEffect, useId, useRef, type RefObject } from "react";
import { Button } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { Refusal } from "../Setting.tsx";
import { Join } from "./Join.tsx";
import { Offer } from "./Offer.tsx";
import { enterCode, leave, openOffer, usePairing } from "./pairing.ts";

/** The names of the part and of what describes it, for a screen reader that comes to it. */
export interface Ids {
  name: string;
  what: string;
}

/** What stands in the place of the two buttons. `again`: they are there for `Pair again`. */
type Open = "offer" | "join" | "again" | null;

export function Ways({ again }: { again: RefObject<HTMLButtonElement | null> }) {
  const offer = useShell((shell) => shell.offer);
  const ready = useHostReady();
  const { replace, isEntering, doing, problem, isEnded } = usePairing();
  const open: Open = offer ? "offer" : isEntering ? "join" : replace ? "again" : null;
  const id = useId();
  const ids: Ids = { name: `${id}-name`, what: `${id}-what` };
  const box = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const enter = useRef<HTMLButtonElement>(null);

  const was = useRef<{ open: Open; of?: string }>({ open, of: replace?.ref });
  useEffect(() => {
    const before = was.current;
    was.current = { open, of: replace?.ref };
    if (before.open === open && before.of === replace?.ref) return;
    const at = document.activeElement;
    // What had the focus went away with what was open, or the person is somewhere else by now.
    const isHere = at?.contains(box.current) || box.current?.contains(at);
    if (open === "again") return box.current?.focus();
    if (!isHere) return;
    if (open === "join") return box.current?.querySelector("input")?.focus();
    if (open === "offer" || !usePairing.getState().isCancelled) return box.current?.focus();
    const back = { offer: add, join: enter, again }[before.open ?? "again"];
    back.current?.focus();
  }, [open, replace?.ref, again]);

  const title = replace && t("computers.again.of", { computer: replace.name });
  const isBusy = doing !== null;
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={open ? undefined : t("computers.ways")}
      aria-labelledby={open ? ids.name : undefined}
      aria-describedby={open ? ids.what : undefined}
      className="settings-question settings-pairing"
    >
      {open === "offer" && offer ? (
        <Offer offer={offer} title={title ?? t("computers.add")} ids={ids} />
      ) : open === "join" ? (
        <Join title={title ?? t("computers.enter")} ids={ids} />
      ) : (
        <>
          {title && <b id={ids.name}>{title}</b>}
          {title && <p id={ids.what}>{t("computers.again.note")}</p>}
          <div className="settings-question-buttons settings-ways">
            <Button
              ref={add}
              kind="quiet"
              icon="plus"
              busy={doing === "offer"}
              off={!ready}
              onClick={() => void openOffer()}
            >
              {t("computers.add")}
            </Button>
            <Button ref={enter} kind="quiet" icon="key" off={!ready || isBusy} onClick={enterCode}>
              {t("computers.enter")}
            </Button>
            {title && (
              <Button kind="quiet" off={isBusy} onClick={leave}>
                {t("computers.cancel")}
              </Button>
            )}
          </div>
          <Refusal>{problem && whyNot(problem)}</Refusal>
        </>
      )}
      <div role="status">{isEnded && <p>{t("computers.ended")}</p>}</div>
    </div>
  );
}
