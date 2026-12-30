// The features of the result with their files, and the lines from them down to the line of main
// (SPEC.md 7.8).
import { useLayoutEffect, useRef, useState } from "react";
import { Cut } from "../../base/Tooltip.tsx";
import { names } from "../../base/names.ts";
import { KitIcon, Lines, StateMark } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { shortNames, type Group } from "./calc.ts";
import { Tick } from "./Tick.tsx";
import type { Applying } from "./use.ts";
import { columnsOf, DROP, wireOf, type Box } from "./wires.ts";

/** Between two cards. */
const GAP = 16;
/** So many files of one feature are listed; how many more there are is said. */
const LISTED = 200;

interface CardProps {
  view: Applying;
  group: Group;
  /** The file whose lines are shown. */
  file: string | null;
  onFile: (path: string) => void;
}

function Card({ view, group, file, onFile }: CardProps) {
  const { id, name, percent, files } = group;
  const { applied, branch, shared, stand } = view;
  const isOn = view.isOn(id);
  const listed = files.slice(0, LISTED);
  const short = shortNames(files.map(({ path }) => path));
  const isIn = applied !== null && isOn;
  return (
    <section
      className={names("cv-apply-feature", !isOn && "cv-apply-off")}
      data-group={id}
      aria-label={name}
    >
      <header>
        <Cut>{name}</Cut>
        {percent !== null && (
          <>
            <i>{percent}%</i>
            <u>
              <s style={{ width: `${percent}%` }} />
            </u>
          </>
        )}
      </header>
      <div className="cv-apply-pick">
        {isIn ? (
          <StateMark state="done" size={17} />
        ) : (
          applied === null &&
          stand === null && (
            <Tick
              className="cv-apply-tick"
              name={name}
              on={isOn}
              off={!view.canChoose}
              onChange={(on) => view.choose(id, on)}
            />
          )
        )}
        <span>
          {isIn
            ? branch === null
              ? t("apply.page.on.project")
              : t("apply.page.on", { branch })
            : t("apply.page.files", { count: files.length })}
        </span>
        <Lines added={group.added} removed={group.removed} />
      </div>
      <ul>
        {listed.map(({ path, added, removed }, i) => (
          <li key={path}>
            <button
              type="button"
              className="cv-apply-file"
              aria-pressed={path === file}
              onClick={() => onFile(path)}
            >
              {shared.includes(path) && <KitIcon name="triangle-alert" size={13} />}
              <Cut>{short[i]}</Cut>
              <Lines added={added} removed={removed} />
            </button>
          </li>
        ))}
        {files.length > LISTED && (
          <li className="cv-apply-more">
            {t("changes.files.more", { count: files.length - LISTED })}
          </li>
        )}
      </ul>
    </section>
  );
}

/** Where the cards stand, for the lines that begin at them. */
interface Laid {
  height: number;
  cards: Readonly<Record<string, Box>>;
}

export interface FeaturesProps extends Omit<CardProps, "group"> {
  /** The width of the place, null while it is not known. */
  width: number | null;
  /** Where the lines end on the line of main; null where there is no room for lines. */
  to: number | null;
}

export function Features({ view, width, to, ...file }: FeaturesProps) {
  const { groups, applied, stand } = view;
  const box = useRef<HTMLDivElement>(null);
  const [laid, setLaid] = useState<Laid | null>(null);
  const ids = groups.map(({ id }) => id).join("\n");
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const cards = [...element.querySelectorAll<HTMLElement>("[data-group]")];
    const look = () => {
      const next: Laid = {
        height: element.offsetHeight,
        cards: Object.fromEntries(
          cards.map((card) => [
            card.dataset.group ?? "",
            {
              ...{ x: card.offsetLeft, y: card.offsetTop },
              ...{ width: card.offsetWidth, height: card.offsetHeight },
            },
          ]),
        ),
      };
      setLaid((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    };
    const watch = new ResizeObserver(look);
    for (const one of [element, ...cards]) watch.observe(one);
    look();
    return () => watch.disconnect();
  }, [ids]);
  const drawn = groups.filter(({ id }) => view.isOn(id));
  // Yellow is what waits for an answer.
  const kind = applied || stand ? "cv-apply-wire-done" : "cv-apply-wire";
  return (
    <div
      ref={box}
      className="cv-apply-features"
      role="group"
      aria-label={t("apply.page.features")}
      style={{ "--cv-apply-columns": columnsOf(groups.length, width ?? 0, GAP) } as object}
    >
      {groups.map((group) => (
        <Card key={group.id} view={view} group={group} {...file} />
      ))}
      {to !== null && laid && drawn.length > 0 && (
        <svg
          className="cv-apply-wires"
          width={width ?? 0}
          height={laid.height + DROP}
          aria-hidden="true"
        >
          {drawn.map(({ id }) => {
            const card = laid.cards[id];
            return (
              card && <path key={id} className={kind} d={wireOf(card, laid.height, to, GAP)} />
            );
          })}
          <circle className={`${kind}-end`} cx={to} cy={laid.height + DROP - 3} r="3.4" />
        </svg>
      )}
    </div>
  );
}
