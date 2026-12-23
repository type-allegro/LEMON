// Prices and cost estimates (docs/extension.md section 17.3, check U4).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  costOf,
  estimateUsd,
  keepsUnsaid,
  loadPrices,
  mergePrices,
  parsePrices,
  priceOf,
  type PriceTable,
} from "./prices";

const text = readFileSync(join(process.cwd(), "extension", "media/prices.json"), "utf8");
const shipped = JSON.parse(text) as PriceTable;

const sonnet = {
  model: "claude-sonnet-5-6",
  input: 1_000_000,
  output: 100_000,
  cacheRead: 2_000_000,
  cacheWrite: 0,
};

describe("the shipped table", () => {
  it("has a date, a source and the four prices of every entry", () => {
    expect(Object.keys(shipped).sort()).toEqual(["date", "models", "source"]);
    expect(shipped.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(shipped.source.length).toBeGreaterThan(10);
    const entries = Object.entries(shipped.models);
    expect(entries.length).toBeGreaterThan(0);
    for (const [prefix, price] of entries) {
      // A Claude model has a price of its own for a cache write kept for an hour.
      const claude = prefix.startsWith("claude-");
      expect(Object.keys(price).sort(), prefix).toEqual([
        "cacheRead",
        "cacheWrite",
        ...(claude ? ["cacheWrite1h"] : []),
        "input",
        "output",
      ]);
      if (claude) expect(price.cacheWrite1h, prefix).toBe(price.input * 2);
      for (const value of Object.values(price)) {
        expect(typeof value, prefix).toBe("number");
        expect(value, prefix).toBeGreaterThanOrEqual(0);
      }
    }
    // Every entry survives parsing whole: none is dropped for a missing price.
    expect(parsePrices(shipped).models).toEqual(shipped.models);
  });

  it("covers the Claude and OpenAI models the agents use, each with its own entry", () => {
    // Its own entry: `claude-opus-5-6` must not take the price of the shorter `claude-opus-5`.
    for (const model of [
      "claude-fable-5-2",
      "claude-opus-5-6",
      "claude-opus-5-5",
      "claude-sonnet-5-6",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "gpt-6.2-sol",
    ])
      expect(priceOf(shipped, model), model).toEqual(shipped.models[model]);
    expect(priceOf(shipped, "gpt-5.3-codex")).not.toBeNull();
  });
});

describe("estimates", () => {
  it("use the table's price", () => {
    const price = priceOf(shipped, "claude-sonnet-5-6");
    expect(price).not.toBeNull();
    const expected =
      (1_000_000 * price!.input + 100_000 * price!.output + 2_000_000 * price!.cacheRead) /
      1_000_000;
    expect(costOf(price!, sonnet)).toBeCloseTo(expected, 10);
    expect(estimateUsd(shipped, [sonnet])).toBeCloseTo(expected, 10);
  });

  it("count a cache write by how long it is kept: the cost Claude Code itself told", () => {
    // Claude Code 2.1.355, 2026-12-22: a session that writes its cache for an hour, with a sub-agent
    // that writes its own for 5 minutes. `costUSD` of its cost-state line is 0.009537185.
    const recorded = {
      model: "claude-haiku-5-5",
      input: 1296,
      output: 1373,
      cacheRead: 121_791,
      cacheWrite: 44_414,
      cacheWrite5m: 18_395,
      cacheWrite1h: 26_019,
    };
    expect(estimateUsd(shipped, [recorded])).toBeCloseTo(0.009537185, 12);
    // Where nobody said how long, the 5-minute price holds.
    const { cacheWrite5m: _, cacheWrite1h: __, ...unsaid } = recorded;
    const price = priceOf(shipped, "claude-haiku-5-5")!;
    expect(costOf(price, unsaid)).toBeCloseTo(
      0.009537185 - (26_019 * (price.cacheWrite1h! - price.cacheWrite)) / 1_000_000,
      12,
    );
    expect(keepsUnsaid(unsaid)).toBe(true);
    expect(keepsUnsaid(recorded)).toBe(false);
    expect(keepsUnsaid({ ...unsaid, cacheWrite: 0 })).toBe(false);
  });

  it("take cacheWrite for an entry without a price of its own for an hour's cache write", () => {
    const hour = { ...sonnet, cacheWrite: 1_000_000, cacheWrite1h: 1_000_000 };
    const own = { input: 0, output: 0, cacheRead: 0, cacheWrite: 7 };
    const one = (price: unknown) =>
      estimateUsd(mergePrices(shipped, { models: { "claude-sonnet-5-6": price } }), [hour]);
    expect(one(own)).toBeCloseTo(7, 10);
    expect(one({ ...own, cacheWrite1h: 9 })).toBeCloseTo(9, 10);
    expect(one({ ...own, cacheWrite1h: "9" })).toBeCloseTo(7, 10);
  });

  it("use a lemon.prices override per prefix, and add prefixes", () => {
    const table = mergePrices(shipped, {
      models: {
        "claude-sonnet-5-6": { input: 10, output: 20, cacheRead: 1, cacheWrite: 2 },
        "my-model": { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      },
    });
    expect(priceOf(table, "claude-sonnet-5-6")).toEqual({
      input: 10,
      output: 20,
      cacheRead: 1,
      cacheWrite: 2,
    });
    expect(estimateUsd(table, [sonnet])).toBeCloseTo(10 + 2 + 2, 10);
    expect(priceOf(table, "my-model-large")).toEqual({
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
    });
    // The other shipped entries stay, and the date stays unless the override names one.
    expect(priceOf(table, "claude-opus-5-6")).toEqual(priceOf(shipped, "claude-opus-5-6"));
    expect(table.date).toBe(shipped.date);
    expect(mergePrices(shipped, { date: "2027-01-02" }).date).toBe("2027-01-02");
  });

  it("are — (null) for a model without a price, and for no models at all", () => {
    expect(estimateUsd(shipped, [{ ...sonnet, model: "unheard-of-model" }])).toBeNull();
    // A partial sum would be read as the whole.
    expect(estimateUsd(shipped, [sonnet, { ...sonnet, model: "unheard-of-model" }])).toBeNull();
    expect(estimateUsd(shipped, [])).toBeNull();
    expect(priceOf(shipped, "")).toBeNull();
  });

  it("take the longest matching prefix", () => {
    const table: PriceTable = {
      date: "2026-01-01",
      source: "test",
      models: {
        "gpt-5": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
        "gpt-5-mini": { input: 2, output: 2, cacheRead: 2, cacheWrite: 2 },
      },
    };
    expect(priceOf(table, "gpt-5-mini-2026")?.input).toBe(2);
    expect(priceOf(table, "gpt-5.2")?.input).toBe(1);
    expect(priceOf(table, "GPT-5-MINI")?.input).toBe(2);
  });

  it("ignore an override entry that lacks a price, and an unreadable shipped file", () => {
    const table = mergePrices(shipped, { models: { "claude-sonnet-5": { input: 0 }, bad: "x" } });
    expect(priceOf(table, "claude-sonnet-5-6")).toEqual(priceOf(shipped, "claude-sonnet-5-6"));
    expect(priceOf(table, "bad")).toBeNull();
    expect(loadPrices("{not json", null).models).toEqual({});
    expect(loadPrices(null, undefined).models).toEqual({});
    expect(loadPrices(text, {}).models).toEqual(shipped.models);
  });
});
