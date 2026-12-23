// What became of each hook event of a kill run (docs/extension.md section 25, N5): the links a
// hook event passes on its way into the journal, from three sources that name the same event:
//   - the harness, which started `lemon-host record` for it (process ID, when stdin was written
//     and closed, the exit code);
//   - the trace of the spool (LEMON_SPOOL_TRACE, section 4.1), in which `record` and the host's
//     ingest write one line per step: started, input read, temporary file written, renamed or
//     given up and why, taken over by the host when it was left unrenamed, seen by the host,
//     stored;
//   - the journal, read at the end.
// A lost event then names the last link it reached. Nothing here decides whether a run passes.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** The lines of a JSON lines file; a line cut short by a kill is left out. */
export function jsonLines(file) {
  if (!existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {}
  }
  return rows;
}

/** Every file below `dir` as `<relative name>  <bytes>  <modified, ISO>`, sorted by name. */
export function listTree(dir, prefix = "") {
  if (!existsSync(dir)) return [`(no folder ${dir})`];
  const rows = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      rows.push(`${prefix}${entry.name}/`);
      rows.push(...listTree(path, `${prefix}${entry.name}/`));
      continue;
    }
    try {
      const stat = statSync(path);
      rows.push(`${prefix}${entry.name}  ${stat.size}  ${stat.mtime.toISOString()}`);
    } catch {
      rows.push(`${prefix}${entry.name}  (gone)`);
    }
  }
  return rows;
}

const after = (from, to) => (from == null || to == null ? null : to - from);

/**
 * One row per hook event the harness sent.
 * - `hooks`: `{ hook, command, pid, spawnedAt, stdinEndCalledAt, stdinFinishedAt, exitedAt, exit }`
 * - `trace`: the lines of the spool trace
 * - `events`: `{ seq, command }` of the journal
 * - `gaps`: `{ from, to }` spans in which the harness's own event loop did not run
 */
export function hookEvidence({ hooks, trace, events, gaps = [] }) {
  const hostLines = new Map();
  for (const line of trace) {
    if (line.who !== "host" || !line.name) continue;
    const list = hostLines.get(line.name) ?? [];
    list.push(line);
    hostLines.set(line.name, list);
  }
  const rows = new Map();
  for (const event of events) {
    if (!event.command) continue;
    const list = rows.get(event.command) ?? [];
    list.push(event.seq);
    rows.set(event.command, list);
  }
  return hooks.map((h) => {
    // Process IDs come back on Windows: the lines of this hook are the ones its process wrote
    // while it lived (hook events are sent one at a time).
    const mine = trace.filter(
      (l) =>
        l.who === "record" &&
        l.pid === h.pid &&
        l.at >= h.spawnedAt - 100 &&
        l.at <= (h.exitedAt ?? Number.MAX_SAFE_INTEGER) + 100,
    );
    const step = (name) => mine.find((l) => l.step === name) ?? null;
    const [start, input, written, published] = ["start", "input", "written", "published"].map(step);
    const stopped =
      step("gave-up") ?? step("not-written") ?? step("not-published") ?? step("nothing-to-keep");
    const name = written?.name ?? null;
    const host = name ? (hostLines.get(name) ?? []) : [];
    const seen = host.find((l) => l.step === "seen") ?? null;
    const stored = host.find((l) => l.step === "stored") ?? null;
    // The host renamed a file its `record` left under the temporary name (section 4.1).
    const adopted = host.find((l) => l.step === "adopted") ?? null;
    const refused = host.filter((l) => !["seen", "stored", "adopted"].includes(l.step));
    const seq = rows.get(h.command) ?? [];
    const blocked = gaps
      .filter((g) => g.to >= h.spawnedAt && g.from <= (h.exitedAt ?? Number.MAX_SAFE_INTEGER))
      .map((g) => ({ fromMs: g.from - h.spawnedAt, forMs: g.to - g.from }));

    let last;
    if (seq.length > 0) last = `stored in the journal (seq ${seq.join(", ")})`;
    else if (stored) last = "the host stored the file, but the journal has no row for it";
    else if (seen)
      last = `the host saw the file and did not store it (${refused.map((l) => l.step).join(", ") || "no further line"})`;
    else if (published) last = "record renamed the file to .json; the host never saw it";
    else if (written)
      last = `record wrote the .tmp file and did not rename it (${stopped ? `${stopped.step}${stopped.while ? ` while ${stopped.while}` : ""}${stopped.error ? `: ${stopped.error}` : ""}` : "no further line"})`;
    else if (stopped)
      last = `record ${stopped.step === "gave-up" ? `gave up after ${stopped.ms} ms while ${stopped.while}` : stopped.step}, before it wrote any file${stopped.error ? ` (${stopped.error})` : ""}`;
    else if (input) last = "record read its input and wrote no further line";
    else if (start) last = "record started and wrote no further line";
    else if (h.pid != null)
      last = `the harness started record (exit ${h.exit ?? "unknown"}); record wrote no trace line`;
    else last = "the harness could not start record";

    return {
      hook: h.hook,
      command: h.command,
      lost: seq.length === 0,
      last,
      harness: {
        pid: h.pid ?? null,
        spawnedAt: h.spawnedAt,
        stdinEndCalledMs: after(h.spawnedAt, h.stdinEndCalledAt),
        stdinClosedMs: after(h.spawnedAt, h.stdinFinishedAt),
        exitedMs: after(h.spawnedAt, h.exitedAt),
        exit: h.exit ?? null,
        // Spans in which the harness could not close stdin or see the exit: it was not running.
        eventLoopBlocked: blocked,
      },
      record: {
        startedMs: after(h.spawnedAt, start?.at),
        input: input
          ? {
              ms: after(h.spawnedAt, input.at),
              bytes: input.bytes,
              tookMs: input.ms,
              end: input.end,
            }
          : null,
        written: written
          ? { ms: after(h.spawnedAt, written.at), name: written.name, bytes: written.bytes }
          : null,
        publishedMs: after(h.spawnedAt, published?.at),
        stopped: stopped
          ? {
              ms: after(h.spawnedAt, stopped.at),
              step: stopped.step,
              while: stopped.while ?? null,
              afterMs: stopped.ms ?? null,
              error: stopped.error ?? null,
            }
          : null,
      },
      host: {
        adoptedMs: after(h.spawnedAt, adopted?.at),
        seenMs: after(h.spawnedAt, seen?.at),
        storedMs: after(h.spawnedAt, stored?.at),
        events: stored?.events ?? null,
        other: refused.map((l) => l.step),
      },
      journal: { seq },
    };
  });
}

/** One sentence for a row: what the event's last link was, and what the harness did meanwhile. */
export function sentence(row) {
  const h = row.harness;
  const parts = [`hook ${row.hook} (record process ${h.pid ?? "none"}): ${row.last}`];
  if (row.record.startedMs != null) parts.push(`record started ${row.record.startedMs} ms after`);
  parts.push(
    h.stdinClosedMs == null
      ? "the harness never closed its stdin"
      : `the harness closed its stdin after ${h.stdinClosedMs} ms`,
  );
  for (const gap of h.eventLoopBlocked) {
    parts.push(
      `the harness's event loop did not run for ${gap.forMs} ms from ${gap.fromMs} ms after the spawn`,
    );
  }
  return parts.join("; ");
}
