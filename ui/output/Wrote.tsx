// What a command wrote, below its row (docs/inside.md section 10): a quiet line with what the record
// has, and the text in a box of its own. It is asked for while it is unfolded, and once more when the
// command has ended. The text is content of the project: it is shown as text and as nothing else.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { RefObject } from "react";
import { KitButton } from "../kit/KitButton.tsx";
import { t } from "../l10n/index.ts";
import { useLoaded } from "../state/loaded.ts";
import { whyNot } from "../state/problem.ts";
import { isAway, usePlace } from "../where/index.ts";
import type { Command } from "./commands.ts";
import { bringDown, fit, scrollerOf } from "./bring.ts";
import { lineOf, plainOf } from "./words.ts";

/** An answer that comes at once must not flash a word before it. */
const SAY_AFTER_MS = 300;
/** Within this many px of its end a box is at its end. */
const NEAR = 4;

function Reading() {
  const [say, setSay] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSay(true), SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return say && <span>{t("parts.loading")}</span>;
}

/** The keys that move in a box are its own: the timeline has the arrows and the space bar too. */
const MOVES = /^( |Arrow\w+|Page(Up|Down)|Home|End)$/;
const keep = (event: KeyboardEvent) => {
  if (MOVES.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey)
    event.stopPropagation();
};

/** The newest lines are in view, until the person goes to others. It is as high as its place allows. */
function Text({ text, name }: { text: string; name: string }) {
  const box = useRef<HTMLPreElement>(null);
  const isAtEnd = useRef(true);
  useLayoutEffect(() => {
    const own = box.current;
    const [row, place] = own ? [own.closest("li"), scrollerOf(own)] : [];
    if (!own || !row || !place) return;
    const look = () => {
      const wasAtEnd = isAtEnd.current;
      fit(own, row, place);
      if (wasAtEnd) own.scrollTop = own.scrollHeight;
    };
    look();
    const sizes = new ResizeObserver(look);
    sizes.observe(place);
    return () => sizes.disconnect();
  }, [text]);
  return (
    <pre
      ref={box}
      className="out-text"
      role="group"
      aria-label={name}
      tabIndex={0}
      onKeyDown={keep}
      onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
        isAtEnd.current = scrollHeight - clientHeight - scrollTop <= NEAR;
      }}
    >
      {text}
    </pre>
  );
}

export interface WroteProps {
  id: string;
  project: string;
  command: Command;
  /** The row above it, which has the focus when a button here goes away. */
  row: RefObject<HTMLButtonElement | null>;
}

export function Wrote({ id, project, command, row }: WroteProps) {
  const { data, problem, asking, again } = useLoaded(
    "app.output",
    { project, event: command.id },
    { changed: command.end },
  );
  // A paired computer that is back can have more of it.
  const place = usePlace(command.id);
  const isMute = isAway(place);
  const wasMute = useRef(isMute);
  useEffect(() => {
    if (wasMute.current && !isMute) again();
    wasMute.current = isMute;
  }, [isMute, again]);

  const part = useRef<HTMLDivElement>(null);
  const text = useMemo(() => (data?.text == null ? "" : plainOf(data.text)), [data]);
  const line = data && lineOf(data, command.runs, place?.away);

  // What came below the edge of the tab or of the card is brought into it, once.
  const isThere = data !== null || problem !== null;
  useLayoutEffect(() => {
    if (isThere) bringDown(part.current!.closest("li")!);
  }, [isThere]);

  // The button of a refusal goes with it, and the keys go on at the row.
  const isRefused = problem !== null;
  const pressed = useRef(false);
  useEffect(() => {
    if (isRefused || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === document.body) row.current?.focus();
  }, [isRefused, row]);

  return (
    <div ref={part} id={id} className="out-wrote">
      <p className="out-line" role="status">
        {line ? line.map((words) => <span key={words}>{words}</span>) : !isRefused && <Reading />}
      </p>
      {problem && (
        <div className="out-refused">
          <p role="alert">{whyNot(problem)}</p>
          <KitButton
            small
            off={isMute}
            aria-busy={asking || undefined}
            onClick={() => {
              pressed.current = true;
              if (!asking) again();
            }}
          >
            {t("parts.again")}
          </KitButton>
        </div>
      )}
      {text !== "" && <Text text={text} name={t("out.of", { command: command.text })} />}
    </div>
  );
}
