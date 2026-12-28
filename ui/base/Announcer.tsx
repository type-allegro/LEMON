// One place that tells a screen reader what happened without a press: a new request, an answer, a
// finished step (docs/desktop.md section 15.4). One sentence at a time, each once.
import { useEffect, useState } from "react";
import { create } from "zustand";

/** Long enough for the browser to pass a sentence on before the next one takes its place. */
const EACH_MS = 1200;
/** Nothing stands there for a moment, so that the same words are news again. */
const PAUSE_MS = 100;

interface Sentence {
  text: string;
  about?: string;
}

/** The first one is being said, the others wait. */
const useQueue = create<{ said: Sentence[] }>(() => ({ said: [] }));

/**
 * Says a sentence after those that wait. The same one twice in a row is said once, unless it is about
 * something else. With `about` it takes the place of one that waits and is about the same: of ten
 * sizes only the last is news.
 */
export function announce(text: string, about?: string): void {
  if (text === "") return;
  useQueue.setState(({ said: [now, ...waiting] }) => {
    const others = waiting.filter((one) => about === undefined || one.about !== about);
    const said = now ? [now, ...others] : [];
    const last = said.at(-1);
    return {
      said: last?.text === text && last.about === about ? said : [...said, { text, about }],
    };
  });
}

export function Announcer() {
  const now = useQueue(({ said }) => said[0]);
  const [over, setOver] = useState<Sentence>();
  useEffect(() => {
    if (!now) return;
    const pause = setTimeout(() => setOver(now), EACH_MS - PAUSE_MS);
    const next = setTimeout(
      () => useQueue.setState(({ said }) => ({ said: said.slice(1) })),
      EACH_MS,
    );
    return () => {
      clearTimeout(pause);
      clearTimeout(next);
    };
  }, [now]);
  return (
    <div className="ui-unseen" aria-live="polite" aria-atomic="true">
      {now === over ? "" : now?.text}
    </div>
  );
}
