// `TOKENS AND COST` of the context rail and the token line of Run cards (docs/extension.md section
// 17.3). The session window mounts `UsagePanel` in its context rail and `RunTokens` on the agent
// cards of a Run; both take plain props, so they are tested without the window around them.
//
// Every string comes from t() (area `usage`); colors come only from `--vscode-*` variables
// (usage.css); the billing details open from a button, so the price table's date is reachable from
// the keyboard as well as from the tooltip.
import { useId, useState } from "react";
import { estimateUsd, keepsUnsaid, type PriceTable } from "../../src/prices";
import type { Tool } from "../../src/shared/journal";
import type { Usage } from "../../src/shared/session";
import { formatNumber, t } from "../l10n";
import "./usage.css";
import "./UsagePanel.css";

/** What `TOKENS AND COST` is about: the heading says `this session`, `this episode` or `this workspace`. */
export type UsageScope = "session" | "episode" | "workspace";

export interface UsagePanelProps {
  /** The usage record of the session (or episode, or workspace); null before the first report. */
  usage: Usage | null;
  /** The price table with the person's `lemon.prices` merged in (`mergePrices`, src/prices.ts). */
  prices: PriceTable;
  /** The session's tool: Codex shows `Cached` and `Reasoning`, Cursor may report no tokens. */
  tool?: Tool;
  /** Default `session`. */
  scope?: UsageScope;
  /**
   * What the workspace used today on one host with this billing (`today on desktop: $2.05`), without
   * the `unpriced` sessions, whose model has no price.
   */
  today?: { host: string; costUsd: number; unpriced?: number } | null;
  /** Opens `lemon.prices` in the settings editor; the button is absent without it. */
  onOpenSettings?: () => void;
}

/** `31.2k`, `6.1k`, `200k`, `1M`: tokens as the context rail shows them. */
export function formatTokens(count: number): string {
  const abs = Math.abs(count);
  if (abs < 1000) return formatNumber(Math.round(count));
  if (abs < 1_000_000) {
    return `${formatNumber(Math.round(count / 100) / 10, { maximumFractionDigits: 1 })}k`;
  }
  return `${formatNumber(Math.round(count / 100_000) / 10, { maximumFractionDigits: 1 })}M`;
}

