// @vitest-environment jsdom
// Tokens and cost (docs/extension.md section 17.4, check U7): usage of each billing, with and
// without a reported cost, and Cursor without counts; English and Korean; keyboard operation.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PriceTable } from "../../src/prices";
import type { Usage } from "../../src/shared/session";
import { setCatalog } from "../l10n";
import enCatalog from "../l10n/usage.en.json";
import koCatalog from "../l10n/usage.ko.json";
import {
  billedCost,
  formatTokens,
  formatUsd,
  gridTokens,
  RunTokens,
  runTokenLine,
  UsagePanel,
} from "./UsagePanel";

const prices = JSON.parse(
  readFileSync(join(process.cwd(), "extension", "media/prices.json"), "utf8"),
) as PriceTable;

// A table with round numbers: 1M of input costs $3, 1M of output $15.
const table: PriceTable = {
  date: "2026-12-20",
  source: "test",
  models: {
    "claude-sonnet-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  },
};

function usage(extra: Partial<Usage> = {}): Usage {
  return {
    input: 1_000_000,
    output: 100_000,
    cacheRead: 2_000_000,
    cacheWrite: 0,
    reasoning: 0,
    total: 3_100_000,
    costUsd: null,
    billing: "subscription",
    reported: true,
    contextWindow: 200_000,
    contextUsed: 116_000,
    models: [
      {
        model: "claude-sonnet-5-6",
        input: 1_000_000,
        output: 100_000,
        cacheRead: 2_000_000,
        cacheWrite: 0,
        reasoning: 0,
        costUsd: null,
      },
    ],
    ...extra,
  };
}

beforeEach(() => setCatalog("en", enCatalog));
afterEach(cleanup);

describe("formatting", () => {
  it("writes tokens as 31.2k, 6.1k, 200k and 1M", () => {
    expect(formatTokens(31_200)).toBe("31.2k");
    expect(formatTokens(6_100)).toBe("6.1k");
    expect(formatTokens(200_000)).toBe("200k");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(0)).toBe("0");
  });

  it("writes the grid's counts as 48.2k, 9.6k, 61.0k and 1.21M", () => {
    expect(gridTokens(48_200)).toBe("48.2k");
    expect(gridTokens(9_600)).toBe("9.6k");
    expect(gridTokens(61_000)).toBe("61.0k");
    expect(gridTokens(1_210_000)).toBe("1.21M");
    expect(gridTokens(999_960)).toBe("1.00M");
    expect(gridTokens(950)).toBe("950");
  });

  it("writes dollars, and — for no cost", () => {
    expect(formatUsd(3.84)).toBe("$3.84");
    expect(formatUsd(0.004)).toBe("<$0.01");
    expect(formatUsd(null)).toBe("—");
    expect(formatUsd(0)).toBe("$0.00");
  });
});

