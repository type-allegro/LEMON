import { describe, expect, it } from "vitest";
import { setLanguage, t, type Language } from "../l10n/index.ts";
import { AHEAD_MS, timeOfEnd, untilOf } from "./until.ts";

const at = (day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, 11, day, hour, minute).getTime();
const NOW = at(29, 12);
const A = "claude-code/a";
const of = (until: number | null, reminders = [] as { call: string; at: number }[], now = NOW) =>
  untilOf({ id: A, limit: { until } }, reminders, now);

describe("what stands below the sentence of the agent", () => {
  it("hangs on the time its limit ends", () => {
    expect(of(null)).toBe("unknown");
    expect(of(at(29, 14))).toBe("ahead");
    expect(of(NOW + 1)).toBe("ahead");
    expect(of(NOW)).toBe("over");
    expect(of(at(28, 23))).toBe("over");
  });

  it("says that a notification is set only for this end of this conversation", () => {
    const until = at(29, 14);
    expect(of(until, [{ call: A, at: until }])).toBe("told");
    expect(of(until, [{ call: "codex/b", at: until }])).toBe("ahead");
    expect(of(until, [{ call: A, at: until - 1 }])).toBe("ahead");
    // The page can hear of the end a moment before the reminder is gone.
    expect(of(until, [{ call: A, at: until }], until)).toBe("over");
  });

  it("offers none that would be refused", () => {
    expect(of(NOW + AHEAD_MS)).toBe("ahead");
    expect(of(NOW + AHEAD_MS + 1)).toBe("far");
  });
});

describe("the time of the end", () => {
  const says = (language: Language, until: number) => {
    setLanguage(language);
    const time = timeOfEnd(until, language, NOW);
    return [t("limit.tell", { time }), t("limit.told", { time }), t("limit.over", { time })];
  };

  it("is the clock alone today", () => {
    expect(says("en", at(29, 14))).toEqual([
      "Tell me at 14:00",
      "LEMON tells you at 14:00",
      "The limit ended at 14:00",
    ]);
    expect(says("ko", at(29, 14))).toEqual([
      "14:00에 알림 받기",
      "LEMON이 14:00에 알립니다",
      "한도가 14:00에 풀렸습니다",
    ]);
  });

  it("has the day when that is another one", () => {
    expect(says("en", at(30, 9, 5))[0]).toBe("Tell me at Dec 30 09:05");
    expect(says("ko", at(30, 9, 5))[0]).toBe("12월 30일 09:05에 알림 받기");
    expect(says("en", at(28, 23))[2]).toBe("The limit ended at Dec 28 23:00");
    expect(says("en", at(2, 9, 0, 2027))[0]).toBe("Tell me at Dec 2, 2027 09:00");
  });
});
