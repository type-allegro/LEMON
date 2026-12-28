// Both languages of the app's texts and of the host's sentences.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  currentLanguage,
  formatDate,
  formatNumber,
  onLanguage,
  setLanguage,
  t,
  tc,
} from "./index.ts";

afterEach(() => setLanguage("en"));

describe("a text", () => {
  it("is the one of the chosen language", () => {
    expect(t("app.window.close")).toBe("Close");
    setLanguage("ko");
    expect(currentLanguage()).toBe("ko");
    expect(t("app.window.close")).toBe("닫기");
  });

  it("has its arguments filled", () => {
    expect(t("app.folder.failed", { folder: "/data" })).toBe(
      "LEMON cannot create or write its data folder: /data",
    );
  });
});

describe("a sentence of the host", () => {
  const coded = (path: string, count: number) => ({
    code: "approval.does.change.more",
    args: { path, count },
    text: `Changes ${path} and ${count} more`,
  });

  it("is written in the chosen language from its code", () => {
    expect(tc(coded("a.ts", 2))).toBe("Changes a.ts and 2 more");
    setLanguage("ko");
    expect(tc(coded("a.ts", 2))).toBe("a.ts 외 2개 변경");
  });

  it("stays the host's own when its code is not known here", () => {
    setLanguage("ko");
    expect(tc({ code: "a.newer.host", args: {}, text: "Something new." })).toBe("Something new.");
  });

  it("does not take an argument for a code", () => {
    setLanguage("ko");
    expect(tc(coded("$&{count}", 1))).toBe("$&{count} 외 1개 변경");
  });
});

describe("a change of the language", () => {
  it("is told once, and to nobody who stopped listening", () => {
    const heard = vi.fn();
    const stop = onLanguage(heard);
    setLanguage("ko");
    setLanguage("ko");
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    setLanguage("en");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("changes numbers and dates too", () => {
    const at = Date.UTC(2026, 11, 25, 12);
    const day = { month: "long", day: "numeric", timeZone: "UTC" } as const;
    expect(formatNumber(12345.5)).toBe("12,345.5");
    expect(formatDate(at, day)).toBe("December 25");
    setLanguage("ko");
    expect(formatDate(at, day)).toBe("12월 25일");
  });
});
