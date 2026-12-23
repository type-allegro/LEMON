// Event latency (docs/extension.md section 5.5).
import { readFileSync } from "node:fs";
import { L10n } from "./l10n";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LATENCY_COMMANDS,
  LatencyLog,
  MAX_SAMPLES,
  PENDING_MS,
  SOURCES,
  percentile,
  sourceOf,
  type TrackedEvent,
} from "./latency";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
// Read once, as the extension's `fileSources` reads each language file once: `L10n.t` asks for
// the chosen language and for English on every call, and a report makes over a hundred calls.
const catalogs = {
  en: read("l10n/src/latency.en.json") as Record<string, string>,
  ko: read("l10n/src/latency.ko.json") as Record<string, string>,
};
const catalog = (language: "en" | "ko") => catalogs[language];

/** `t` of the extension in one language, from the catalogs of this slice. */
function translator(language: "en" | "ko") {
  const l10n = new L10n({
    displayLanguage: () => language,
    setting: () => "auto",
    bundle: (lang) => catalog(lang),
    catalog: () => undefined,
    loaded: () => undefined,
  });
  return (key: string, args?: Record<string, string | number>) => l10n.t(key, args);
}
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

/** An event of session 1 as the watch loop merges it: by default one that never changed. */
function event(seq: number, at: number, over: Partial<TrackedEvent> = {}): TrackedEvent {
  return { id: seq, seq, at, actor: "claude-code", session: 1, detail: { kind: "edit" }, ...over };
}

describe("latency", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of LATENCY_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });
});

describe("latency catalogs", () => {
  it("hold every string the command shows, in English and in Korean", () => {
    const t = { en: translator("en"), ko: translator("ko") };
    expect(t.en("latency.message", { count: 1 })).toBe(
      "1 event latency sample is in the LEMON output.",
    );
    expect(t.en("latency.message", { count: 3 })).toBe(
      "3 event latency samples are in the LEMON output.",
    );
    expect(t.ko("latency.message", { count: 3 })).toBe(
      "이벤트 지연 표본 3개를 LEMON 출력에 기록했습니다.",
    );
    expect(t.en("latency.save")).toBe("Save as JSON");
    expect(t.ko("latency.save")).toBe("JSON으로 저장");
    expect(t.ko("latency.saved", { path: "/x/y.json" })).toContain("/x/y.json");
    for (const source of SOURCES) {
      expect(t.en(`latency.source.${source}`)).not.toMatch(/^latency\./);
      expect(t.ko(`latency.source.${source}`)).not.toMatch(/^latency\./);
    }
  });
});

describe("sourceOf", () => {
  it("names the channel that brought an event", () => {
    expect(sourceOf(event(1, 0))).toBe("hook");
    expect(sourceOf(event(1, 0), "hook")).toBe("hook");
    expect(sourceOf(event(1, 0), "driven")).toBe("driven");
    expect(sourceOf(event(1, 0), "transcript")).toBe("transcript");
    expect(sourceOf(event(1, 0), "import")).toBe("transcript");
    expect(sourceOf(event(1, 0, { actor: "person" }))).toBe("vscode");
    expect(sourceOf(event(1, 0, { actor: "git", detail: { kind: "commit" } }))).toBe("vscode");
    expect(
      sourceOf(event(1, 0, { actor: "person", detail: { kind: "command", terminal: "bash" } })),
    ).toBe("terminal");
    for (const name of ["mcp__lemon__report_step", "ask_decision"]) {
      expect(sourceOf(event(1, 0, { detail: { kind: "tool", name } }), "hook")).toBe("mcp");
    }
    expect(
      sourceOf(event(1, 0, { detail: { kind: "tool", name: "mcp__other__report_step" } })),
    ).toBe("hook");
    expect(sourceOf(event(1, 0, { detail: { kind: "tool", name: "Bash" } }), "driven")).toBe(
      "driven",
    );
  });
});

describe("percentile", () => {
  it("is the nearest rank of the sorted values", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile(values, 100)).toBe(100);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBe(0);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
  });
});

