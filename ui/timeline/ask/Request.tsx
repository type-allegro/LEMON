// The whole request above the two rows (SPEC.md 8.4): who asks and since when, what for, and all that is
// known of it.
import { useId, type Ref } from "react";
import { duration, names } from "../../base/index.ts";
import { Known, useTitle } from "../../cards/parts.tsx";
import { Asked as What, factsOf } from "../../cards/tool.tsx";
import { Sentence } from "../../common/asks/frame.tsx";
import { agentOf } from "../../common/asks/use.ts";
import { Quote } from "../../common/asks/words.tsx";
import { AgentMarks, LOOK, minutesPassed } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { usePlace, Where } from "../../where/index.ts";
import type { Asked } from "./use.ts";
import "../../cards/tokens.css";
import "../../cards/cards.css";

const MINUTE = 60_000;

/** `2분째 멈춤`, and from an hour on `1시간 5분 멈춤`. Nothing in the first minute. */
const pausedFor = (minutes: number) =>
  minutes >= 1 &&
  t("two.paused", { time: minutes < 60 ? minutesPassed(minutes) : duration(minutes * MINUTE) });

/** The first of the steps that wait, and how many more there are. */
const waitingWords = ([first, ...more]: readonly string[]): string[] =>
  first === undefined
    ? []
    : [
        [first, more.length > 0 && t("time.past.more", { count: more.length })]
          .filter(Boolean)
          .join(" "),
      ];

export interface RequestProps {
  ref: Ref<HTMLDivElement>;
  asked: Asked;
  minutes: number;
  waiting: readonly string[];
}

export function Request({ ref, asked: { request, detail }, minutes, waiting }: RequestProps) {
  const name = useId();
  const title = useTitle(request);
  const feature = useData(({ plans }) => {
    const plan = plans[request.project];
    const own = plan?.steps.find(({ id }) => id === request.step)?.feature;
    return plan?.features.find(({ id }) => id === own)?.name ?? null;
  });
  const dangers = detail.risk.filter(({ severity }) => severity === "danger");
  // The reason stands below the title.
  const facts = factsOf(detail, waitingWords(waiting)).filter(({ id }) => id !== "reason");
  const paused = pausedFor(minutes);
  return (
    <div ref={ref} className={names("cd", LOOK.timeline, "tl-ask-request")}>
      <article
        className={names("cd-card", "tl-ask-card", dangers.length > 0 && "cd-danger")}
        data-request={request.id}
        aria-labelledby={name}
      >
        <p className="tl-ask-who">
          <AgentMarks agents={request.agents ?? [request.agent]} size={18} mono named />
          <span>{[agentOf(request), feature].filter(Boolean).join(", ")}</span>
          <Where place={usePlace(request.id)} />
          {paused && <b>{paused}</b>}
        </p>
        <div className="tl-ask-about">
          <div>
            <h2 id={name}>{title}</h2>
            {detail.reason && (
              <p className="tl-ask-why">
                <Quote>{detail.reason}</Quote>
              </p>
            )}
            <What detail={detail} isWhole />
            {dangers.map(({ id, text }) => (
              <p key={id} className="tl-ask-danger">
                <Sentence said={text} />
              </p>
            ))}
          </div>
          <Known rows={facts} />
        </div>
      </article>
    </div>
  );
}
