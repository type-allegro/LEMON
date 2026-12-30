import { describe, expect, it } from "vitest";
import { linesIn } from "./wrap.ts";

/** Each letter is 10 px wide, and a space too. */
const measure = (text: string) => [...text].length * 10;
const lines = (name: string, letters: number, high: number) =>
  linesIn(name, letters * 10 + 10, high * 16 + 6, measure);

describe("the name of a piece", () => {
  it("goes on in the next line word by word", () => {
    expect(lines("read the dates", 8, 5)).toEqual(["read the", "dates"]);
    expect(lines("read the dates", 20, 5)).toEqual(["read the dates"]);
    expect(lines("한도를 넘으면 알림", 4, 5)).toEqual(["한도를", "넘으면", "알림"]);
  });

  it("is cut to the lines that fit", () => {
    expect(lines("read the old dates", 8, 1)).toEqual(["read th…"]);
    expect(lines("read the old dates", 8, 2)).toEqual(["read the", "old…"]);
    expect(lines("read the dates", 8, 0)).toEqual([]);
    expect(linesIn("read", 90, 3, measure)).toEqual([]);
  });

  it("ends in a word that has no room, when enough of it can be read", () => {
    expect(lines("show remaining money", 6, 5)).toEqual(["show", "remai…"]);
    expect(lines("show remaining", 3, 5)).toEqual([]);
    expect(lines("so remaining money", 3, 5)).toEqual(["so…"]);
  });

  it("breaks a word where its language allows it", () => {
    expect(lines("날짜순서 읽기", 2, 5)).toEqual(["날짜", "순서", "읽기"]);
    expect(lines("날짜 순서", 1, 3)).toEqual(["날", "짜"]);
  });

  it("has no lines without words", () => expect(lines("", 8, 5)).toEqual([]));
});
