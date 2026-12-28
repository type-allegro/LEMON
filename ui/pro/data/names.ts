// What a task is called wherever it is named: in the timeline, in a set of changes, in the properties.
import { wordsOf } from "../../common/asks/markdown.ts";
import { t, tc } from "../../l10n/index.ts";
import { titleOf, OWN, type Timeline } from "../timeline/calc/index.ts";
import { useRecorded } from "./recorded.ts";

/** Names are asked for at every news of the project: each instruction is read once. */
const names = new Map<string, string>();
const MOST_NAMES = 1000;

/** The first line of an instruction as a name: without the marks of its code and its last full stop. */
export function nameFrom(text: string): string {
  const known = names.get(text);
  if (known !== undefined) return known;
  const line = (text.split("\n").find((one) => one.trim() !== "") ?? "").trim();
  const words = wordsOf(line.replace(/^#{1,6}\s+/, "")).map((word) => word.text);
  const name =
    words
      .join("")
      .replace(/(?<![.。])[.。]$/, "")
      .trim() || line;
  if (names.size >= MOST_NAMES) names.clear();
  names.set(text, name);
  return name;
}

/** How long the host lets a title be (`coderun.start`). It keeps the first words of it. */
const MOST_TITLE = 200;

/** The name of a task that begins, as the host takes it: a pasted line can be longer, or have colours. */
export const titleFrom = (task: string): string =>
  [...nameFrom(task).replace(/[^\P{Cc}\t]/gu, "")].slice(0, MOST_TITLE).join("").trim();

/** The name of a task by the key of its track. */
export function taskName(model: Timeline, key: string): string {
  if (key === OWN) return t("pro.task.own");
  const title = titleOf(model, key);
  if (title === null) return t("pro.task.earlier");
  return nameFrom(typeof title === "string" ? title : tc(title));
}

export const useTaskName = (key: string): string =>
  useRecorded(({ model }) => taskName(model, key));
