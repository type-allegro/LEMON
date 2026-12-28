// What the map says in words: on a row, and to a screen reader (docs/desktop.md sections 12.3, 15.4).
import { AGENTS } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { timeText } from "../timeline/calc/index.ts";
import type { Change, FileMark, Work } from "./calc/types.ts";
import { fileName } from "./calc/project.ts";

/** What somebody does at a file, or did when it is over. */
export function doesText({ kind, until, copies }: Work): string {
  if (copies) return t("map.does.copies");
  if (until === null || kind === "wait" || kind === "apply") return t(`map.does.${kind}`);
  return t(`map.did.${kind}`);
}

/** The letter of a change, as in the tree. */
export const LETTERS: Record<Change["status"], string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

/** Who uses a file and what it uses, by the lines of the graph. */
export interface Links {
  uses: readonly string[];
  usedBy: readonly string[];
}

/** So many files are named; the others are counted. */
const NAMED = 3;
const namesOf = (paths: readonly string[]): string =>
  paths.slice(0, NAMED).map(fileName).join(", ");

function usedText({ usedBy }: Links): string {
  const [names, count] = [namesOf(usedBy), usedBy.length - NAMED];
  return count > 0 ? t("map.say.usedByMore", { names, count }) : t("map.say.usedBy", { names });
}

const workText = (work: Work): string =>
  t(work.until === null ? "map.say.work" : "map.say.worked", {
    agents: work.who.map((agent) => AGENTS[agent].name).join(", "),
    does: doesText(work),
    time: timeText(work.until ?? work.since),
  });

const checkText = ({ state, at }: NonNullable<FileMark["check"]>): string =>
  t(`map.say.${state}`, { time: timeText(at) });

/** A file with everything the map shows of it. */
export function sayFile(path: string, mark: FileMark | null, links: Links | undefined): string {
  const { change, work, check, reach, later, next } = mark ?? {};
  const isIndirect = reach?.how === "indirect";
  return [
    fileName(path),
    change && t(`map.say.${change.status}`),
    change && change.added + change.removed > 0 && t("parts.counts", { ...change }),
    work && workText(work),
    next && t("map.next"),
    check && checkText(check),
    reach?.how === "direct" && reach.names.length > 0 && reach.names.join(", "),
    isIndirect && t("map.indirect"),
    typeof later === "number" && t("map.later", { time: timeText(later) }),
    links && links.uses.length > 0 && t("map.say.uses", { names: namesOf(links.uses) }),
    links && links.usedBy.length > 0 && usedText(links),
  ]
    .filter((part) => typeof part === "string")
    .join(", ");
}
