import { afterEach, describe, expect, it } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { clockTime, minutesCount, minutesPassed } from "./time.ts";

afterEach(() => setLanguage("en"));

describe("the words of time", () => {
  // In the time zone of this computer, which a time of day is told in.
  const at = new Date(2026, 11, 25, 14, 31, 40).getTime();

  it("tell a time of day in 24 hours in both languages", () => {
    expect(clockTime(at)).toBe("14:31");
    expect(clockTime(new Date(2026, 11, 25, 9, 5).getTime())).toBe("09:05");
    setLanguage("ko");
    expect(clockTime(at)).toBe("14:31");
  });

  it("count the full minutes that passed", () => {
    expect(minutesPassed(3.9)).toBe("3 min");
    setLanguage("ko");
    expect(minutesPassed(3.9)).toBe("3분째");
  });

  it("count the minutes of a length", () => {
    expect(minutesCount(4.6)).toBe("5 min");
    setLanguage("ko");
    expect(minutesCount(4.6)).toBe("5분");
  });
});
