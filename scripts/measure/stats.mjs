// Small statistics helpers. Every function takes plain numbers and returns plain numbers.

export const round = (value, digits = 1) => Number(value.toFixed(digits));

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.ceil((sorted.length - 1) / 2)];
  return low / 2 + high / 2;
}

/** The smallest value that at least p of the samples do not exceed (nearest rank). */
export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

/** Durations in milliseconds: how many, the median, the 95th percentile and the worst. */
export function summarize(values, digits = 1) {
  if (!values.length) throw new Error("There were no samples.");
  return {
    samples: values.length,
    median: round(median(values), digits),
    p95: round(percentile(values, 0.95), digits),
    worst: round(Math.max(...values), digits),
    best: round(Math.min(...values), digits),
  };
}

/** Frame intervals from requestAnimationFrame: the summary and the frames over 33 ms. */
export function frameStats(deltas) {
  if (deltas.length < 10) throw new Error("Only " + deltas.length + " frames were drawn.");
  return {
    ...summarize(deltas, 2),
    frames: deltas.length,
    over33: deltas.filter((d) => d > 33).length,
  };
}
