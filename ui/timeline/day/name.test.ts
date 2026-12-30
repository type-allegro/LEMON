import { expect, it } from "vitest";
import { nameOf } from "./name.ts";

/** Each letter is 10 px wide. */
const widthOf = (text: string) => text.length * 10;
const form = (name: string, width: number, isTall = true) => {
  const shown = nameOf(name, width, isTall, widthOf);
  return shown && `${shown.mark ? "@ " : ""}${shown.lines.join("/")}${shown.isCut ? "…" : ""}`;
};

it("takes the first form of a name that has room", () => {
  expect(form("Read dates", 131)).toBe("@ Read dates");
  expect(form("Read dates", 130)).toBe("Read dates");
  expect(form("Read dates", 112)).toBe("Read dates");
  expect(form("Read dates", 111)).toBe("@ Read/dates");
  expect(form("Read dates", 81)).toBe("@ Read/dates");
  expect(form("Read dates", 80)).toBe("Read/dates");
  expect(form("Read dates", 62)).toBe("Read/dates");
  expect(form("Read dates", 61)).toBe("Read dates…");
  expect(form("Read dates", 57)).toBe(null);
});

it("cuts a name that is not tall enough for two lines, or has one word", () => {
  expect(form("Read dates", 111, false)).toBe("Read dates…");
  expect(form("Dependencies", 100)).toBe("Dependencies…");
});

it("breaks a name where its wider half is the narrowest", () => {
  expect(form("aa bb cccccc", 73)).toBe("aa bb/cccccc");
  expect(form("aaaaaa bb cc", 73)).toBe("aaaaaa/bb cc");
});
