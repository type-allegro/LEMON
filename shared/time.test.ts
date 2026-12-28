import { describe, expect, it } from "vitest";
import { format } from "./l10n.ts";
import { timeOfDay } from "./time.ts";

// A moment of the person's own day, whatever the time zone of the machine running the test.
const at = new Date(2026, 11, 21, 13, 53, 59).getTime();
const morning = new Date(2026, 11, 21, 9, 5, 7).getTime();
const midnight = new Date(2026, 11, 21, 0, 7).getTime();
const spaces = (text: string) => text.replace(/\s/g, " ");

describe("timeOfDay: the one time format of every page (N3-P2-25)", () => {
  it("writes 24 hours in both languages, with two digits", () => {
    for (const language of ["en", "ko"]) {
      expect(timeOfDay(at, language)).toBe("13:53");
      expect(timeOfDay(morning, language)).toBe("09:05");
      expect(timeOfDay(midnight, language)).toBe("00:07");
    }
  });

  it("adds seconds only where asked", () => {
    expect(spaces(timeOfDay(at, "en", { seconds: true }))).toBe("13:53:59");
    expect(spaces(timeOfDay(at, "ko", { seconds: true }))).toBe("13:53:59");
  });

  it("puts the month and day before a moment of another day", () => {
    expect(spaces(timeOfDay(at, "en", { date: true }))).toBe("Dec 21, 13:53");
    expect(spaces(timeOfDay(at, "ko", { date: true, seconds: true }))).toBe("12월 21일 13:53:59");
  });

  it("is what a host sentence's {name, time} writes", () => {
    expect(format("Your prompt at {at, time}", { at }, "en")).toBe(
      `Your prompt at ${timeOfDay(at, "en")}`,
    );
    expect(format("{at, time}에 보낸 프롬프트", { at }, "ko")).toBe(
      `${timeOfDay(at, "ko")}에 보낸 프롬프트`,
    );
  });
});
