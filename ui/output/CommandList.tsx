// The commands of a step (docs/inside.md section 10), for both screens: each is one row with how it
// stands, the command, when it began and `Output`, which unfolds what it wrote below the row. One of a
// paired computer has the name of that too (docs/canvas-timeline.md section 15.2).
import { useId, useMemo, useRef, useState } from "react";
import type { AppEvent, Call } from "../../shared/app.ts";
import { names } from "../base/names.ts";
import { Cut, tip } from "../base/Tooltip.tsx";
import { clockTime, KitIcon, LOOK, StateMark, type Look, type StepState } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { isAway, usePlace, Where, whereText } from "../where/index.ts";
import { commandsOf, shownOf, type Command, type Stands } from "./commands.ts";
import { ranAt } from "./words.ts";
import { Wrote } from "./Wrote.tsx";
import "./output.css";

/** The marks the steps and their tasks have, which say it by their shape as well. */
const MARK = {
  running: "doing",
  passed: "done",
  failed: "stopped",
  denied: "dropped",
} as const satisfies Record<Exclude<Stands, "ended">, StepState>;

function Mark({ stands, words, look }: { stands: Stands; words: string; look: Look }) {
  return (
    <span className="out-mark" aria-hidden="true" {...tip(words)}>
      {stands === "ended" ? (
        <KitIcon name="minus" size={15} />
      ) : (
        <StateMark
          state={MARK[stands]}
          size={15}
          tick={look === "canvas" ? "var(--card)" : undefined}
        />
      )}
    </span>
  );
}

function Row({
  command,
  project,
  look,
  isOpen,
  onPress,
}: {
  command: Command;
  project: string;
  look: Look;
  isOpen: boolean;
  onPress: () => void;
}) {
  const id = useId();
  const row = useRef<HTMLButtonElement>(null);
  const { text, stands, at } = command;
  const place = usePlace(command.id);
  // What was read before its computer went away stays, and nothing more can be asked for.
  const isMute = isAway(place);
  const how =
    stands === "running" && place?.away != null ? ranAt(place.away) : t(`out.stands.${stands}`);
  const says = t("out.row", { command: text, stands: how, at });
  return (
    <li data-command={command.id} data-stands={stands}>
      <button
        ref={row}
        type="button"
        className="out-row"
        aria-label={place ? [says, whereText(place)].join(", ") : says}
        disabled={isMute}
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={onPress}
      >
        <Mark stands={stands} words={how} look={look} />
        <Cut className="out-command">{text}</Cut>
        <Where place={place} className="out-where" />
        <time>{clockTime(at)}</time>
        {!isMute && (
          <span className="out-press">
            {t("out.press")}
            <KitIcon name={isOpen ? "chevron-up" : "chevron-down"} size={13} />
          </span>
        )}
      </button>
      {isOpen && <Wrote id={id} {...{ project, command, row }} />}
    </li>
  );
}

const NONE: ReadonlySet<number> = new Set();

export interface CommandsProps {
  look: Look;
  project: string | null;
  /** The events of the step, as they are known now. */
  events: readonly AppEvent[];
  calls: readonly Call[];
  /** The earlier moment that is shown, null for now. */
  at?: number | null;
  /** So many are shown before `Show all`. */
  most: number;
  /** The level of the heading, below that of the name of the step. */
  level?: 3 | 4;
}

/** Nothing where a step has no command. */
export function Commands({
  look,
  project,
  events,
  calls,
  at = null,
  most,
  level = 3,
}: CommandsProps) {
  useLanguage();
  const [open, setOpen] = useState(NONE);
  const [isAll, setAll] = useState(false);
  const title = useId();
  const commands = useMemo(() => commandsOf(events, calls, at), [events, calls, at]);
  if (project === null || commands.length === 0) return null;
  const Heading = `h${level}` as const;
  const press = (id: number) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <section className={names("out", LOOK[look])} aria-labelledby={title}>
      <Heading id={title} className="out-title">
        {t("out.title")}
      </Heading>
      <ul className="out-list">
        {shownOf(commands, most, isAll, open).map((command) => (
          <Row
            key={command.id}
            {...{ command, project, look }}
            isOpen={open.has(command.id)}
            onPress={() => press(command.id)}
          />
        ))}
      </ul>
      {commands.length > most && (
        <button
          type="button"
          className="out-all"
          aria-expanded={isAll}
          onClick={() => setAll(!isAll)}
        >
          {t(isAll ? "out.less" : "out.all")}
        </button>
      )}
    </section>
  );
}
