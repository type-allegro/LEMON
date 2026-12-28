// What is done with the values of a row (docs/desktop.md chapter 17): the median, the 95th percentile,
// the line through them, and whether they are within the limit.
import { percentile } from "./env.mjs";

export { percentile };

const STATS = {
  median: (values) => percentile(values, 50),
  p95: (values) => percentile(values, 95),
  most: (values) => Math.max(...values),
  average: (values) => values.reduce((sum, value) => sum + value, 0) / values.length,
};
export const statOf = (stat, values) => (values.length === 0 ? null : STATS[stat](values));

/**
 * The middle one of several rounds of the same movement, by the 95th percentile of its values. The best
 * one would say how quick it can be, and one hiccup of the computer would decide the slowest. Of an
 * even number it is the slower of the two in the middle.
 */
export const middleRound = (rounds) =>
  rounds.toSorted((a, b) => percentile(a, 95) - percentile(b, 95))[Math.floor(rounds.length / 2)];

/** The line through points `[x, y]` with the least squares: `{ slope, start }`. */
export function lineThrough(points) {
  if (points.length < 2) return null;
  const mean = (at) => points.reduce((sum, point) => sum + point[at], 0) / points.length;
  const [x, y] = [mean(0), mean(1)];
  let [over, under] = [0, 0];
  for (const [px, py] of points) {
    over += (px - x) * (py - y);
    under += (px - x) ** 2;
  }
  if (under === 0) return null;
  const slope = over / under;
  return { slope, start: y - slope * x };
}

/**
 * One line of the table.
 *
 * `parts` are the kinds that were measured one by one, such as the events of an agent, each with its
 * `values`. The limits hold for every part, so the one that comes nearest to a limit speaks for the
 * line. `limits` are `{ stat, most }`; a line without any only says what was found. With `less` the
 * limit holds for what is over that number: what an empty program takes. A value that never came is
 * Infinity, and no limit is met with it. `kinds` are the same values once more, sorted for a
 * person who reads them.
 */
export function judge({ parts, kinds = [], limits = [], ...line }) {
  const known = parts.filter(({ values }) => values.length > 0);
  const checks = limits.map(({ stat, most, less }) => {
    const found = known.map((part) => ({
      what: part.what,
      value: statOf(stat, part.values) - (less ?? 0),
    }));
    const worst = found.reduce((a, b) => (b.value > a.value ? b : a), {
      what: null,
      value: -Infinity,
    });
    const met = known.length === parts.length && worst.value <= most;
    return { stat, most, ...(less === undefined ? {} : { less }), ...worst, met };
  });
  const nearest = checks.reduce((a, b) => (b.value / b.most > a.value / a.most ? b : a), checks[0]);
  const speaks = known.find(({ what }) => what === nearest?.what) ?? known[0];
  const sum = ({ values }) => ({
    ...{ runs: values.length, median: statOf("median", values) },
    ...{ p95: statOf("p95", values), most: statOf("most", values) },
  });
  return {
    ...line,
    ...(speaks ? sum(speaks) : { runs: 0, median: null, p95: null, most: null }),
    runs: known.reduce((all, { values }) => all + values.length, 0),
    speaks: parts.length > 1 ? (speaks?.what ?? null) : null,
    parts: parts.map((part) => ({ ...part, ...sum(part) })),
    kinds: kinds.map((kind) => ({ ...kind, ...sum(kind) })),
    checks,
    met: checks.length === 0 ? null : parts.length > 0 && checks.every(({ met }) => met),
  };
}
