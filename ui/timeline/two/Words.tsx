// The sentence on what both versions have in common, and the field for an answer in own words.
import type { FormEvent, RefObject } from "react";
import { isEscape } from "../../base/index.ts";
import { Refused } from "../../canvas/two/parts.tsx";
import { checksOf } from "../../canvas/two/say.ts";
import {
  chosenText,
  OWN,
  whoOf,
  type Asked,
  type Compared,
  type Two,
} from "../../canvas/two/use.ts";
import { keep } from "../../common/asks/answers.ts";
import { useKept } from "../../common/asks/use.ts";
import { KitButton, Source } from "../../kit/index.ts";
import { t, tc } from "../../l10n/index.ts";

/** The examples that both answer alike, and the checks of both. */
export function Agree({ two, compared }: { two: Two; compared: Compared }) {
  const same = two.rows.filter(({ state }) => state === "same");
  const checks = checksOf(two.sides);
  const [first] = same;
  const alike =
    same.length === 1
      ? t("two.agree.one", { input: first!.input, answer: first!.gives[0]!.text })
      : same.length > 1 && t("two.agree", { count: same.length });
  const passed =
    checks &&
    ("all" in checks
      ? t("two.pass.both", { count: checks.all })
      : checks.each
          .map((side) => t("two.pass", { agent: whoOf(side), ...side.checks! }))
          .join(" "));
  if (compared.of === null)
    return (
      <p className="tl-two-agree" role="status">
        {compared.problem ?? t("start.compare.running")}
      </p>
    );
  if (!alike && !passed) return null;
  return (
    <p className="tl-two-agree">
      {[alike, passed].filter(Boolean).join(" ")} {passed && <Source kind="confirmed" />}
    </p>
  );
}

export interface OwnProps {
  two: Two;
  asked: Asked;
  /** The words that say what was chosen. */
  mark: RefObject<HTMLParagraphElement | null>;
  /** The earlier moment that is looked at. */
  at: number | null;
  onLeave: () => void;
}

export function Own({ two, asked, mark, at, onLeave }: OwnProps) {
  const { request, isOpen } = asked;
  const { id, ended } = request;
  const { taken } = two;
  const words = useKept("words", id);
  const own = words.trim();
  if (taken)
    return taken.by === OWN ? (
      <p ref={mark} tabIndex={-1} className="tl-two-wrote">
        <b>{chosenText(taken)}</b> {taken.words !== "" && t("ask.quote", { words: taken.words })}
      </p>
    ) : null;
  // At an earlier moment nothing is known of an end that came later.
  if (!isOpen && (at === null || (ended !== null && ended.at <= at)))
    // It ended without an answer: the whole work was thrown away.
    return <p className="tl-two-wrote">{ended ? tc(ended.text) : t("two.gone")}</p>;
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (own !== "") two.combine(own);
  };
  const { off, ...now } = two.of(OWN);
  return (
    <form className="tl-two-own" onSubmit={send}>
      {two.refused?.by === OWN && <Refused className="tl-two-refused">{two.refused.why}</Refused>}
      <div>
        <input
          type="text"
          aria-label={t("card.own.label")}
          placeholder={t("two.own")}
          value={words}
          disabled={!two.isAsking}
          onChange={({ target }) => keep("words", id, target.value)}
          onKeyDown={(event) => {
            // The words stay for the next time.
            if (isEscape(event)) onLeave();
          }}
        />
        <KitButton {...now} off={off || own === ""} onClick={send}>
          {t("parts.field.send")}
        </KitButton>
      </div>
    </form>
  );
}
