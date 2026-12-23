// A tool that sends its events (docs/extension.md sections 3.1 and 21) is named by the label it
// gave itself (`budget-bot`), wherever the extension names who wrote something.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { NOW, blameRange, decision, episode, session } from "../test/fixtures";
import { blocksOf, isEventRange, lensesFor, whyCard } from "./codelens";
import { actorLabel, ownLabel, writerName, type Localizer } from "./format";
import type { L10n } from "./l10n";
import type { SessionRow } from "./shared/messages";
import { type Language, translate, translateCoded } from "./shared/l10n";
import { decisionItem, sessionItem } from "./tree";

const bundle = (language: Language): Record<string, string> =>
  Object.assign(
    {},
    ...["common", "editor", "views", "window", "changes"].map((area) =>
      JSON.parse(
        readFileSync(
          join(process.cwd(), "extension", "l10n", "src", `${area}.${language}.json`),
          "utf8",
        ),
      ),
    ),
  ) as Record<string, string>;
const localizer = (language: Language): Localizer => ({
  t: (key, args) => translate(bundle(language), bundle("en"), key, args, language),
  coded: (coded) => translateCoded(bundle(language), coded, language),
});

const BOT = { actor: "other", tool: "budget-bot" } as const;

describe.each(["en", "ko"] as const)("an external tool by its own label (%s)", (language) => {
  const l = localizer(language);
  const nobody = l.t("editor.actor.other");

  it("in every sentence that names a writer", () => {
    expect(actorLabel(l, "other", "budget-bot")).toBe("budget-bot");
    expect(writerName(l, BOT)).toBe("budget-bot");
    // Only an external tool has a label: an agent keeps its name whatever its session says.
    expect(actorLabel(l, "codex", "budget-bot")).toBe("Codex");
    for (const tool of ["mcp", "other", "", undefined]) {
      expect(actorLabel(l, "other", tool)).toBe(nobody);
      expect(writerName(l, { actor: "other", ...(tool === undefined ? {} : { tool }) })).toBe(
        nobody,
      );
    }
  });

  it("in the sidebar's session row", () => {
    const row = (over: object): SessionRow =>
      ({
        host: "local",
        session: { ...session({ id: 7, title: "budget-bot nightly-1", state: "ended" }), ...over },
        pending: 0,
        group: "recent",
      }) as unknown as SessionRow;
    const tooltip = (over: object) => sessionItem(row(over), l as L10n, NOW).tooltip as string;
    expect(tooltip(BOT)).toContain("\nbudget-bot · ");
    expect(tooltip({ actor: "other", tool: "mcp" })).toContain(`\n${nobody} · `);
  });

  it("in the sidebar's decisions", () => {
    const noted = decision({ id: 3, actor: "other", status: "assumption" });
    expect(decisionItem(l, noted, NOW, undefined, undefined, "budget-bot").description).toBe(
      "budget-bot",
    );
    expect(decisionItem(l, noted, NOW).description).toBe(nobody);
  });

  it("above the lines it wrote and on their card", () => {
    const range = blameRange({ at: NOW, actor: "other" });
    if (!isEventRange(range)) throw new Error("not an event range");
    const shared = { workspace: "w1", now: NOW, l };
    const lens = lensesFor(blocksOf([range])[0]!, {
      ...shared,
      uri: vscode.Uri.file("/w/a.ts"),
      path: "a.ts",
      episode: undefined,
      lineCount: 40,
      tool: "budget-bot",
    })[0]!;
    expect(lens.command?.title).toMatch(/^● budget-bot · /);
    const card = (tool: string) =>
      whyCard({
        ...shared,
        range,
        start: range.start,
        end: range.end,
        uriPath: "a.ts",
        detail: undefined,
        episode: episode({ number: 42, actor: "other" }),
        session: session({ actor: "other", tool }),
        assumptions: [],
      }).value;
    expect(card("budget-bot").replace(/\\/g, "")).toContain(" · budget-bot · ");
    // A label is a tool's own text: it makes no link in the card.
    expect(card("[x](command:run)")).not.toContain("[x](command:run)");
  });
});

it("cuts a label that is longer than a line", () => {
  expect(ownLabel("other", `bot ${"x".repeat(200)}`)!.length).toBeLessThanOrEqual(60);
  expect(ownLabel("other", "two\nlines")).toBe("two lines");
  expect(ownLabel("claude-code", "budget-bot")).toBeNull();
});