describe("TOKENS AND COST", () => {
  it("shows a subscription session with its tokens, context fill and the estimate at API prices", () => {
    render(<UsagePanel usage={usage()} prices={table} tool="claude-code" />);
    expect(screen.getByRole("heading", { name: "TOKENS AND COST · this session" })).toBeTruthy();
    const shown: [string, string][] = [
      ["Input", "1.00M"],
      ["Output", "100.0k"],
      ["Cache read", "2.00M"],
      ["Cache write", "0"],
    ];
    for (const [label, value] of shown) {
      expect(screen.getByText(label).nextElementSibling?.textContent, label).toBe(value);
    }
    expect(screen.getByText("Context 58% of 200k")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("58");
    expect(screen.getByText("Subscription")).toBeTruthy();
    // 1M x $3 + 100k x $15 + 2M x $0.30 = 3 + 1.5 + 0.6
    expect(screen.getByText("No per-token charge. At API prices: $5.10")).toBeTruthy();
    expect(screen.queryByText("API key")).toBeNull();
  });

  it("shows — for a model without a price", () => {
    const unpriced = usage({
      models: [
        {
          model: "mystery-model",
          input: 1_000_000,
          output: 100_000,
          cacheRead: 2_000_000,
          cacheWrite: 0,
          reasoning: 0,
          costUsd: null,
        },
      ],
    });
    render(<UsagePanel usage={unpriced} prices={table} />);
    // No model of the session has a price: no `At API prices: —` (N-P2-11).
    expect(screen.getByText("No per-token charge.")).toBeTruthy();
    expect(screen.queryByText(/At API prices/)).toBeNull();
  });

  it("shows an API session with the reported cost and today's total", () => {
    render(
      <UsagePanel
        usage={usage({ billing: "api", costUsd: 1.37 })}
        prices={table}
        today={{ host: "desktop", costUsd: 2.05 }}
      />,
    );
    expect(screen.getByText("API key")).toBeTruthy();
    expect(screen.getByText("Billed so far: $1.37")).toBeTruthy();
    expect(screen.getByText("today on desktop: $2.05")).toBeTruthy();
    // The agent reported the cost: it is not marked as an estimate.
    expect(screen.queryByText("estimate")).toBeNull();
  });

  it("shows a subscription session with today's total at API prices", () => {
    const { container, rerender } = render(
      <UsagePanel usage={usage()} prices={table} today={{ host: "desktop", costUsd: 12.05 }} />,
    );
    const line = () => container.querySelector(".lm-usage-billing > span:last-child")?.textContent;
    expect(line()).toBe("No per-token charge. At API prices: $5.10 · today on desktop: $12.05");
    expect(screen.queryByText("partial")).toBeNull();
    // A session whose model has no price: the day's total says itself what it counts, and that it
    // leaves this session out.
    const models = [{ ...usage().models[0]!, model: "grok-4.7-medium" }];
    rerender(
      <UsagePanel
        usage={usage({ models })}
        prices={table}
        today={{ host: "desktop", costUsd: 12.05, unpriced: 1 }}
      />,
    );
    expect(line()).toBe("No per-token charge. Today on desktop, at API prices: $12.05partial");
    const left = "Today's total leaves out 1 session whose model has no price.";
    expect(screen.getByText("partial").title).toBe(left);
    fireEvent.click(screen.getByRole("button", { name: "Show how the cost is worked out" }));
    expect(screen.getByText(left)).toBeTruthy();
  });

  it("estimates an API session whose agent reported no cost, and says so", () => {
    render(<UsagePanel usage={usage({ billing: "api", costUsd: null })} prices={table} />);
    expect(screen.getByText("Billed so far: $5.10")).toBeTruthy();
    expect(screen.getByText("estimate").getAttribute("title")).toBe(
      "Estimated from the price table; the agent reported no cost.",
    );
  });

  it("shows Codex with Cached and Reasoning", () => {
    render(
      <UsagePanel
        usage={usage({ reasoning: 5_000, cacheRead: 22_026, input: 9_850 })}
        prices={table}
        tool="codex"
      />,
    );
    expect(screen.getByText("Cached").nextElementSibling?.textContent).toBe("22.0k");
    expect(screen.getByText("Reasoning").nextElementSibling?.textContent).toBe("5.0k");
    expect(screen.queryByText("Cache write")).toBeNull();
  });

  it("says Cursor does not report tokens, and draws no counts", () => {
    render(
      <UsagePanel
        usage={usage({ reported: false, input: 0, output: 0, cacheRead: 0, total: 0, models: [] })}
        prices={table}
        tool="cursor"
      />,
    );
    expect(screen.getByText("Cursor does not report tokens for this session.")).toBeTruthy();
    expect(screen.queryByText("Input")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows tokens of a Cursor session whose stream was read", () => {
    render(<UsagePanel usage={usage()} prices={table} tool="cursor" />);
    expect(screen.getByText("Input")).toBeTruthy();
    expect(screen.queryByText("Cursor does not report tokens for this session.")).toBeNull();
  });

  it("says so before any usage arrives", () => {
    render(<UsagePanel usage={null} prices={table} scope="episode" />);
    expect(screen.getByRole("heading", { name: "TOKENS AND COST · this episode" })).toBeTruthy();
    expect(screen.getByText("No tokens reported yet.")).toBeTruthy();
  });

  it("puts the price table's date in the tooltip and in the details, which the keyboard opens", () => {
    const onOpenSettings = vi.fn();
    const { container } = render(
      <UsagePanel usage={usage()} prices={table} onOpenSettings={onOpenSettings} />,
    );
    const text = "API prices of 2026-12-20; change them in Settings";
    expect(container.querySelector(`[title="${text}"]`)).not.toBeNull();
    const toggle = screen.getByRole("button", { name: "Show how the cost is worked out" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(text)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change prices" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("says in the details what an estimate leaves out, only where it is so (S12)", () => {
    const writes = {
      en: "Estimates count cache writes of unknown duration at the 5-minute rate.",
      ko: "추정 비용은 보관 시간을 알 수 없는 캐시 쓰기를 5분 캐시 요금으로 계산합니다.",
    };
    const haiku = {
      en: "Estimates count Claude Haiku 5.5 at its rate for prompts up to 100,000 tokens.",
      ko: "추정 비용은 Claude Haiku 5.5를 100,000토큰 이하 프롬프트의 요금으로 계산합니다.",
    };
    // 900 tokens of cache writes, of which the agent said it of `said`.
    const wrote = (said: number, ...models: string[]): Partial<Usage> => ({
      models: models.map((model) => ({
        ...usage().models[0]!,
        model,
        cacheWrite: 900,
        cacheWrite5m: said / 3,
        cacheWrite1h: (said * 2) / 3,
      })),
    });
    const of = (...models: string[]) => wrote(600, ...models);
    for (const [language, catalog, open] of [
      ["en", enCatalog, "Show how the cost is worked out"],
      ["ko", koCatalog, koCatalog["usage.details"]],
    ] as const) {
      setCatalog(language, catalog);
      const details = (over: Partial<Usage>) => {
        cleanup();
        const { container } = render(<UsagePanel usage={usage(over)} prices={prices} />);
        expect(container.textContent).not.toContain(writes[language]);
        fireEvent.click(screen.getByRole("button", { name: open }));
        return [...container.querySelectorAll(".lm-usage-details p")].map((p) => p.textContent);
      };
      expect(details(of("claude-sonnet-5-6")).slice(1)).toEqual([writes[language]]);
      expect(details(of("claude-opus-5-6", "claude-haiku-5-5-20261001")).slice(1)).toEqual([
        writes[language],
        haiku[language],
      ]);
      expect(details({ ...of("claude-haiku-5-5"), billing: "api" }).slice(1)).toEqual([
        writes[language],
        haiku[language],
      ]);
      // The agent said it of all of them, or there are none.
      expect(details(wrote(900, "claude-sonnet-5-6"))).toHaveLength(1);
      expect(details(wrote(900, "claude-haiku-5-5")).slice(1)).toEqual([haiku[language]]);
      expect(details({})).toHaveLength(1);
      // A host of an older version does not know the two parts.
      expect(details({ models: [{ ...usage().models[0]!, cacheWrite: 900 }] }).slice(1)).toEqual([
        writes[language],
      ]);
      // No estimate on screen, or none that these are about: nothing to explain.
      expect(details({ ...of("claude-haiku-5-5"), billing: "api", costUsd: 1.2 })).toHaveLength(1);
      expect(details(of("no-such-model"))).toHaveLength(1);
      expect(details(of("gpt-6.3-astra"))).toHaveLength(1);
    }
    // What the shipped table says of itself.
    expect(prices.source).toContain("5-minute and 1-hour cache writes");
    expect(prices.source).toContain("prompts up to 100,000 tokens");
  });

  it("uses only buttons for actions and no color literal", () => {
    for (const name of ["usage.css", "UsagePanel.css"]) {
      const css = readFileSync(join(process.cwd(), "extension", "webview/usage", name), "utf8");
      expect(css, name).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
      expect(css, name).toMatch(/--vscode-|var\(--lm-usage-/);
    }
  });

  it("is Korean when the person chose Korean", () => {
    setCatalog("ko", koCatalog);
    render(<UsagePanel usage={usage({ billing: "api", costUsd: 1.37 })} prices={table} />);
    expect(screen.getByRole("heading", { name: "토큰 및 비용 · 이 세션" })).toBeTruthy();
    expect(screen.getByText("지금까지 청구: $1.37")).toBeTruthy();
    expect(screen.getByText("API 키")).toBeTruthy();
    expect(screen.getByText("컨텍스트 200k 중 58%")).toBeTruthy();
  });
});

describe("the token line of a Run card", () => {
  it("reads `Tokens 31.2k in, 6.1k out · API key: $0.42` for API billing", () => {
    const u = usage({
      input: 10_000,
      cacheRead: 21_200,
      cacheWrite: 0,
      output: 6_100,
      billing: "api",
      costUsd: 0.42,
    });
    expect(runTokenLine(u, table)).toBe("Tokens 31.2k in, 6.1k out · API key: $0.42");
    const { container } = render(<RunTokens usage={u} prices={table} />);
    expect(container.textContent).toBe("Tokens 31.2k in, 6.1k out · API key: $0.42");
  });

  it("ends with subscription for a subscription, and draws nothing without reported tokens", () => {
    expect(runTokenLine(usage({ billing: "subscription" }), table)).toMatch(/ · subscription$/);
    expect(runTokenLine(usage({ reported: false }), table)).toBeNull();
    expect(runTokenLine(null, table)).toBeNull();
    const { container } = render(<RunTokens usage={null} prices={table} />);
    expect(container.innerHTML).toBe("");
  });

  it("is Korean in Korean", () => {
    setCatalog("ko", koCatalog);
    const line = runTokenLine(usage({ billing: "subscription" }), table);
    expect(line).toMatch(/^토큰 입력 .*, 출력 .* · 구독$/);
  });
});

describe("the cost shown as billed", () => {
  it("is the agent's figure, else the estimate from the shipped table", () => {
    expect(billedCost(usage({ costUsd: 0.5 }), table)).toEqual({ usd: 0.5, estimate: false });
    const estimated = billedCost(usage({ costUsd: null }), prices);
    expect(estimated.estimate).toBe(true);
    expect(estimated.usd).not.toBeNull();
  });
});
