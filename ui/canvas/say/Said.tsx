// The last words of the agent (docs/inside.md section 3): six lines of them, and the rest behind a
// press.
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppEvent, Call } from "../../../shared/app.ts";
import { Told } from "../../common/asks/words.tsx";
import { t, tc } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useWords } from "../../state/words.ts";

/** Enough to find the last words of each conversation of a project. */
const NEWEST = 300;

/** What the agent said last, null while it said nothing. A sub-agent speaks to the agent alone. */
export function useSaid({ id, project }: Call): AppEvent | null {
  const news = useData((data) => data.seq);
  const { data } = useLoaded(
    "app.events",
    { project, kinds: ["message"], limit: NEWEST },
    { changed: news },
  );
  return data?.events.findLast(({ call, subagent }) => call === id && subagent === null) ?? null;
}

/** Every line as it was written: the marks inside a line are drawn, and those of lines stay letters. */
const Lines = ({ text }: { text: string }) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line, at) => (
      <Fragment key={at}>
        {at > 0 && "\n"}
        <Told>{line}</Told>
      </Fragment>
    ));

export function Said({ project, event }: { project: string; event: AppEvent }) {
  const asked = useMemo(() => [event.id], [event.id]);
  // An event has one line of what was said; it stands until the whole of it is there.
  const text = useWords(project, asked).get(event.id) ?? tc(event.text);
  const [isWhole, setWhole] = useState(false);
  const [isCut, setCut] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const words = box.current;
    if (!words || isWhole) return;
    const measure = () => setCut(words.scrollHeight > words.clientHeight + 1);
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(words);
    return () => sizes.disconnect();
  }, [text, isWhole]);
  return (
    <div className="cv-said">
      {/* The whole of it can be longer than the bar, and the keys scroll it. */}
      <p ref={box} data-whole={isWhole || undefined} tabIndex={isWhole ? 0 : undefined}>
        <Lines text={text} />
      </p>
      {(isCut || isWhole) && (
        <button type="button" aria-expanded={isWhole} onClick={() => setWhole(!isWhole)}>
          {t(isWhole ? "canvas.said.less" : "canvas.said.all")}
        </button>
      )}
    </div>
  );
}
