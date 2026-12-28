// The level Names (docs/desktop.md section 12.3): a card for each folder, with the names of its
// files or, in a large project, a small square for each of them.
import { memo, useMemo } from "react";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import type { Card, CardLine, NamesLayout, Squares as Of } from "./calc/names.ts";
import { CARD } from "./calc/sizes.ts";
import { fileName } from "./calc/project.ts";
import type { Rect } from "./calc/types.ts";
import { visibleNames } from "./calc/view.ts";
import { Frames, placeOf } from "./Files.tsx";
import { Doing, timeFor, timeForAll, tintsOf, wholeOf, type AtTime } from "./Marks.tsx";
import { same } from "./same.ts";

/** One for each file. Those that stand for nothing the switches show are plain. */
const Squares = memo(function Squares({ of, files }: { of: Of; files: readonly string[] }) {
  const tints = new Map(of.tints.map(({ at, tint }) => [at, tint]));
  return (
    <div
      className="map-squares"
      style={{
        left: of.x - 1,
        top: of.y - 1,
        gridTemplateColumns: `repeat(${of.perLine}, 6px)`,
      }}
    >
      {Array.from({ length: of.count }, (_, i) => (
        <i
          key={i}
          data-path={files[i]}
          data-tip={files[i] && fileName(files[i])}
          data-tint={tints.get(i)}
        />
      ))}
    </div>
  );
}, same);

interface LineProps extends AtTime {
  line: CardLine;
  isChosen: boolean;
  /** The card has the colour of this file, not its line. */
  isLead: boolean;
}

const NameLine = memo(function NameLine({ line, isChosen, isLead, at }: LineProps) {
  useLanguage();
  const { path, label, mark, y, state } = line;
  return (
    <div
      className="map-name"
      style={{ top: y - 1, height: state === null ? CARD.name : state - y + CARD.state + 2 }}
      data-path={path}
      data-tip={wholeOf(path, label)}
      {...tintsOf(isLead ? null : mark, isChosen)}
      data-busy={mark?.work ? "" : undefined}
    >
      <code>{label}</code>
      {state !== null && mark?.work && (
        <p style={{ top: state - y }}>
          <Doing work={mark.work} at={at} />
        </p>
      )}
    </div>
  );
}, same);

const NameCard = memo(function NameCard({
  card,
  chosen,
  at,
}: { card: Card; chosen: string | null } & AtTime) {
  useLanguage();
  const { squares, lines, title, whole, sum, more, id, kind } = card;
  const lead = squares ? lines[0] : undefined;
  const isClosed = kind === "cluster";
  return (
    <section
      className="map-card"
      style={placeOf(card)}
      data-dim={card.dim || undefined}
      data-open={isClosed ? id : undefined}
      {...tintsOf(lead?.mark ?? null)}
    >
      {!lead && (
        <code className="map-card-title" data-tip={whole ?? undefined}>
          {title ?? t("map.files", { count: sum.files })}
        </code>
      )}
      {lines.map((line) => (
        <NameLine
          key={line.path}
          line={line}
          isChosen={line.path === chosen}
          isLead={line === lead}
          at={timeFor(line.mark, at)}
        />
      ))}
      {squares && <Squares of={squares} files={card.files} />}
      {more > 0 && (
        <small className="map-more" data-low={squares ? undefined : ""}>
          {squares ? t("map.more", { count: more }) : t("map.rest", { count: more })}
        </small>
      )}
    </section>
  );
}, same);

export function Names({
  layout,
  part,
  chosen,
  clusters,
  at,
}: {
  layout: NamesLayout;
  part: Rect;
  chosen: string | null;
  clusters: ReadonlySet<string>;
} & AtTime) {
  const { frames, cards } = useMemo(() => visibleNames(layout, part), [layout, part]);
  return (
    <div className="map-names">
      <Frames frames={frames} clusters={clusters} />
      {cards.map((card) => (
        <NameCard
          key={card.id}
          card={card}
          chosen={chosen !== null && card.files.includes(chosen) ? chosen : null}
          at={timeForAll(
            card.lines.map(({ mark }) => mark),
            at,
          )}
        />
      ))}
    </div>
  );
}