describe("LatencyLog", () => {
  it("takes no sample of a commit, which waits until HEAD has rested", () => {
    const log = new LatencyLog({ now: () => 0 });
    log.rendered("a", 1, 1, 0);
    log.track("a", [event(2, 100, { detail: { kind: "commit" } }), event(3, 4_000)]);
    expect(log.rendered("a", 1, 3, 4_200)).toBe(1);
    expect(log.samples().map((s) => s.id)).toEqual([3]);
  });

  it("takes a sample once per event when the window paints it", () => {
    const lines: string[] = [];
    let now = 10_000;
    const log = new LatencyLog({
      file: "samples.jsonl",
      now: () => now,
      append: (_f, t) => lines.push(t),
    });
    expect(log.rendered("w", 1, 0, 9_000)).toBe(0);
    log.track("w", [event(1, 9_700), event(2, 9_900)]);
    log.track("w", [event(2, 9_900)]);
    expect(log.rendered("w", 1, 1, 10_050)).toBe(1);
    expect(log.rendered("w", 1, 2, 10_100)).toBe(1);
    // Painted again, or tracked again after it was sampled: nothing more.
    expect(log.rendered("w", 1, 2, 10_200)).toBe(0);
    log.track("w", [event(1, 9_700)]);
    expect(log.rendered("w", 1, 9, 10_300)).toBe(0);
    expect(log.samples()).toEqual([
      { id: 1, seq: 1, source: "hook", eventAt: 9_700, renderedAt: 10_050, latencyMs: 350 },
      { id: 2, seq: 2, source: "hook", eventAt: 9_900, renderedAt: 10_100, latencyMs: 200 },
    ]);
    expect(lines.map((l) => JSON.parse(l))).toEqual(log.samples());
    expect(lines.every((l) => l.endsWith("\n") && !l.slice(0, -1).includes("\n"))).toBe(true);
    now += 1;
  });

  it("counts only the events up to what the window painted, per workspace", () => {
    const log = new LatencyLog({ now: () => 0 });
    log.rendered("a", 1, 0, 0);
    log.track("a", [event(5, 100)]);
    log.track("b", [event(5, 100)]);
    expect(log.rendered("a", 1, 4, 200)).toBe(0);
    expect(log.rendered("a", 1, 5, 200)).toBe(1);
    expect(log.rendered("b", 1, 4, 250)).toBe(0);
    expect(log.rendered("b", 1, 6, 300)).toBe(1);
    expect(log.samples().map((s) => s.latencyMs)).toEqual([100, 200]);
  });

  it("samples a command at its start, not again when it ended four seconds later", () => {
    const log = new LatencyLog({ now: () => 0 });
    log.rendered("a", 1, 1, 0);
    log.track("a", [event(2, 1_000)]);
    expect(log.rendered("a", 1, 2, 1_300)).toBe(1);
    // Its end is the same event with a new place in the journal.
    log.track("a", [event(3, 1_000, { id: 2 })]);
    expect(log.rendered("a", 1, 3, 5_300)).toBe(0);
    // Painted for the first time when it had ended already: once too.
    log.track("a", [event(4, 6_000)]);
    log.track("a", [event(5, 6_000, { id: 4 })]);
    expect(log.rendered("a", 1, 5, 6_200)).toBe(1);
    expect(log.samples().map((s) => s.latencyMs)).toEqual([300, 200]);
  });

  it("takes no sample of what has no row, nor of an edit whose time is its command's", () => {
    const log = new LatencyLog({ now: () => 0 });
    log.rendered("a", 1, 1, 0);
    log.track("a", [
      event(2, 100, { detail: { kind: "usage" } }),
      event(3, 100, { detail: { kind: "telemetry", name: "claude_code.api_request" } }),
      event(4, 100, { detail: { kind: "edit", via: 7 } }),
      event(5, 100),
      event(6, 100, {
        detail: { kind: "approval", approval: "a-1", phase: "decided", decision: "allow" },
        summaryCode: { code: "approval.event.rule" },
      }),
      // A request the person answers has its row.
      event(7, 100, {
        detail: { kind: "approval", approval: "a-2", phase: "decided", decision: "allow" },
        summaryCode: { code: "approval.event.approved" },
      }),
    ]);
    expect(log.rendered("a", 1, 7, 400)).toBe(2);
    expect(log.samples().map((s) => s.id)).toEqual([5, 7]);
  });

  it("takes no sample of what came while the window was covered", () => {
    let now = 1_000;
    const log = new LatencyLog({ now: () => now });
    log.rendered("a", 1, 1, now, 500);
    log.track("a", [event(2, now)]);
    // Another tab for 20 s; the page then paints the state it had, and the new one after it.
    now = 21_000;
    const front = now;
    expect(log.rendered("a", 1, 1, 21_050, front)).toBe(0);
    expect(log.rendered("a", 1, 2, 21_100, front)).toBe(0);
    now = 22_000;
    log.track("a", [event(3, now)]);
    expect(log.rendered("a", 1, 3, 22_250, front)).toBe(1);
    expect(log.samples().map((s) => s.latencyMs)).toEqual([250]);
  });

  it("takes no sample of another session, nor of what it did before the person came to it", () => {
    const log = new LatencyLog({ now: () => 0 });
    log.rendered("a", 1, 1, 0);
    log.track("a", [event(2, 100, { session: 2 }), event(3, 100)]);
    expect(log.rendered("a", 1, 3, 200)).toBe(1);
    expect(log.rendered("a", 2, 2, 9_000)).toBe(0);
    log.track("a", [event(4, 9_100, { session: 2 })]);
    expect(log.rendered("a", 2, 4, 9_400)).toBe(1);
    expect(log.samples().map((s) => [s.id, s.latencyMs])).toEqual([
      [3, 100],
      [4, 300],
    ]);
  });

  it("lets the contract 1 views stand for the window until a webview reports", () => {
    const log = new LatencyLog({ now: () => 0 });
    log.track("a", [event(1, 100)]);
    expect(log.renderedViews(150)).toBe(1);
    expect(log.rendered("a", 1, 1, 160)).toBe(0);
    log.track("a", [event(2, 200)]);
    expect(log.rendered("a", 1, 2, 260)).toBe(1);
    log.track("a", [event(3, 300)]);
    expect(log.renderedViews(350)).toBe(0);
    expect(log.rendered("a", 1, 3, 380)).toBe(1);
    expect(log.samples().map((s) => s.latencyMs)).toEqual([50, 60, 80]);
  });

  it("forgets events nobody showed and keeps the newest 2000 samples", () => {
    let now = 0;
    const log = new LatencyLog({ now: () => now });
    log.track("a", [event(1, 0)]);
    now = PENDING_MS + 1;
    log.track("a", [event(2, now)]);
    expect(log.renderedViews(now + 5)).toBe(1);
    expect(log.samples()[0]?.seq).toBe(2);
    log.clear();
    const many = Array.from({ length: MAX_SAMPLES + 25 }, (_, i) => event(i + 1, now));
    log.track("a", many);
    log.renderedViews(now + 10);
    expect(log.samples()).toHaveLength(MAX_SAMPLES);
    expect(log.samples()[0]?.seq).toBe(26);
  });

  it("reports p50, p95 and the maximum per source and the newest 50 samples", () => {
    const log = new LatencyLog({ now: () => 0 });
    const events = Array.from({ length: 60 }, (_, i) =>
      event(i + 1, 1000 - (i + 1) * 10, i % 3 === 0 ? { actor: "person" } : {}),
    );
    log.track("a", events);
    log.renderedViews(1000);
    const summary = log.summary();
    expect(Object.keys(summary)).toEqual([...SOURCES]);
    expect(summary.vscode.count).toBe(20);
    expect(summary.hook.count).toBe(40);
    expect(summary.driven.count).toBe(0);
    expect(summary.hook.max).toBeGreaterThanOrEqual(summary.hook.p95);
    expect(summary.hook.p95).toBeGreaterThanOrEqual(summary.hook.p50);
    const text = log.report(translator("en"));
    expect(text).toMatch(/^Event latency: 60 samples/);
    for (const source of SOURCES) expect(text).toContain(source);
    expect(text.match(/^ {2}seq /gm)).toHaveLength(50);
    expect(text).toMatch(/Newest 50:/);
    const korean = log.report(translator("ko"));
    expect(korean).toMatch(/^이벤트 지연: 표본 60개/);
    expect(korean).toContain("최근 50개:");
    expect(korean).toContain("터미널");
    expect(korean.match(/^ {2}seq /gm)).toHaveLength(50);
    expect(korean).not.toMatch(/Event latency|Newest|samples/);
    expect(JSON.parse(JSON.stringify(log))).toMatchObject({ summary: { hook: { count: 40 } } });
    expect(log.toJSON().samples).toHaveLength(60);
  });

  it("never fails the window when the log file cannot be written", () => {
    const log = new LatencyLog({
      file: "/nonexistent/x",
      now: () => 0,
      append: () => {
        throw new Error("denied");
      },
    });
    log.track("a", [event(1, 0)]);
    expect(log.renderedViews(10)).toBe(1);
  });
});
