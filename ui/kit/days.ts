// How answers that are dates are read (docs/canvas-timeline.md section 12): the block of a step, the
// card of its request and the view of two answers say the same words.
import { formatDate } from "../l10n/index.ts";

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Dates of one year as a day of it: the year says nothing of how they differ. Anything else, and
 * dates among other answers, as they are.
 */
export function asDays<A extends string | null>(answers: readonly A[]): readonly (A | string)[] {
  const dates = answers.map((answer) => DATE.exec(answer ?? ""));
  if (dates.length < 2 || dates.some((date) => date === null)) return answers;
  if (new Set(dates.map((date) => date![1])).size !== 1) return answers;
  return dates.map((date) =>
    formatDate(Date.UTC(Number(date![1]), Number(date![2]) - 1, Number(date![3])), {
      ...{ month: "long", day: "numeric", timeZone: "UTC" },
    }),
  );
}
