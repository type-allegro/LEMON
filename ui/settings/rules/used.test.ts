import { afterEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import { dayOf, usedOf } from "./used.ts";

const at = (month: number, day: number, hours = 0, minutes = 0, year = 2026) =>
  new Date(year, month - 1, day, hours, minutes).getTime();
const NOW = at(12, 29, 14, 31);

afterEach(() => setLanguage("en"));

const CASES: [name: string, rule: Parameters<typeof usedOf>[0], en: string, ko: string][] = [
  ["never", { used: 0, last: null }, "Not used yet", "아직 사용하지 않음"],
  [
    "once today",
    { used: 1, last: at(12, 29, 9, 5) },
    "Used once, today 09:05",
    "1번 사용, 오늘 09:05",
  ],
  [
    "once yesterday",
    { used: 1, last: at(12, 28, 23, 59) },
    "Used once, yesterday",
    "1번 사용, 어제",
  ],
  [
    "several times, last today",
    { used: 12, last: at(12, 29, 14, 2) },
    "Used 12 times, last today 14:02",
    "12번 사용, 마지막 오늘 14:02",
  ],
  [
    "several times, last yesterday",
    { used: 2, last: at(12, 28) },
    "Used 2 times, last yesterday",
    "2번 사용, 마지막 어제",
  ],
  [
    "several times, last on an earlier day",
    { used: 3, last: at(12, 27, 23, 59) },
    "Used 3 times, last on Dec 27",
    "3번 사용, 마지막 12월 27일",
  ],
  [
    "once in another year",
    { used: 1, last: at(3, 4, 8, 0, 2025) },
    "Used once, on Mar 4, 2025",
    "1번 사용, 2025년 3월 4일",
  ],
  ["several times, and nobody knows when", { used: 3, last: null }, "Used 3 times", "3번 사용"],
  ["once, and nobody knows when", { used: 1 }, "Used once", "1번 사용"],
];

describe("how often a rule was used", () => {
  for (const [name, rule, en, ko] of CASES)
    it(`is said in both languages: ${name}`, () => {
      expect(usedOf(rule, NOW)).toBe(en);
      setLanguage("ko");
      expect(usedOf(rule, NOW)).toBe(ko);
    });

  it("is not said where the host does not tell it", () => {
    expect(usedOf({}, NOW)).toBeNull();
    expect(usedOf({ last: NOW }, NOW)).toBeNull();
  });

  it("changes with the day and not with the hours", () => {
    const rule = { used: 1, last: at(12, 29, 23, 58) };
    expect(usedOf(rule, at(12, 29, 23, 59))).toBe("Used once, today 23:58");
    expect(usedOf(rule, at(12, 30, 0, 1))).toBe("Used once, yesterday");
    expect(usedOf(rule, at(12, 31, 0, 1))).toBe("Used once, on Dec 29");
    // The page keeps the beginning of the day, and all of its moments say the same.
    expect(usedOf(rule, dayOf(at(12, 30, 18, 0)))).toBe("Used once, yesterday");
  });

  it("counts days by the calendar, also over the first of a month and of a year", () => {
    expect(dayOf(at(1, 1, 5, 0, 2027), 1)).toBe(at(12, 31));
    // A day in which the clock is changed is as long as it is.
    for (const [month, day] of [
      [3, 29],
      [10, 25],
      [11, 1],
    ] as const)
      expect(new Date(dayOf(at(month, day + 1, 12), 1)).getHours()).toBe(0);
  });
});
