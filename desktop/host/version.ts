// The order of semantic versions (semver.org section 11), for hosts and packages.

interface Parsed {
  numbers: number[];
  pre: string[];
}

function parse(version: string): Parsed | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    version.trim(),
  );
  if (!m) return null;
  return { numbers: [1, 2, 3].map((i) => Number(m[i])), pre: m[4] ? m[4].split(".") : [] };
}

function comparePart(a: string, b: string): number {
  const [x, y] = [a, b].map((part) => (/^\d+$/.test(part) ? Number(part) : null));
  if (x !== null && y !== null && x !== undefined && y !== undefined) return Math.sign(x - y);
  if (x !== null) return -1;
  if (y !== null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Negative when `a` comes before `b`, 0 when they are equal, positive after. What is no version
 * comes before every version, so an unknown file is replaced.
 */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  for (let i = 0; i < 3; i++) {
    const by = Math.sign((x.numbers[i] ?? 0) - (y.numbers[i] ?? 0));
    if (by !== 0) return by;
  }
  if (x.pre.length === 0 || y.pre.length === 0)
    return (x.pre.length ? 0 : 1) - (y.pre.length ? 0 : 1);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    const by = comparePart(p, q);
    if (by !== 0) return by;
  }
  return 0;
}
