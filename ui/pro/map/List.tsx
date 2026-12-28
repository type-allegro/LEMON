// The map for a screen reader (docs/desktop.md sections 12.3 and 15.4): the folders with their files,
// what each shows, and who uses it. It is a tree the arrow keys go through; the picture is not read.
import { memo, useMemo } from "react";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { timeText } from "../timeline/calc/index.ts";
import type { FileMark, Marks, TestRun } from "./calc/types.ts";
import { same } from "./same.ts";
import { around, type Group, type Stop } from "./walk.ts";
import { sayFile, type Links } from "./words.ts";

function testsText(run: TestRun | null): string {
  if (!run) return t("map.tests.none");
  const { ok, passed, total, at } = run;
  // The check can fail though all of its tests passed.
  const isTold = ok || passed < total;
  return t(isTold ? "map.say.tests" : "map.say.testsOnly", { passed, total, time: timeText(at) });
}

interface ItemProps {
  id: string;
  stop: Pick<Stop, "key" | "kind">;
  /** What opens or closes with it. */
  name: string;
  /** It opens the lines of a sheet, not the files of a folder. */
  isCode: boolean;
  mark: FileMark | null;
  links: Links | undefined;
  run: TestRun | null;
  level: 1 | 2;
  at: number;
  of: number;
  isChosen: boolean;
}

const Item = memo(function Item(props: ItemProps) {
  useLanguage();
  const { id, stop, name, isCode, mark, links, run, level, at, of, isChosen } = props;
  const text = {
    file: () => sayFile(stop.key, mark, links),
    open: () => t(isCode ? "map.say.openCode" : "map.say.open", { name }),
    close: () => t("map.say.close", { name }),
    tests: () => testsText(run),
  }[stop.kind]();
  return (
    <li
      id={id}
      role="treeitem"
      aria-level={level}
      aria-posinset={at + 1}
      aria-setsize={of}
      aria-selected={isChosen}
    >
      {text}
    </li>
  );
}, same);

export function List({
  name,
  groups,
  active,
  marks,
  links,
  run,
  chosen,
}: {
  /** The items are named after it: `idOf`. */
  name: string;
  groups: readonly Group[];
  active: string | null;
  marks: Marks;
  links: ReadonlyMap<string, Links>;
  run: TestRun | null;
  chosen: string | null;
}) {
  const parts = useMemo(() => around(groups, active), [groups, active]);
  return (
    <ul className="ui-unseen" role="none">
      {parts.map(({ group, at, from, stops }) => {
        const { id, title } = group;
        const items = (level: 1 | 2) =>
          stops.map((stop, i) => (
            <Item
              key={stop.key}
              id={idOf(name, stop.key)}
              stop={{ key: stop.key, kind: stop.kind }}
              name={title ?? id}
              isCode={title === null}
              mark={marks.get(stop.key) ?? null}
              links={links.get(stop.key)}
              run={stop.kind === "tests" ? run : null}
              level={level}
              at={level === 1 ? at : from + i}
              of={level === 1 ? groups.length : group.stops.length}
              isChosen={stop.key === chosen}
            />
          ));
        if (title === null || stops[0]?.kind === "close") return items(1);
        return (
          <li
            key={id}
            role="treeitem"
            aria-level={1}
            aria-posinset={at + 1}
            aria-setsize={groups.length}
            aria-expanded
            aria-selected={false}
            aria-label={t("map.say.folder", {
              name: title,
              count: group.files,
            })}
          >
            <ul role="group">{items(2)}</ul>
          </li>
        );
      })}
    </ul>
  );
}

/** The element of a stop. A path may have every character, and an ID no space. */
export const idOf = (name: string, key: string): string => `${name}-${encodeURIComponent(key)}`;
