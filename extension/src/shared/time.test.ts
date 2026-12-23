import { describe, expect, it } from "vitest";
import { format } from "./l10n";
import { timeOfDay } from "./time";

// A moment of the person's own day, whatever the time zone of the machine running the test.
const at = new Date(2026, 11, 21, 13, 53, 59).getTime();
const morning = new Date(2026, 11, 21, 9, 5, 7).getTime();
const spaces = (text: string) => text.replace(/\s/g, " ");

describe("timeOfDay: the one time format of every page (N3-P2-25)", () => {
  it("writes the hour as a plain number in the language's own clock", () => {
    expect(spaces(timeOfDay(at, "en"))).toBe("1:53 PM");
    expect(spaces(timeOfDay(morning, "en"))).toBe("9:05 AM");
    expect(spaces(timeOfDay(at, "ko"))).toBe("오후 1:53");
    expect(spaces(timeOfDay(morning, "ko"))).toBe("오전 9:05");
  });

  it("adds seconds only where asked", () => {
    expect(spaces(timeOfDay(at, "en", { seconds: true }))).toBe("1:53:59 PM");
    expect(spaces(timeOfDay(at, "ko", { seconds: true }))).toBe("오후 1:53:59");
  });

  it("puts the month and day before a moment of another day", () => {
    expect(spaces(timeOfDay(at, "en", { date: true }))).toBe("Dec 21, 1:53 PM");
    expect(spaces(timeOfDay(at, "ko", { date: true, seconds: true }))).toBe(
      "12월 21일 오후 1:53:59",
    );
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
