// What the measurement leaves behind (docs/desktop.md chapter 17): every value in measure.json, and one
// table for a person in measure.md.
import { execFileSync } from "node:child_process";
import { cpus, release, totalmem } from "node:os";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machine } from "./system.mjs";

/** The computer without the name of anybody. */
export function computer() {
  const { cpu, os, gpu } = machine() ?? {};
  return {
    cpu: cpu?.model ?? cpus()[0]?.model.trim() ?? null,
    cores: cpus().length,
    memoryGiB: Math.round((totalmem() / 2 ** 30) * 10) / 10,
    ...{ os: os?.distro ?? process.platform + " " + release(), gpu: gpu ?? null },
  };
}

/** The screen the window stands on. A display without a graphics card draws everything on the cores. */
export function displayOf() {
  if (process.platform !== "linux") return "the desktop";
  if (process.env.LEMONADE_MEASURE_DISPLAY) return process.env.LEMONADE_MEASURE_DISPLAY;
  if (!process.env.DISPLAY) return "none";
  let size = "";
  try {
    const said = execFileSync("xdpyinfo", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    size = /dimensions:\s+(\S+)/.exec(said)?.[1] ?? "";
  } catch {
    // Without the tool the size stays out.
  }
  return ("X11, " + size).replace(/, $/, "");
}

const UNITS = { ms: "ms", percent: "%", mb: "MB" };
const plain = (value) =>
  value === null || value === undefined
    ? "none"
    : !Number.isFinite(value)
      ? "never"
      : String(Number(value.toFixed(Math.abs(value) < 10 ? 2 : Math.abs(value) < 100 ? 1 : 0)));
const said = (value, unit) =>
  plain(value) + (Number.isFinite(value) ? " " + (UNITS[unit] ?? unit) : "");

const row = (cells) =>
  "| " + cells.map((cell) => String(cell).replaceAll("|", "\\|")).join(" | ") + " |";
const table = (heads, rows) =>
  [row(heads), row(heads.map(() => "---")), ...rows.map(row)].join("\n");

const isOver = ({ less }) => less !== undefined;
const limitOf = ({ checks, unit }) =>
  checks
    .map(
      (one) => one.stat + " " + said(one.most, unit) + (isOver(one) ? " over the empty one" : ""),
    )
    .join(", ") || "none";
/** The numbers that have a column. Of another one the table says beside the answer what it was. */
const COLUMNS = ["median", "p95", "most"];
const metOf = ({ met, checks, unit, speaks }) =>
  [
    met === null ? "no limit" : met ? "yes" : "**NO**",
    ...checks
      .filter((one) => isOver(one) || !COLUMNS.includes(one.stat))
      .map((one) => {
        const what = one.stat + (isOver(one) ? " over it " : " ") + said(one.value, unit);
        // The row has the numbers of one kind, and another one can come nearer to this limit.
        return speaks && one.what !== speaks ? what + " (" + one.what + ")" : what;
      }),
  ].join(", ");
const loadOf = ({ load: { before, during } }) =>
  before.busyPercent +
  " / " +
  during.busyPercent +
  " %, " +
  plain(before.diskMs) +
  " / " +
  plain(during.diskMs) +
  " ms";

/** The text of measure.md. */
export function written(result) {
  const { about, computer: on, lines, failed } = result;
  const missed = lines.filter(({ met }) => met === false);
  const marks = [];
  const markOf = (text) => {
    if (!marks.includes(text)) marks.push(text);
    return " [" + (marks.indexOf(text) + 1) + "]";
  };
  const main = lines.map((line) => [
    line.what +
      (line.speaks ? " (" + line.speaks + ")" : "") +
      (line.note ? markOf(line.note) : ""),
    line.runs,
    ...[line.median, line.p95, line.most].map((value) => said(value, line.unit)),
    limitOf(line),
    metOf(line),
    loadOf(line),
  ]);
  const parts = lines
    .map((line) => ({ ...line, shown: line.kinds.length > 0 ? line.kinds : line.parts }))
    .filter(({ shown }) => shown.length > 1)
    .map((line) =>
      [
        "### " + line.what,
        "",
        table(
          ["Kind", "Runs", "Median", "p95", "Most"],
          line.shown.map((part) => [
            part.what,
            part.values.length,
            ...[part.median, part.p95, part.most].map((value) => said(value, line.unit)),
          ]),
        ),
      ].join("\n"),
    );
  const hows = lines.map((line) => "- **" + line.what + ":** " + line.how + ".");
  const facts = [
    ["LEMON", about.version + ", commit " + about.commit + ", host: " + about.hostBuild],
    ["Computer", on.cpu + ", " + on.cores + " cores, " + on.memoryGiB + " GB"],
    ["System", on.os],
    ["Display", result.display],
    ["Began", result.began],
    ["Rows", result.rows.join(", ")],
  ];
  const head = [
    "# How quick LEMON is",
    "",
    "The numbers of chapter 17 of `docs/desktop.md`, taken on a package by `node scripts/measure.mjs`. No agent and no model runs: the hooks and the transcripts are written the way each agent writes them.",
    "",
    ...result.warnings.flatMap((warning) => ["> **" + warning + "**", ""]),
    table(["", ""], facts),
    "",
    failed.length > 0
      ? "**Not measured: " +
        failed.map(({ row: name, why }) => name + " (" + why + ")").join("; ") +
        "**"
      : missed.length > 0
        ? "**" + missed.length + " of " + lines.length + " lines miss their limit.**"
        : "Every line is within its limit.",
    "",
    table(["What", "Runs", "Median", "p95", "Most", "Limit", "Met", "Load"], main),
    "",
    (lines.some(({ speaks }) => speaks)
      ? "A line with a name in round brackets has several kinds. The limit holds for each of them, and the numbers are those of the kind that comes nearest to it. "
      : "") +
      "*Load* is how busy the cores were before the row and during it, LEMON included, and how long the disk took to confirm a small write. The host waits for the disk with everything it stores.",
    ...(marks.length > 0
      ? ["", ...marks.map((mark, i) => "[" + (i + 1) + "] " + mark + ".  ")]
      : []),
  ];
  return [
    ...head,
    "",
    "## How each number is taken",
    "",
    "Both processes read the clock of the computer. A frame counts when `requestAnimationFrame` ran twice after the change.",
    "",
    ...hows,
    "",
    "## What only a real conversation can give",
    "",
    ...result.real.map((one) => "- " + one),
    ...(parts.length > 0 ? ["", "## Kind by kind", "", parts.join("\n\n")] : []),
    "",
  ].join("\n");
}

/**
 * The last line of the script and what it ends with: 1 for a missed limit, 2 for a row without numbers,
 * 3 when every limit was met but not as the table asks for it, which passes nothing.
 */
export function verdict({ failed, missed, lines, warnings = [] }) {
  if (failed.length > 0) {
    const names = failed.map(({ row: name }) => name).join(", ");
    return { text: "MEASURE: FAIL, not measured: " + names, code: 2 };
  }
  if (missed.length > 0) {
    const share = missed.length + " of " + lines.length;
    return { text: "MEASURE: FAIL, " + share + " lines miss their limit", code: 1 };
  }
  if (warnings.length > 0) return { text: "MEASURE: TRIAL ONLY. " + warnings.join(" "), code: 3 };
  return { text: "MEASURE: PASS " + lines.length + " lines", code: 0 };
}

export function writeResults(folder, result) {
  mkdirSync(folder, { recursive: true });
  const never = (_key, value) => (value === Infinity ? "never" : value);
  writeFileSync(join(folder, "measure.json"), JSON.stringify(result, never, 1) + "\n");
  writeFileSync(join(folder, "measure.md"), written(result));
}
