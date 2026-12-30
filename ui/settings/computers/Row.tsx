import { useEffect, useId, useRef, useState, type Ref, type RefObject } from "react";
import type { Computer } from "../../../shared/bridge.ts";
import type { Problem } from "../../bridge.ts";
import { Button, Cut, names } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { Refusal } from "../Setting.tsx";
import { pairAgain, removeComputer, usePairing } from "./pairing.ts";
import { saidOf } from "./state.ts";

/** `Remove`: the question stands in the row, and the other computer keeps this one. */
function Question({
  computer,
  onClose,
  onRemoved,
  ref,
}: {
  computer: Computer;
  onClose: () => void;
  onRemoved: () => void;
  ref: Ref<HTMLDivElement>;
}) {
  const [isGoing, setGoing] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const ready = useHostReady();
  const id = useId();
  const remove = async () => {
    setGoing(true);
    setProblem(null);
    const refused = await removeComputer(computer);
    if (refused === null) return onRemoved();
    setGoing(false);
    setProblem(refused);
  };
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-labelledby={`${id}-ask`}
      aria-describedby={`${id}-what`}
      className="settings-question"
    >
      <b id={`${id}-ask`}>{t("computers.remove.ask", { computer: computer.name })}</b>
      <p id={`${id}-what`}>{t("computers.remove.note")}</p>
      <Refusal>{problem && whyNot(problem)}</Refusal>
      <div className="settings-question-buttons">
        <Button off={isGoing} onClick={onClose}>
          {t("computers.cancel")}
        </Button>
        <Button kind="danger" busy={isGoing} off={!ready && !isGoing} onClick={() => void remove()}>
          {t(isGoing ? "computers.remove.going" : "computers.remove")}
        </Button>
      </div>
    </div>
  );
}

export function Row({
  computer,
  again,
  onRemoved,
}: {
  computer: Computer;
  again: RefObject<HTMLButtonElement | null>;
  onRemoved: () => void;
}) {
  const { name, address } = computer;
  const { state, seen, why } = saidOf(computer);
  const isRefused = computer.state === "refused";
  const ready = useHostReady();
  const isOffered = useShell((shell) => shell.offer !== null);
  const isPairing = usePairing(({ doing }) => doing !== null) || isOffered;
  const [isAsked, setAsked] = useState(false);
  const question = useRef<HTMLDivElement>(null);
  const show = useRef<HTMLButtonElement>(null);
  const was = useRef(isAsked);
  useEffect(() => {
    if (was.current !== isAsked) (isAsked ? question : show).current?.focus();
    was.current = isAsked;
  }, [isAsked]);
  return (
    <li>
      <header>
        <div>
          <Cut>
            <b>{name}</b>
          </Cut>
          <span className={names(isRefused && "settings-refused-state")}>{state}</span>
          {seen && <span>{seen}</span>}
        </div>
        {!isAsked && (
          <span className="settings-buttons">
            {isRefused && (
              <Button
                aria-label={t("computers.again.of", { computer: name })}
                off={!ready || isPairing}
                why={isPairing ? t("computers.again.off") : undefined}
                onClick={({ currentTarget }) => {
                  again.current = currentTarget;
                  pairAgain(computer);
                }}
              >
                {t("computers.again")}
              </Button>
            )}
            <Button
              ref={show}
              aria-label={t("computers.remove.of", { computer: name })}
              off={!ready}
              onClick={() => setAsked(true)}
            >
              {t("computers.remove")}
            </Button>
          </span>
        )}
      </header>
      <code>{address}</code>
      {why && <p className="settings-refusal">{why}</p>}
      {isAsked && (
        <Question
          ref={question}
          computer={computer}
          onClose={() => setAsked(false)}
          onRemoved={onRemoved}
        />
      )}
    </li>
  );
}