/** `$3.84`; `<$0.01` for a cost that rounds to zero; `—` when there is none. */
export function formatUsd(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount)) return "—";
  if (amount > 0 && amount < 0.01) return "<$0.01";
  return `$${formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The cost a session shows as billed: the agent's own figure, else the estimate (which says so). */
export function billedCost(
  usage: Usage,
  prices: PriceTable,
): { usd: number | null; estimate: boolean } {
  if (usage.costUsd !== null) return { usd: usage.costUsd, estimate: false };
  return { usd: estimateUsd(prices, usage.models), estimate: true };
}

/**
 * `48.2k`, `9.6k`, `61.0k`, `1.21M`: the counts of the grid, one decimal for thousands and two
 * for millions, so that the four columns read alike (`session-live-*.png`).
 */
export function gridTokens(count: number): string {
  const abs = Math.abs(count);
  if (abs < 1000) return formatNumber(Math.round(count));
  const fixed = (value: number, digits: number) =>
    formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (abs < 999_950) return `${fixed(count / 1000, 1)}k`;
  return `${fixed(count / 1_000_000, 2)}M`;
}

/** A usage whose every count is zero: the agent has reported nothing yet. */
function noTokens(usage: Usage): boolean {
  return (
    usage.input + usage.output + usage.cacheRead + usage.cacheWrite + usage.reasoning === 0 &&
    (usage.costUsd ?? 0) === 0
  );
}

/** One column of the grid: the label over the count. */
function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="lm-usage-cell">
      <dt>{label}</dt>
      <dd>{gridTokens(value)}</dd>
    </div>
  );
}

function ContextFill({ used, window: size }: { used: number; window: number }) {
  const percent = Math.max(0, Math.min(100, Math.round((used / size) * 100)));
  const label = t("usage.context", { percent, window: formatTokens(size) });
  return (
    <div className="lm-usage-context">
      <span className="lm-usage-context-text">{label}</span>
      <div
        className="lm-usage-bar"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="lm-usage-fill" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** The day's total, marked where it leaves out sessions. */
function Today({ today, text }: { today: NonNullable<UsagePanelProps["today"]>; text: string }) {
  const { unpriced = 0 } = today;
  return (
    <span className="lm-usage-today">
      {t(text, { host: today.host, cost: formatUsd(today.costUsd) })}
      {unpriced > 0 && (
        <span className="lm-usage-estimate" title={t("usage.today.unpriced", { count: unpriced })}>
          {t("usage.today.part")}
        </span>
      )}
    </span>
  );
}

function Billing({
  usage,
  prices,
  today,
}: {
  usage: Usage;
  prices: PriceTable;
  today: UsagePanelProps["today"];
}) {
  const atApi = estimateUsd(prices, usage.models);
  if (usage.billing === "api") {
    const { usd, estimate } = billedCost(usage, prices);
    // One line, as the subscription's (N4-P2-8): `API key · Billed so far: $3.84 · today on this
    // computer: $2.05`, the day's total a part of the line, not a third line of its own.
    return (
      <div className="lm-usage-billing" data-billing="api">
        <span className="lm-usage-kind">{t("usage.billing.api")}</span>
        <span>
          <span className="lm-usage-billed">
            {t("usage.billed", { cost: formatUsd(usd) })}
            {estimate && usd !== null && (
              <span className="lm-usage-estimate" title={t("usage.estimate.tooltip")}>
                {t("usage.estimate")}
              </span>
            )}
          </span>
          {today && (
            <>
              {" · "}
              <Today today={today} text="usage.today" />
            </>
          )}
        </span>
      </div>
    );
  }
  return (
    <div className="lm-usage-billing" data-billing={usage.billing}>
      <span className="lm-usage-kind">
        {usage.billing === "subscription"
          ? t("usage.billing.subscription")
          : t("usage.billing.unknown")}
      </span>
      {/* Without a price there is no figure to show: no `At API prices: —` (N-P2-11), for a
          subscription either, which then only says it is not charged per token. */}
      {usage.billing === "subscription" ? (
        <span>
          {atApi === null
            ? t("usage.subscription.noPrice")
            : t("usage.subscription.note", { cost: formatUsd(atApi) })}
          {today && (
            <>
              {atApi === null ? " " : " · "}
              <Today today={today} text={atApi === null ? "usage.today.atApi" : "usage.today"} />
            </>
          )}
        </span>
      ) : atApi === null ? null : (
        <span>{t("usage.atApi", { cost: formatUsd(atApi) })}</span>
      )}
    </div>
  );
}

