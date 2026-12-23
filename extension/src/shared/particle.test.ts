import { describe, expect, it } from "vitest";
import impact from "../../webview/l10n/impact.ko.json";
import approval from "../../webview/l10n/approval.ko.json";
import { translate } from "./l10n";
import {
  endingOf,
  hasFinalConsonant,
  isParticlePair,
  PARTICLE_PAIRS,
  particle,
  SPOKEN_NAMES,
} from "./particle";

describe("particle", () => {
  it("uses particle-free wording for arbitrary map and decision names", () => {
    expect(
      translate(impact, {}, "flow.impact.how.importsModule", { module: "src/budget" }, "ko"),
    ).toBe("import: src/budget");
    expect(translate(approval, {}, "approval.question.key", { key: "Monthly reset" }, "ko")).toBe(
      "답변은 다음 결정으로 저장됩니다: Monthly reset",
    );
  });
  it("follows the jongseong of the last Hangul syllable", () => {
    expect(particle("사용자", "이/가")).toBe("가");
    expect(particle("사용자", "을/를")).toBe("를");
    expect(particle("사용자", "은/는")).toBe("는");
    expect(particle("사용자", "와/과")).toBe("와");
    expect(particle("사용자", "으로/로")).toBe("로");
    expect(particle("파일", "이/가")).toBe("이");
    expect(particle("파일", "을/를")).toBe("을");
    expect(particle("파일", "은/는")).toBe("은");
    expect(particle("파일", "와/과")).toBe("과");
    expect(particle("세션", "으로/로")).toBe("으로");
    // ㄹ takes 로, not 으로.
    expect(particle("파일", "으로/로")).toBe("로");
    expect(particle("서울", "으로/로")).toBe("로");
  });

  it("reads digits by their Korean names, so #14 ends in 사", () => {
    expect(particle("#14", "이/가")).toBe("가");
    expect(particle("14", "와/과")).toBe("와");
    expect(particle("#10", "이/가")).toBe("이"); // 십 영
    expect(particle("#3", "을/를")).toBe("을"); // 삼
    expect(particle("#6", "은/는")).toBe("은"); // 육
    expect(particle("#2", "이/가")).toBe("가"); // 이
    expect(particle("#5", "을/를")).toBe("를"); // 오
    expect(particle("#9", "이/가")).toBe("가"); // 구
    expect(particle("1", "으로/로")).toBe("로"); // 일: ㄹ
    expect(particle("7", "으로/로")).toBe("로"); // 칠: ㄹ
    expect(particle("8", "으로/로")).toBe("로"); // 팔: ㄹ
    expect(particle("3", "으로/로")).toBe("으로"); // 삼
    expect(particle("0", "이/가")).toBe("이"); // 영
  });

  it("reads Latin letters by their Korean letter name and skips trailing symbols", () => {
    expect(particle("src/a.ts", "을/를")).toBe("를"); // s: 에스
    expect(particle("src/a.ts", "이/가")).toBe("가");
    expect(particle("Claude Code", "이/가")).toBe("가"); // e: 이
    expect(particle("Claude Code", "와/과")).toBe("와");
    expect(particle("main", "은/는")).toBe("은"); // n: 엔
    expect(particle("MAIN", "은/는")).toBe("은");
    expect(particle("Codex CLI", "이/가")).toBe("가"); // i: 아이
    expect(particle("tool", "으로/로")).toBe("로"); // l: 엘 is ㄹ
    expect(particle("lemon.rs", "을/를")).toBe("를");
    expect(particle("npm", "을/를")).toBe("을"); // m: 엠
    expect(particle("user", "으로/로")).toBe("로"); // r: 알 is ㄹ
    expect(particle("user", "이/가")).toBe("이");
    expect(particle('"npm test"', "을/를")).toBe("를");
    expect(particle("패키지 (npm)", "을/를")).toBe("을");
    expect(particle("README.md   ", "이/가")).toBe("가"); // d: 디
  });

  it("treats a word with no letter or digit, other scripts and the empty word as ending in a vowel", () => {
    expect(particle("", "이/가")).toBe("가");
    expect(particle("", "을/를")).toBe("를");
    expect(particle("", "으로/로")).toBe("로");
    expect(particle("---", "은/는")).toBe("는");
    expect(particle("東京", "이/가")).toBe("가");
    expect(particle("ㄱ", "이/가")).toBe("이");
    expect(particle("ㅏ", "이/가")).toBe("가");
  });

  it("knows the other families and both orders of 와/과", () => {
    expect(particle("파일", "과/와")).toBe("과");
    expect(particle("사용자", "과/와")).toBe("와");
    expect(particle("파일", "이나/나")).toBe("이나");
    expect(particle("사용자", "이나/나")).toBe("나");
    expect(particle("사용자", "이에요/예요")).toBe("예요");
    expect(particle("파일", "이에요/예요")).toBe("이에요");
    expect(particle("파일", "아/야")).toBe("아");
    expect(particle("서울", "으로서/로서")).toBe("로서");
  });

  it("shows the first form of a pair it does not know", () => {
    expect(isParticlePair("이/가")).toBe(true);
    expect(isParticlePair("x/y")).toBe(false);
    expect(particle("파일", "x/y")).toBe("x");
  });

  it("reads product and tool names by their spoken Korean form (section 6.13)", () => {
    expect(particle("Cursor", "을/를")).toBe("를");
    expect(particle("Cursor", "이/가")).toBe("가");
    expect(particle("Codex", "을/를")).toBe("를");
    expect(particle("Codex", "이/가")).toBe("가");
    expect(particle("Claude Code", "을/를")).toBe("를");
    expect(particle("Claude Code", "이/가")).toBe("가");
    expect(particle("Claude", "을/를")).toBe("를");
    expect(particle("Copilot", "을/를")).toBe("을");
    expect(particle("Git", "을/를")).toBe("을");
    expect(particle("Git", "으로/로")).toBe("으로");
    expect(particle("GitHub", "을/를")).toBe("를");
    expect(particle("VS Code", "을/를")).toBe("를");
    expect(particle("LEMON", "을/를")).toBe("을");
    expect(particle("Node", "을/를")).toBe("를");
    expect(particle("Rust", "을/를")).toBe("를");
    expect(particle("Python", "을/를")).toBe("을");
    expect(particle("Docker", "을/를")).toBe("를");

    // Case-insensitive whole value and trailing-word matches (multi-word before single word).
    expect(particle("cursor", "을/를")).toBe("를");
    expect(particle("CURSOR", "을/를")).toBe("를");
    expect(particle("데스크톱의 Cursor", "을/를")).toBe("를");
    expect(particle("데스크톱의 Codex", "을/를")).toBe("를");
    expect(particle("데스크톱의 Claude Code", "을/를")).toBe("를");
    expect(particle("데스크톱의 VS Code", "을/를")).toBe("를");
    expect(particle("데스크톱의 Git", "을/를")).toBe("을");
    expect(particle("도구(Cursor)", "을/를")).toBe("를");
    expect(particle('"Claude Code"', "을/를")).toBe("를");

    // Values not in the table keep the letter rule ("Code" alone is not in the table).
    expect(SPOKEN_NAMES).not.toHaveProperty("code");
    expect(particle("user", "을/를")).toBe("을"); // r -> 알
    expect(particle("Foo Bar", "을/를")).toBe("을"); // r -> 알
    expect(particle("Foo Code", "을/를")).toBe("를"); // e -> 이
    expect(particle("src/cursor.ts", "을/를")).toBe("를"); // s -> 에스
    expect(particle("lemon.rs", "을/를")).toBe("를"); // s -> 에스
  });

  it("exposes the ending", () => {
    expect(particle("src/budget", "을/를")).toBe("을");
    expect(particle("Monthly reset", "으로/로")).toBe("으로");
    expect(particle("src\\limit", "은/는")).toBe("은");
    expect(endingOf("파일")).toBe("rieul");
    expect(endingOf("파일들")).toBe("rieul");
    expect(endingOf("한")).toBe("consonant");
    expect(endingOf("가")).toBe("vowel");
    expect(hasFinalConsonant("파일")).toBe(true);
    expect(hasFinalConsonant("사용자")).toBe(false);
    for (const key of Object.keys(PARTICLE_PAIRS)) expect(key).toMatch(/^[^/]+\/[^/]+$/);
  });
});
