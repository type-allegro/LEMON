import { describe, expect, it } from "vitest";
import { FIRST_SETTINGS, isChange, savedWith, settingsFrom } from "./settings.ts";

describe("the settings of a file", () => {
  it("are those of the start without a file that can be read", () => {
    for (const saved of [null, undefined, "x", 3, [], {}])
      expect(settingsFrom(saved)).toEqual(FIRST_SETTINGS);
  });

  it("are checked value by value", () => {
    const saved = {
      setup: true,
      mode: "medium",
      language: "ko",
      brightness: 7,
      notify: { requests: false, finished: "no" },
      editor: "vim",
      panels: { files: 240, timeline: false, side: "wide", more: -4 },
      project: 12,
      zoom: 5,
    };
    expect(settingsFrom(saved)).toEqual({
      ...FIRST_SETTINGS,
      setup: true,
      language: "ko",
      notify: { requests: false, finished: true },
      panels: { files: 240, timeline: false },
    });
  });

  it("keep every value that fits", () => {
    const all = {
      setup: true,
      mode: "pro",
      screens: { lite: "canvas", pro: "timeline" },
      language: "en",
      brightness: "system",
      notify: { requests: false, finished: false },
      editor: "zed",
      panels: { files: 0 },
      project: "p-1",
      zoom: 2,
      keptClosed: 1_766_649_600_000,
      updates: false,
      reachable: true,
    };
    expect(settingsFrom(all)).toEqual(all);
    expect(settingsFrom({ zoom: 0.8 }).zoom).toBe(0.8);
    expect(settingsFrom({ zoom: Number.NaN }).zoom).toBe(1);
  });

  it("that say what one mode shows keep it, whatever stands for the other", () => {
    const { screens } = FIRST_SETTINGS;
    expect(settingsFrom({}).screens).toEqual(screens);
    expect(settingsFrom({ screens: { lite: "canvas" } }).screens).toEqual({
      ...screens,
      lite: "canvas",
    });
    expect(settingsFrom({ screens: { lite: "board", pro: "timeline" } }).screens).toEqual({
      ...screens,
      pro: "timeline",
    });
    expect(settingsFrom({ screens: "canvas" }).screens).toEqual(screens);
  });

  it("of an older version are read as they are, without the notices it could not close", () => {
    const { keptClosed: _, ...older } = { ...FIRST_SETTINGS, setup: true, mode: "pro", zoom: 1.5 };
    expect(settingsFrom(older)).toEqual({ ...older, keptClosed: 0 });
    for (const keptClosed of [-1, 1.5, "1766649600000", null])
      expect(settingsFrom({ keptClosed }).keptClosed, String(keptClosed)).toBe(0);
  });
});

describe("a change of the page", () => {
  it("has known members with values that fit", () => {
    expect(isChange({})).toBe(true);
    expect(isChange({ mode: "pro", zoom: 1.25, editor: null })).toBe(true);
    expect(isChange({ panels: { files: false } })).toBe(true);
    for (const change of [
      null,
      [],
      { mode: "medium" },
      { zoom: 3 },
      { zoom: "1" },
      { theme: "dark" },
      { constructor: 1 },
      { notify: { requests: true } },
      { panels: { files: "wide" } },
      { project: "" },
      { mode: "pro", zoom: 9 },
    ])
      expect(isChange(change), JSON.stringify(change)).toBe(false);
  });
});

describe("what is written", () => {
  it("keeps the members of another version", () => {
    const saved = { later: { a: 1 }, mode: "lite", notify: { requests: true, sound: "low" } };
    const written = savedWith(saved, { ...FIRST_SETTINGS, mode: "pro" });
    expect(written).toEqual({
      ...FIRST_SETTINGS,
      later: { a: 1 },
      mode: "pro",
      notify: { requests: true, finished: true, sound: "low" },
    });
  });
});
