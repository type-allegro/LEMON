// The card of one version: whose it is and when it was done, what its agent says of it, what it gives
// for each example, its code, and the button that takes it.
import { useMemo } from "react";
import type { CallId } from "../../../shared/app.ts";
import { lasted, names } from "../../base/index.ts";
import { Told } from "../../common/asks/words.tsx";
import type { CodeLine } from "../../common/code/lines.ts";
import { AgentMarks, clockTime, CodeLines, KitButton, Source } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useScene } from "../../scene/use.ts";
import { useData } from "../../state/data.ts";
import { placeIn, placesAt, shortOf, widened } from "./code.ts";
import { Given, Refused, WholeCode } from "./parts.tsx";
import { callsOf, endOf, type Side } from "./say.ts";
import { nameOf, whoOf, type Asked, type Compared, type Two } from "./use.ts";

/** As many lines as the card has room for where the reference has its calendar and its code. */
const ROOM = 15;

/** When the agents of each version ended their last step before the question. */
export function useEnds(
  { request }: Asked,
  { work }: Compared,
  sides: readonly Side[],
): (number | null)[] {
  const calls = useData((data) => data.calls);
  const steps = useScene("waits", (scene) =>
    (scene?.steps ?? []).map((step) => ({ calls: step.calls as CallId[], ended: step.ended })),
  );
  return sides.map((side) => endOf(steps, callsOf(side, work.agents, calls), request.at));
}

const Checks = ({ checks }: { checks: NonNullable<Side["checks"]> }) => {
  const { passed, total } = checks;
  const isAll = passed === total;
  return (
    <span className={names("cv-two-checks", !isAll && "cv-two-failed")}>
      {isAll ? t("two.checks", { count: total }) : t("two.checks.some", { passed, total })}
      <Source kind="confirmed" />
    </span>
  );
};

/** The code of a version: what differs with as much round it as there is room for, or all of it. */
export function useCode({ of }: Compared, side: Side, whole: readonly CodeLine[] | null, room = 0) {
  return useMemo(() => {
    const n = of?.sides.findIndex(({ agent }) => agent === side.agent) ?? -1;
    if (!of || n < 0) return { short: [], all: [], first: 0 };
    const short = shortOf(of, n);
    const place = whole && placeIn(short, whole);
    return {
      short: whole && room > 0 ? widened(short, whole, room) : short,
      // The host has no text of a version that holds the work of several agents: only its places.
      all: place ? whole! : placesAt(of, n),
      first: place?.[0] ?? 0,
    };
  }, [of, side.agent, whole, room]);
}

export interface VersionProps {
  two: Two;
  side: Side;
  compared: Compared;
  ended: number | null;
  /** The whole text, null while it is not there. */
  whole: readonly CodeLine[] | null;
  isFull: boolean;
  onFull: () => void;
}

export function Version({ two, side, compared, ended, whole, isFull, onFull }: VersionProps) {
  const who = whoOf(side);
  const n = two.sides.indexOf(side);
  const isTaken = two.taken?.by === side.agent;
  const { short, all, first } = useCode(compared, side, whole, ROOM);
  return (
    <article
      className={names("cv-two-side", isTaken && "cv-two-mine")}
      data-taken={isTaken || undefined}
      aria-label={who}
    >
      <div className="cv-two-who">
        <AgentMarks agents={side.tools} size={20} named />
        <b>{who}</b>
        {ended !== null ? (
          <time dateTime={new Date(ended).toISOString()}>{clockTime(ended)}</time>
        ) : (
          side.took !== null && <span>{lasted(side.took)}</span>
        )}
        {side.checks && <Checks checks={side.checks} />}
      </div>
      {side.says && (
        <h3 data-tip-cut="">
          <Told>{side.says}</Told>
        </h3>
      )}
      {two.rows.length > 0 && (
        <ul className="cv-two-gives" aria-label={t("two.gives", { agent: who })}>
          {two.rows.map(({ input, gives, state }, i) => (
            <li key={i} data-example={state}>
              <span className="ui-unseen">{input}: </span>
              <b className={names((gives[n]?.text.length ?? 0) > LONG && "cv-two-long")}>
                <Given shown={gives[n] ?? null} waits={two.isAsking} />
              </b>
            </li>
          ))}
        </ul>
      )}
      {compared.of && (
        <div className="cv-two-code" role="group" aria-label={t("two.code", { agent: who })}>
          {all.length === 0 ? (
            <p>{t("two.code.none")}</p>
          ) : isFull ? (
            <WholeCode
              className="cv-two-whole"
              label={t("two.code", { agent: who })}
              {...{ lines: all, first }}
            />
          ) : (
            <CodeLines lines={short} max={ROOM} />
          )}
        </div>
      )}
      {two.refused?.by === side.agent && (
        <Refused className="cv-two-refused">{two.refused.why}</Refused>
      )}
      <div className="cv-two-answers">
        <KitButton
          kind={two.taken ? "plain" : "dark"}
          {...two.of(side.agent)}
          onClick={() => two.take(side.agent)}
        >
          <span className="ui-cut" data-tip-cut="">
            {t("two.use", { answer: nameOf(side) })}
          </span>
        </KitButton>
        {all.length > 0 && (
          <KitButton aria-expanded={isFull} onClick={onFull}>
            {t(isFull ? "two.code.less" : "two.code.all")}
          </KitButton>
        )}
      </div>
    </article>
  );
}

/** An answer with more letters than these is written smaller. */
const LONG = 22;
