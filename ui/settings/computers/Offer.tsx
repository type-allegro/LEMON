// This computer shown to another one: where it is, and the code that is typed there.
import type { PairOffer } from "../../../shared/app.ts";
import { Button, useNow } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { Refusal } from "../Setting.tsx";
import { shownCode } from "./code.ts";
import { leftText } from "./left.ts";
import { cancelOffer, usePairing } from "./pairing.ts";
import type { Ids } from "./Ways.tsx";

function Left({ until }: { until: number }) {
  const time = useNow((now) => leftText(until - now));
  // A screen reader reads it when it is asked, and not each second.
  return (
    <p role="timer" aria-live="off">
      {t("computers.left", { time })}
    </p>
  );
}

export function Offer({ offer, title, ids }: { offer: PairOffer; title: string; ids: Ids }) {
  const { addresses, code, until } = offer;
  const { doing, problem } = usePairing();
  const ready = useHostReady();
  const isGoing = doing === "cancel";
  return (
    <>
      <b id={ids.name}>{title}</b>
      <div id={ids.what}>
        <p>{t("computers.add.how")}</p>
        <dl className="settings-pairs">
          <dt>{t("computers.address")}</dt>
          <dd>
            {addresses.map((address, i) => (
              <div key={address}>
                {i > 0 && `${t("computers.or")} `}
                <code>{address}</code>
              </div>
            ))}
          </dd>
          <dt>{t("computers.code")}</dt>
          <dd>
            <code className="settings-code" aria-hidden="true">
              {shownCode(code)}
            </code>
            {/* Letter by letter: it is no word. */}
            <span className="ui-unseen">{[...code].join(" ")}</span>
          </dd>
        </dl>
      </div>
      <Refusal>{problem && whyNot(problem)}</Refusal>
      <div className="settings-question-buttons">
        <Button busy={isGoing} off={!ready && !isGoing} onClick={() => void cancelOffer()}>
          {t("computers.cancel")}
        </Button>
        <Left until={until} />
      </div>
    </>
  );
}
