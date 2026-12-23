// Prices and cost estimates (docs/extension.md section 17.3): `media/prices.json`, overridden per
// model prefix by the setting `lemon.prices`. Pure functions with no VS Code import, so the usage
// component of the webview computes its estimates with the same code as the extension.
//
// Prices are USD per million tokens. An estimate never adds `reasoning` tokens: Claude's thinking
// tokens and Codex's reasoning tokens are already inside `output`.

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  /** A cache write kept for 5 minutes, and one the agent does not say of how long it is kept. */
  cacheWrite: number;
  /** A cache write kept for an hour; `cacheWrite` where the entry has no price of its own for it. */
  cacheWrite1h?: number;
}

export interface PriceTable {
  /** The day the prices were copied (`YYYY-MM-DD`). */
  date: string;
  /** The provider pages the prices were read from. */
  source: string;
  /** By model ID prefix. */
  models: Record<string, ModelPrice>;
}

/** The token counts of one model, as `Usage.models` holds them. */
export interface ModelTokens {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The parts of `cacheWrite` kept for 5 minutes and for an hour, where the agent said so. */
  cacheWrite5m?: number;
  cacheWrite1h?: number;
}

const FIELDS = ["input", "output", "cacheRead", "cacheWrite"] as const;

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPrice(value: unknown): value is ModelPrice {
  if (typeof value !== "object" || value === null) return false;
  const price = value as Record<string, unknown>;
  return FIELDS.every((k) => isAmount(price[k]));
}

/** The shipped table as read from `media/prices.json`; entries without all four prices are dropped. */
export function parsePrices(value: unknown): PriceTable {
  const table: PriceTable = { date: "", source: "", models: {} };
  if (typeof value !== "object" || value === null) return table;
  const raw = value as Record<string, unknown>;
  if (typeof raw.date === "string") table.date = raw.date;
  if (typeof raw.source === "string") table.source = raw.source;
  if (typeof raw.models === "object" && raw.models !== null) {
    for (const [prefix, price] of Object.entries(raw.models)) {
      if (prefix && isPrice(price)) {
        table.models[prefix] = {
          input: price.input,
          output: price.output,
          cacheRead: price.cacheRead,
          cacheWrite: price.cacheWrite,
          ...(isAmount(price.cacheWrite1h) ? { cacheWrite1h: price.cacheWrite1h } : {}),
        };
      }
    }
  }
  return table;
}

/**
 * The shipped table with the person's `lemon.prices` on top: an override entry replaces the shipped
 * entry of the same prefix, a new prefix is added. An override with a `date` names the date the person
 * copied their prices; one without keeps the shipped date. An entry that lacks one of the four prices
 * is ignored, so a typo cannot turn a price into zero.
 */
export function mergePrices(shipped: PriceTable, override: unknown): PriceTable {
  const extra = parsePrices(override);
  return {
    date: extra.date || shipped.date,
    source: extra.source || shipped.source,
    models: { ...shipped.models, ...extra.models },
  };
}

/** The price of a model, by the longest matching prefix; null when the table has none. */
export function priceOf(table: PriceTable, model: string): ModelPrice | null {
  const wanted = model.toLowerCase();
  let best: string | null = null;
  for (const prefix of Object.keys(table.models)) {
    if (wanted.startsWith(prefix.toLowerCase()) && (best === null || prefix.length > best.length)) {
      best = prefix;
    }
  }
  return best === null ? null : (table.models[best] ?? null);
}

/** The price of one model's tokens, USD. */
export function costOf(price: ModelPrice, tokens: Omit<ModelTokens, "model">): number {
  const hour = Math.min(tokens.cacheWrite1h ?? 0, tokens.cacheWrite);
  return (
    (tokens.input * price.input +
      tokens.output * price.output +
      tokens.cacheRead * price.cacheRead +
      (tokens.cacheWrite - hour) * price.cacheWrite +
      hour * (price.cacheWrite1h ?? price.cacheWrite)) /
    1_000_000
  );
}

/** Whether the agent did not say of some cache writes how long it keeps them. */
export function keepsUnsaid(tokens: Omit<ModelTokens, "model">): boolean {
  return tokens.cacheWrite > (tokens.cacheWrite5m ?? 0) + (tokens.cacheWrite1h ?? 0);
}

/**
 * The estimate of a session's tokens at API prices, USD. Null (shown as `—`) when there are no
 * per-model counts or when any model has no price: a partial sum would be read as the whole.
 */
export function estimateUsd(table: PriceTable, models: readonly ModelTokens[]): number | null {
  if (models.length === 0) return null;
  let total = 0;
  for (const tokens of models) {
    const price = priceOf(table, tokens.model);
    if (price === null) return null;
    total += costOf(price, tokens);
  }
  return total;
}

/**
 * The table the extension shows: the shipped file's text and the value of `lemon.prices`. A shipped
 * file that cannot be read gives an empty table, so every estimate is `—` and nothing is invented.
 */
export function loadPrices(shippedText: string | null, override: unknown): PriceTable {
  let shipped: PriceTable = { date: "", source: "", models: {} };
  if (shippedText !== null) {
    try {
      shipped = parsePrices(JSON.parse(shippedText));
    } catch {
      // An unreadable file is the empty table.
    }
  }
  return mergePrices(shipped, override);
}