export function UsagePanel({
  usage,
  prices,
  tool,
  scope = "session",
  today = null,
  onOpenSettings,
}: UsagePanelProps) {
  const heading = useId();
  const details = useId();
  const [open, setOpen] = useState(false);
  const pricesNote = t("usage.prices.tooltip", { date: prices.date || "—" });
  // What an estimate on screen takes for granted: how long the cache writes are kept of which the
  // agent did not say it, and the price class of the prompts, which no report counts.
  const estimated =
    usage !== null &&
    !(usage.billing === "api" && usage.costUsd !== null) &&
    estimateUsd(prices, usage.models) !== null
      ? usage.models
      : [];
  const assumed = [
    ...(estimated.some((tokens) => tokens.model.startsWith("claude-") && keepsUnsaid(tokens))
      ? ["usage.prices.cacheWrites"]
      : []),
    ...(estimated.some(({ model }) => model.startsWith("claude-haiku-5-5"))
      ? ["usage.prices.haiku"]
      : []),
  ];
  return (
    <section className="lm-usage" aria-labelledby={heading}>
      {/* The details toggle sits at the end of the heading, not alone under the billing line. */}
      <div className="lm-usage-head">
        <h3 id={heading} className="lm-usage-heading">
          {t("usage.heading", { scope: "{scope}" })
            .split(/(\{scope\})/)
            .map((piece, index) =>
              piece === "{scope}" ? (
                <span key={index} className="lm-usage-scope">
                  {t(`usage.scope.${scope}`)}
                </span>
              ) : (
                piece
              ),
            )}
        </h3>
        {usage !== null && (
          <button
            type="button"
            className="lm-usage-toggle"
            aria-expanded={open}
            aria-controls={details}
            aria-label={t("usage.details")}
            title={t("usage.details")}
            onClick={() => setOpen(!open)}
          >
            <span
              className={`codicon ${open ? "codicon-chevron-up" : "codicon-info"}`}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
      {usage === null ? (
        <p className="lm-usage-note">{t("usage.none")}</p>
      ) : usage.reported && noTokens(usage) ? (
        // A report of zero tokens is no count yet: the sentence, not a grid of zeros (N-P2-11).
        <>
          <p className="lm-usage-note">{t("usage.none")}</p>
          {usage.billing !== "unknown" && <Billing usage={usage} prices={prices} today={today} />}
        </>
      ) : !usage.reported ? (
        <>
          <p className="lm-usage-note">
            {tool === "cursor" ? t("usage.cursor.unreported") : t("usage.unreported")}
          </p>
          {usage.billing !== "unknown" && <Billing usage={usage} prices={prices} today={today} />}
        </>
      ) : (
        <>
          <dl className="lm-usage-grid">
            <Row label={t("usage.input")} value={usage.input} />
            <Row label={t("usage.output")} value={usage.output} />
            {tool === "codex" ? (
              <>
                <Row label={t("usage.cached")} value={usage.cacheRead} />
                <Row label={t("usage.reasoning")} value={usage.reasoning} />
              </>
            ) : (
              <>
                <Row label={t("usage.cacheRead")} value={usage.cacheRead} />
                <Row label={t("usage.cacheWrite")} value={usage.cacheWrite} />
                {usage.reasoning > 0 && (
                  <Row label={t("usage.reasoning")} value={usage.reasoning} />
                )}
              </>
            )}
          </dl>
          {usage.contextWindow !== null &&
            usage.contextWindow > 0 &&
            usage.contextUsed !== null && (
              <ContextFill used={usage.contextUsed} window={usage.contextWindow} />
            )}
          <div title={pricesNote}>
            <Billing usage={usage} prices={prices} today={today} />
          </div>
        </>
      )}
      {usage !== null && open && (
        <div id={details} className="lm-usage-details">
          <p>{pricesNote}</p>
          {assumed.map((key) => (
            <p key={key}>{t(key)}</p>
          ))}
          {today?.unpriced ? <p>{t("usage.today.unpriced", { count: today.unpriced })}</p> : null}
          {onOpenSettings && (
            <button type="button" className="lm-usage-link" onClick={onOpenSettings}>
              <span className="codicon codicon-settings-gear" aria-hidden="true" />
              {t("usage.openSettings")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** The token line of a Run card text: `Tokens 31.2k in, 6.1k out · API key: $0.42` or `· subscription`. */
export function runTokenLine(usage: Usage | null, prices: PriceTable): string | null {
  if (usage === null || !usage.reported) return null;
  let billing: string;
  if (usage.billing === "api") {
    billing = t("usage.run.api", { cost: formatUsd(billedCost(usage, prices).usd) });
  } else if (usage.billing === "subscription") {
    billing = t("usage.run.subscription");
  } else {
    billing = t("usage.run.unknown");
  }
  return t("usage.run.line", {
    input: formatTokens(usage.input + usage.cacheRead + usage.cacheWrite),
    output: formatTokens(usage.output),
    billing,
  });
}

export interface RunTokensProps {
  usage: Usage | null;
  prices: PriceTable;
}

/** The token line on the agent card of a Run; nothing before the agent reported tokens. */
export function RunTokens({ usage, prices }: RunTokensProps) {
  const line = runTokenLine(usage, prices);
  if (line === null) return null;
  return (
    <span className="lm-usage-run" title={t("usage.prices.tooltip", { date: prices.date || "—" })}>
      {line}
    </span>
  );
}
