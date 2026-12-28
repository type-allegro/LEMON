// What a request asks for, in the one line of a block (docs/desktop.md 11.2). It never names a file.
import type { AppRequest } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import { AGENTS } from "../base/product.ts";
import { t, type Key } from "../l10n/index.ts";

const TOOLS: Record<string, Key> = {
  command: "lite.asks.command",
  edit: "lite.asks.edit",
  network: "lite.asks.network",
};

/** What the host found that a command does. It says two things as one sentence of two. */
const found = (said: Coded | null): string[] =>
  said === null
    ? []
    : said.code === "ask.changes.both"
      ? Object.values(said.args).flatMap((one) => (typeof one === "object" ? found(one) : []))
      : [said.code];

/** `branch` is the one of the project's folder, where a result goes. */
export function asksFor(
  { kind, title, detail, where, agent }: AppRequest,
  branch: string | null,
): string {
  // Only the agent itself can take the answer: where to go says more than what it asks.
  if (where === "terminal") return t("lite.asks.there", { agent: AGENTS[agent].name });
  if (kind === "plan") return t("lite.asks.plan");
  if (kind === "apply")
    return branch === null ? t("lite.asks.apply") : t("lite.asks.applyTo", { branch });
  if (detail.kind === "question")
    return t("lite.asks.questions", { count: Math.max(1, detail.questions.length) });
  if (detail.kind !== "tool") return t("lite.asks.questions", { count: 1 });
  if (title.code.startsWith("ask.title.install")) return t("lite.asks.install");
  const does = found(detail.changes);
  if (does.includes("approval.does.delete.folder")) return t("lite.asks.deleteFolder");
  if (does.some((code) => code.startsWith("approval.does.delete"))) return t("lite.asks.delete");
  return t(TOOLS[detail.what] ?? "lite.asks.tool");
}
