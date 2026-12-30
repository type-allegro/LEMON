// The address and the code that another computer shows, typed here.
import { useEffect, useRef } from "react";
import { Button, isComposed, TextField } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { Refusal } from "../Setting.tsx";
import { join, leave, typeIn, usePairing } from "./pairing.ts";
import type { Ids } from "./Ways.tsx";

export function Join({ title, ids }: { title: string; ids: Ids }) {
  const { address, code, doing, problem, isShort } = usePairing();
  const ready = useHostReady();
  const isGoing = doing === "join";
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);
  const pair = useRef<HTMLButtonElement>(null);
  /** The field in which Enter was pressed. */
  const from = useRef<HTMLElement | null>(null);

  const send = () => {
    if (!ready || isGoing) return;
    const at = document.activeElement;
    from.current = at === first.current || at === second.current ? (at as HTMLElement) : null;
    const missing = join();
    if (missing) (missing === "address" ? first : second).current?.focus();
  };
  useEffect(() => {
    // The fields are off while it is asked. A refusal gives the focus back to the one it came from.
    if (isGoing) {
      if (from.current) pair.current?.focus();
    } else if (document.activeElement === pair.current) from.current?.focus();
  }, [isGoing]);
  useEffect(() => {
    // The dialog around the page hears Escape at the document, before any element inside it.
    const hear = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isComposed(event)) return;
      if (!(event.target instanceof Node) || !box.current?.contains(event.target)) return;
      event.preventDefault();
      leave();
    };
    window.addEventListener("keydown", hear, { capture: true });
    return () => window.removeEventListener("keydown", hear, { capture: true });
  }, []);

  const field = { hint: "", disabled: isGoing, onSend: send } as const;
  return (
    <div ref={box} className="settings-join">
      <b id={ids.name}>{title}</b>
      <p id={ids.what}>{t("computers.enter.how")}</p>
      <div className="settings-pairs">
        <label htmlFor={`${ids.name}-address`}>{t("computers.address")}</label>
        <TextField
          {...field}
          ref={first}
          id={`${ids.name}-address`}
          label={t("computers.address")}
          value={address}
          onType={(text) => typeIn({ address: text })}
        />
        <label htmlFor={`${ids.name}-code`}>{t("computers.code")}</label>
        <TextField
          {...field}
          ref={second}
          id={`${ids.name}-code`}
          className="settings-typed-code"
          label={t("computers.code")}
          value={code}
          onType={(text) => typeIn({ code: text })}
        />
      </div>
      <Refusal>{isShort ? t("computers.enter.letters") : problem && whyNot(problem)}</Refusal>
      <div className="settings-question-buttons">
        <Button ref={pair} kind="main" busy={isGoing} off={!ready && !isGoing} onClick={send}>
          {t(isGoing ? "computers.pairing" : "computers.pair")}
        </Button>
        <Button off={isGoing} onClick={leave}>
          {t("computers.cancel")}
        </Button>
      </div>
    </div>
  );
}
