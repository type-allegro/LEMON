import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { translate } from "./shared/l10n";
import {
  type Localizer,
  actorLabel,
  ageLabel,
  byCommandLabel,
  confidenceMark,
  confidenceName,
  keepWords,
  toolName,
  verifyLabel,
  DAY,
  HOUR,
  MINUTE,
  byCommand,
  clip,
  dayLabel,
  duration,
  relativeAge,
  verificationLabel,
} from "./format";
import { NOW } from "../test/fixtures";

describe("relative ages", () => {
  it("rounds down into the largest unit", () => {
    expect(relativeAge(NOW - 10_000, NOW)).toBe("just now");
    expect(relativeAge(NOW + 5_000, NOW)).toBe("just now");
    expect(relativeAge(NOW - 50_000, NOW)).toBe("1 min ago");
    expect(relativeAge(NOW - 2 * MINUTE - 30_000, NOW)).toBe("2 min ago");
    expect(relativeAge(NOW - 59 * MINUTE, NOW)).toBe("59 min ago");
    expect(relativeAge(NOW - HOUR, NOW)).toBe("1 h ago");
    expect(relativeAge(NOW - 23 * HOUR, NOW)).toBe("23 h ago");
    expect(relativeAge(NOW - DAY, NOW)).toBe("yesterday");
    expect(relativeAge(NOW - 3 * DAY, NOW)).toBe("3 days ago");
    expect(relativeAge(NOW - 30 * DAY, NOW)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("formats durations", () => {
    expect(duration(12_000)).toBe("12s");
    expect(duration(252_000)).toBe("4m 12s");
    expect(duration(65 * MINUTE)).toBe("1h 5m");
    expect(duration(51 * HOUR)).toBe("2d 3h");
  });

  it("names days", () => {
    expect(dayLabel(NOW - HOUR, NOW)).toBe("Today");
    expect(dayLabel(NOW - DAY, NOW)).toBe("Yesterday");
    expect(dayLabel(NOW - 5 * DAY, NOW)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("verification and text", () => {
  it("labels verification and clips text", () => {
    expect(verificationLabel("passed")).toBe("✓ checks passed");
    expect(verificationLabel("failed")).toBe("✕ checks failed");
    expect(verificationLabel("stale")).toBe("checks outdated");
    expect(verificationLabel("none")).toBe("not verified");
    expect(clip("a  b\nc", 10)).toBe("a b c");
    expect(clip("abcdefghij", 5)).toBe("abcd…");
  });
});

describe("by <command>", () => {
  it("cuts the command to 30 characters on one line", () => {
    expect(byCommand("npm run codegen")).toBe("by npm run codegen");
    expect(byCommand("a".repeat(30))).toBe(`by ${"a".repeat(30)}`);
    expect(byCommand("a".repeat(31))).toBe(`by ${"a".repeat(29)}…`);
    expect(byCommand("git   checkout\n -- src")).toBe("by git checkout -- src");
    expect(byCommand("x".repeat(100)).length).toBe(3 + 30);
  });
});

describe("labels in the chosen language", () => {
  const load = (language: "en" | "ko") =>
    JSON.parse(
      readFileSync(
        join(process.cwd(), "extension", "l10n", "src", `editor.${language}.json`),
        "utf8",
      ),
    ) as Record<string, string>;
  const make = (language: "en" | "ko"): Localizer => ({
    t: (key, args) => translate(load(language), load("en"), key, args, language),
    coded: (coded) => coded.text,
  });
  const reason = { code: "x.y", args: {}, text: "" };

  it("matches the English labels and has a Korean one for each", () => {
    const en = make("en");
    const ko = make("ko");
    const at = 1_000_000_000_000;
    for (const [diff, english, korean] of [
      [10_000, "just now", "방금"],
      [5 * MINUTE, "5 min ago", "5분 전"],
      [3 * HOUR, "3 h ago", "3시간 전"],
      [DAY + HOUR, "yesterday", "어제"],
      [4 * DAY, "4 days ago", "4일 전"],
    ] as const) {
      expect(ageLabel(en, at, at + diff)).toBe(english);
      expect(ageLabel(ko, at, at + diff)).toBe(korean);
    }
    expect(ageLabel(en, at, at + 4 * DAY)).toBe(relativeAge(at, at + 4 * DAY));
    expect(actorLabel(en, "person")).toBe("You");
    expect(actorLabel(ko, "person")).toBe("직접 수정");
    expect(verifyLabel(en, "passed")).toBe(verificationLabel("passed"));
    expect(verifyLabel(ko, "none")).toBe("검증 안 됨");
    expect(byCommandLabel(en, "node scripts/generate-everything-from-the-schema.mjs --all")).toBe(
      byCommand("node scripts/generate-everything-from-the-schema.mjs --all"),
    );
  });

  it("marks Likely and By command, and nothing else", () => {
    const en = make("en");
    expect(confidenceMark(en, { level: "likely", percent: 82, reason })).toBe("Likely 82%");
    expect(confidenceMark(en, { level: "command", percent: null, reason })).toBe("by command");
    expect(confidenceMark(en, { level: "exact", percent: null, reason })).toBe("");
    expect(confidenceMark(en, { level: "unattributed", percent: null, reason })).toBe("");
    expect(confidenceMark(en, null)).toBe("");
    expect(confidenceName(en, { level: "likely", percent: 82, reason })).toBe("Likely, 82%");
    expect(confidenceName(en, { level: "command", percent: null, reason })).toBe("By command");
    expect(confidenceName(make("ko"), { level: "exact", percent: null, reason })).toBe(
      "정확히 일치",
    );
  });

  it("names an agent from the catalog and an other session by the label it was sent with", () => {
    const window = (language: "en" | "ko") =>
      JSON.parse(
        readFileSync(
          join(process.cwd(), "extension", "l10n", "src", `window.${language}.json`),
          "utf8",
        ),
      ) as Record<string, string>;
    const tool = (language: "en" | "ko") => ({
      t: (key: string) => translate(window(language), window("en"), key, undefined, language),
    });
    expect(toolName(tool("en"), "claude-code")).toBe("Claude Code");
    expect(toolName(tool("ko"), "cursor")).toBe(window("ko")["window.tool.cursor"]);
    expect(toolName(tool("en"), "budget-bot")).toBe("budget-bot");
    expect(toolName(tool("ko"), "other")).toBe("other");
  });
});

describe("keepWords (K4-2)", () => {
  it("puts a word joiner between the syllables of a Korean word and leaves other text alone", () => {
    const word = "네트워크";
    expect(keepWords(word)).toBe("네\u2060트\u2060워\u2060크");
    expect(keepWords(word).replaceAll("\u2060", "")).toBe(word);
    // A space is still a place to break; Latin text, digits and signs are untouched.
    expect(keepWords("위험: 네트워크 · npm install date-fns@4")).toBe(
      "위\u2060험: 네\u2060트\u2060워\u2060크 · npm install date-fns@4",
    );
    expect(keepWords("Risk: network")).toBe("Risk: network");
  });
});
