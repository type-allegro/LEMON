// Pure line diff for inline previews in the Changes and Revert tabs.
// Produces unified hunks with context lines and 1-based line numbers.

export interface DiffLine {
  type: "ctx" | "add" | "del";
  line: number;
  text: string;
}

export interface DiffHunk {
  start: number;
  end: number;
  lines: DiffLine[];
}

const CONTEXT = 2;
const MAX_DP_CELLS = 400_000;

function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

interface RawOp {
  type: "ctx" | "add" | "del";
  oldLine: number;
  newLine: number;
  text: string;
}

/** Computes line operations from `before` to `after` via prefix/suffix trim + LCS. */
function computeOps(before: string[], after: string[]): RawOp[] {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: RawOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "ctx", oldLine: i + 1, newLine: i + 1, text: before[i] ?? "" });
  }

  const midA = before.slice(prefix, before.length - suffix);
  const midB = after.slice(prefix, after.length - suffix);

  if (midA.length * midB.length > MAX_DP_CELLS) {
    for (let i = 0; i < midA.length; i++) {
      ops.push({
        type: "del",
        oldLine: prefix + i + 1,
        newLine: prefix + 1,
        text: midA[i] ?? "",
      });
    }
    for (let j = 0; j < midB.length; j++) {
      ops.push({
        type: "add",
        oldLine: prefix + midA.length + 1,
        newLine: prefix + j + 1,
        text: midB[j] ?? "",
      });
    }
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const cols = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * cols + j] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * cols + j] ?? 0;
          const right = dp[i * cols + (j + 1)] ?? 0;
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midA[i] === midB[j]) {
        ops.push({
          type: "ctx",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i] ?? "",
        });
        i += 1;
        j += 1;
      } else if (
        i < m &&
        (j >= n || (dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0))
      ) {
        ops.push({
          type: "del",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i] ?? "",
        });
        i += 1;
      } else {
        ops.push({
          type: "add",
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midB[j] ?? "",
        });
        j += 1;
      }
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oi = before.length - suffix + k;
    const ni = after.length - suffix + k;
    ops.push({ type: "ctx", oldLine: oi + 1, newLine: ni + 1, text: before[oi] ?? "" });
  }
  return ops;
}

/** Unified hunks from `before` to `after` with 2 lines of context around each changed block. */
export function diffHunks(before: string, after: string): DiffHunk[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = computeOps(a, b);
  const changed: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]?.type !== "ctx") changed.push(i);
  }
  if (changed.length === 0) return [];

  const ranges: [number, number][] = [];
  for (const idx of changed) {
    const start = Math.max(0, idx - CONTEXT);
    const end = Math.min(ops.length - 1, idx + CONTEXT);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  return ranges.map(([startIdx, endIdx]) => {
    const slice = ops.slice(startIdx, endIdx + 1);
    const lines: DiffLine[] = slice.map((op) => ({
      type: op.type,
      line: op.type === "del" ? op.oldLine : op.newLine,
      text: op.text,
    }));
    const first = lines[0]?.line ?? 1;
    const last = lines[lines.length - 1]?.line ?? first;
    return { start: first, end: Math.max(first, last), lines };
  });
}
