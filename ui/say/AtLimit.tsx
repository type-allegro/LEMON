import { useLayoutEffect, useRef, useState } from "react";
import type { Call, Limit } from "../../shared/app.ts";
import { names } from "../base/names.ts";
import { useNow } from "../base/now.ts";
import { act, type Problem } from "../bridge.ts";
import { AgentMark, agentName, KitButton, LOOK, type Look } from "../kit/index.ts";
import { currentLanguage, t, type Key } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { whyNot } from "../state/problem.ts";
import { useHostReady, useShell } from "../state/shell.ts";
import { timeOfEnd, untilOf, type Until } from "./until.ts";
import "./say.css";

export interface AtLimitProps {
  call: Call;
  look: Look;
}

/** The second press of a double click would take back what the first one set. */
const PAUSE_MS = 500;

const SAYS: Partial<Record<Until, Key & `limit.${string}`>> = {
  told: "limit.told",
  far: "limit.until",
  over: "limit.over",
};

/** The sentence as the agent wrote it. One that is longer than its room scrolls, with the keys too. */
function Sentence({ text }: { text: string }) {
  const [isLong, setLong] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const words = box.current!;
    const measure = () => setLong(words.scrollHeight > words.clientHeight + 1);
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(words);
    return () => sizes.disconnect();
  }, [text]);
  return (
    <p ref={box} className="say-limit-text" tabIndex={isLong ? 0 : undefined}>
      {text.trim()}
    </p>
  );
}

/** When the limit ends or ended, and the notification at its end. */
function End({ call, until }: { call: Call; until: number }) {
  const reminders = useShell((shell) => shell.reminders);
  const stands = useNow((now) => untilOf({ id: call.id, limit: { until } }, reminders, now));
  const time = useNow((now) => timeOfEnd(until, currentLanguage(), now));
  const isReady = useHostReady();
  const [busy, setBusy] = useState(false);
  /** Why the last press did nothing. It is said only as long as the limit stands as it did then. */
  const [refused, setRefused] = useState<{ problem: Problem; at: Until } | null>(null);
  const pressed = useRef(-Infinity);

  const isTold = stands === "told";
  async function press() {
    const now = performance.now();
    if (busy || now - pressed.current < PAUSE_MS) return;
    pressed.current = now;
    setBusy(true);
    const answer = await act({ do: "remind", call: call.id, at: isTold ? null : until });
    setBusy(false);
    setRefused(answer.ok ? null : { problem: answer.error, at: stands });
  }
  const says = SAYS[stands];
  return (
    <>
      {refused?.at === stands && (
        <p className="say-refused" role="alert">
          {whyNot(refused.problem)}
        </p>
      )}
      <div className="say-limit-end">
        {/* It is there from the beginning, so that a reader hears what a press changed. */}
        <p role="status">{says && t(says, { time })}</p>
        {(isTold || stands === "ahead") && (
          // One button for both, so the focus stays on it.
          <KitButton
            small
            // Only the host knows whether the conversation is still at the limit. Taking back needs no host.
            off={!isTold && !isReady}
            aria-busy={busy || undefined}
            onClick={() => void press()}
          >
            {isTold ? t("limit.cancel") : t("limit.tell", { time })}
          </KitButton>
        )}
      </div>
    </>
  );
}

const Shown = ({ call, limit, look }: AtLimitProps & { limit: Limit }) => (
  <section
    className={names("say-limit", LOOK[look])}
    aria-label={t("kit.state.limit")}
    data-say-limit={call.id}
  >
    <header>
      <AgentMark agent={call.agent} size={14} named />
      <b>{agentName(call.agent, true)}</b>
    </header>
    <Sentence text={limit.text} />
    {limit.until !== null && <End call={call} until={limit.until} />}
  </section>
);

/**
 * The end of a conversation whose turn ended at a usage limit (docs/inside.md section 10): what its agent
 * says of it, and the notification at the time it is free again. Nothing here goes to the agent.
 */
export function AtLimit({ call, look }: AtLimitProps) {
  useLanguage();
  const { limit } = call;
  if (!limit) return null;
  return <Shown key={limit.at} {...{ call, limit, look }} />;
}
