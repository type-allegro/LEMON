// @vitest-environment jsdom
// A reverted file in the Changes tab (docs/extension.md sections 13.1 and 13.6, check RV25): its row
// says so, it is not checked, and no number is of it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeEdit, ChangeFile } from "../../src/shared/changes";
import type { ChangesState } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { setCatalog } from "../l10n";
import { ChangesPage } from "./ChangesPage";

afterEach(cleanup);

const catalog = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/changes.${language}.json`), "utf8"),
  ) as Record<string, string>;

const NOW = Date.UTC(2026, 11, 22, 14, 15, 0);
const coded = (code: string, args = {}) => ({ code, args, text: code });
const exact = {
  level: "exact" as const,
  percent: null,
  reason: coded("changes.confidence.exactCapture"),
};
const reverted = { event: 90, at: NOW - 5 * 60_000 };
const gone = coded("changes.revertable.reverted");

function edit(event: number, over: Partial<ChangeEdit> = {}): ChangeEdit {
  return {
    event,
    at: NOW - 60 * 60_000 + event * 60_000,
    actor: "claude-code",
    tool: "claude-code",
    session: 10,
    episode: 101,
    number: 1,
    step: null,
    instruction: "Write the orders report",
    via: null,
    confidence: exact,
    added: 2,
    removed: 1,
    version: event,
    revertable: true,
    diff: {
      hunks: [{ start: 1, end: 1, lines: [{ type: "add", line: 1, text: `line ${event}` }] }],
      more: 0,
    },
    ...over,
  };
}
const back = (event: number, over: Partial<ChangeEdit> = {}) =>
  edit(event, { reverted, revertable: gone, ...over });

function file(path: string, edits: ChangeEdit[], over: Partial<ChangeFile> = {}): ChangeFile {
  return {
    path,
    tree: "",
    status: "modified",
    added: 2,
    removed: 1,
    base: 1,
    head: 2,
    edits,
    verification: { then: "passed", now: "passed", text: coded("changes.check.passed") },
    confidence: exact,
    revertable: true,
    ...over,
  };
}
const wasReverted = (path: string, edits: ChangeEdit[]) =>
  file(path, edits, {
    added: 0,
    removed: 0,
    reverted,
    revertable: gone,
    verification: { then: "passed", now: "stale", text: coded("changes.check.reverted") },
  });

function show(files: ChangeFile[], over: Partial<ChangesState> = {}, language: "en" | "ko" = "en") {
  setCatalog(language, catalog(language));
  const count = files.filter((f) => !f.reverted).length;
  const state: ChangesState = {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    scope: { episode: 101 },
    scopes: [{ episode: 101 }],
    who: "everyone",
    checks: "any",
    summary: coded("changes.summary.scope", { count, added: 2, removed: 1, workspace: "shop" }),
    files,
    groups: [],
    selected: { ...files[0]!, baseText: "one\n", headText: "two\n" },
    checked: files.filter((f) => f.revertable === true).map((f) => f.path),
    run: null,
    ...over,
  };
  const api = {
    postMessage: () => undefined,
    getState: () => undefined,
    setState: () => undefined,
  };
  render(
    <ChangesPage language={language} state={state} api={api} subscribe={() => () => undefined} />,
  );
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".ch-row")];
const box = (row: HTMLElement) => row.querySelector<HTMLInputElement>("input")!;
const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const at = (language: "en" | "ko") => timeOfDay(reverted.at, language);

describe("a file a revert took all of the changes back in (RV25)", () => {
  const files = [wasReverted("README.md", [back(1)]), file("src/a.ts", [edit(2)])];

  it("says who reverted it and when, is not checked and has no lines", () => {
    show(files);
    const [first, second] = rows();
    expect(first!.textContent).toContain(`Reverted by you · ${at("en")}`);
    expect(first!.textContent).toContain("Not checked since revert");
    expect(first!.textContent).not.toContain("Passed");
    expect(first!.querySelector(".ch-pm")?.textContent).toBe("");
    expect([box(first!).checked, box(first!).disabled]).toEqual([false, true]);
    expect(second!.textContent).not.toContain("Reverted");
    expect([box(second!).checked, box(second!).disabled]).toEqual([true, false]);
  });

  it("counts in neither the head nor the footer, and the head says how many there are", () => {
    show(files);
    expect(text(".ch-summary")).toContain("1 file, +2 −1 in shop · 1 reverted");
    expect(text(".ch-footer-info")).toContain("1 of 1 file selected");
    expect(button("Revert 1 file…").disabled).toBe(false);
    expect(button("Revert whole episode…").disabled).toBe(false);
  });

  it("offers no revert of its edits, and says when each was reverted", () => {
    show(files);
    const block = document.querySelector(".ch-edit")!;
    expect(block.textContent).toContain(`Reverted by you at ${at("en")}`);
    expect(screen.queryByRole("button", { name: "Revert this edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Revert file…" })).toBeNull();
    expect(text(".ch-diff")).toContain("This was reverted already");
  });

  it("leaves nothing to revert when every file is one", () => {
    const all = [wasReverted("README.md", [back(1)]), wasReverted("src/a.ts", [back(2)])];
    show(all);
    expect(text(".ch-footer-info")).toContain("0 of 0 files selected");
    expect(button("Revert whole episode…").disabled).toBe(true);
    cleanup();
    show(all, { scope: { session: 10 } });
    expect(button("Revert session…").disabled).toBe(true);
    cleanup();
    // The filter can hide a file that something is left of.
    show(all, { checks: "notChecked" });
    expect(button("Revert whole episode…").disabled).toBe(false);
  });

  it("reads as Korean", () => {
    show(files, {}, "ko");
    expect(rows()[0]!.textContent).toContain(`직접 되돌림 · ${at("ko")}`);
    expect(rows()[0]!.textContent).toContain("되돌린 뒤 검사 안 함");
    expect(text(".ch-summary")).toContain("1개 되돌림");
    expect(text(".ch-edit")).toContain(`${at("ko")}에 직접 되돌림`);
    expect(document.body.textContent).not.toMatch(/사용자|undefined|\{/);
  });
});

describe("a file with some of its edits reverted (RV25)", () => {
  it("stays to revert, and says how many are reverted", () => {
    show([file("src/a.ts", [edit(1), back(2), edit(3)])]);
    expect(rows()[0]!.textContent).toContain("3 edits, 1 of them reverted");
    expect(rows()[0]!.textContent).not.toContain("Reverted by you");
    expect(box(rows()[0]!).checked).toBe(true);
    expect(text(".ch-footer-info")).toContain("1 of 1 file selected");
    expect(screen.getAllByRole("button", { name: "Revert this edit" })).toHaveLength(2);
  });

  it("is reverted under the heading of the episode nothing is left of, and not under the other", () => {
    const both = file("src/a.ts", [back(1), edit(2, { episode: 103, number: 3 })]);
    const heading = (number: number) => ({
      title: coded("changes.group.episode", { number, title: "Report" }),
      files: ["src/a.ts"],
    });
    show([both], { scope: { session: 10 }, groups: [heading(1), heading(3)] });
    const [first, second] = rows();
    expect(first!.textContent).toContain("Reverted by you");
    expect(first!.querySelector(".ch-pm")?.textContent).toBe("");
    expect([box(first!).checked, box(first!).disabled]).toEqual([false, true]);
    expect(second!.textContent).not.toContain("Reverted by you");
    expect(second!.querySelector(".ch-pm")?.textContent).toBe("+2 −1");
    expect(box(second!).checked).toBe(true);
  });
});
