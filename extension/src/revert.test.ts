// Revert (docs/extension.md section 13.5): manifest checks, target validation and idempotent apply.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRevertTarget, parseScope } from "./changes/validate";
import { REVERT_COMMANDS, revertedPaths, showsOtherText } from "./revert";
import { diffHunks } from "../webview/changes/diff";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

describe("revert", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of REVERT_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });

  it("binds ctrl+enter in the Revert tab only", () => {
    const apply = manifest.contributes.keybindings.find(
      (k: { command: string }) => k.command === "lemon.applyRevert",
    );
    expect(apply).toMatchObject({
      key: "ctrl+enter",
      when: "activeWebviewPanelId == 'lemon.revert' && !inQuickOpen",
    });
  });

  it("validates every RevertTarget and ChangeScope and refuses invalid or oversized ones", () => {
    expect(parseRevertTarget({ kind: "edit", event: 42 })).toEqual({ kind: "edit", event: 42 });
    expect(parseRevertTarget({ kind: "episode", episode: 14 })).toEqual({
      kind: "episode",
      episode: 14,
    });
    expect(parseRevertTarget({ kind: "session", session: 3 })).toEqual({
      kind: "session",
      session: 3,
    });
    expect(parseRevertTarget({ kind: "run", run: "run-7" })).toEqual({
      kind: "run",
      run: "run-7",
    });
    expect(parseRevertTarget({ kind: "hunks", episode: 14, path: "src/add.ts", tree: "" })).toEqual(
      { kind: "hunks", episode: 14, path: "src/add.ts", tree: "" },
    );
    expect(
      parseRevertTarget({ kind: "files", session: 1, paths: ["a.ts", "b.ts"], tree: "" }),
    ).toEqual({ kind: "files", session: 1, paths: ["a.ts", "b.ts"], tree: "" });

    // Refused cases: missing scope, negative id, empty paths, >1000 char path.
    expect(parseRevertTarget({ kind: "edit", event: -1 })).toBeNull();
    expect(parseRevertTarget({ kind: "file", path: "a.ts", tree: "" })).toBeNull();
    expect(parseRevertTarget({ kind: "files", episode: 1, paths: [], tree: "" })).toBeNull();
    expect(
      parseRevertTarget({ kind: "file", episode: 1, path: "x".repeat(1001), tree: "" }),
    ).toBeNull();

    expect(parseScope({ episode: 14 })).toEqual({ episode: 14 });
    expect(parseScope({ session: 3 })).toEqual({ session: 3 });
    expect(parseScope({ run: "run-1" })).toEqual({ run: "run-1" });
    expect(parseScope({ since: 100, until: 200 })).toEqual({ since: 100, until: 200 });
    expect(parseScope({ paths: ["src/a.ts"] })).toEqual({ paths: ["src/a.ts"] });
    expect(parseScope({ node: "m:src/budget" })).toEqual({ node: "m:src/budget" });
    expect(parseScope({})).toBeNull();
    expect(parseScope({ episode: 1, extra: 2 })).toBeNull();
  });

  it("computes unified diff hunks cleanly for additions, deletions and modifications", () => {
    const hunks = diffHunks("a\nb\nc\nd\ne\nf\ng\n", "a\nb\nC\nd\ne\nf\ng\nh\n");
    expect(hunks.length).toBeGreaterThanOrEqual(1);
    const allLines = hunks.flatMap((h) => h.lines);
    expect(allLines.some((l) => l.type === "del" && l.text === "c")).toBe(true);
    expect(allLines.some((l) => l.type === "add" && l.text === "C")).toBe(true);
    expect(allLines.some((l) => l.type === "add" && l.text === "h")).toBe(true);
    expect(diffHunks("same\n", "same\n")).toEqual([]);
  });
});

describe("revert reloads the open documents it wrote (section 4.3)", () => {
  const file = (
    path: string,
    tree: string,
    action: "delete" | "restore" | "recreate" | "refused",
  ) => ({
    path,
    tree,
    action,
  });

  it("names the restored and recreated files the apply wrote, under the folder and its trees", () => {
    const preview = {
      files: [
        file("src/rv14.ts", "", "restore"),
        file("src/new.ts", "", "recreate"),
        file("src/gone.ts", "", "delete"),
        file("src/kept.ts", "", "refused"),
        file("src/other.ts", "", "restore"),
        file("lib/a.ts", ".lemon/worktrees/run-1", "restore"),
        file("lib/b.ts", ".lemon/worktrees/run-1", "restore"),
      ],
    } as unknown as Parameters<typeof revertedPaths>[1];
    expect(
      revertedPaths("/w", preview, [
        "src/rv14.ts",
        "src/new.ts",
        "src/gone.ts",
        "src/kept.ts",
        ".lemon/worktrees/run-1/lib/a.ts",
        // A main-tree path that names a worktree file's path only: not that file.
        "lib/b.ts",
      ]),
    ).toEqual([
      resolve("/w", "src/rv14.ts"),
      resolve("/w", "src/new.ts"),
      resolve("/w", ".lemon/worktrees/run-1", "lib/a.ts"),
    ]);
  });

  it("reloads a document whose text differs from the disk, not one that VS Code already reloaded", () => {
    const original = "export const limit = 100;\n";
    const edited = "export const limit = 250;\n";
    expect(showsOtherText(edited, original)).toBe(true);
    expect(showsOtherText(original, original)).toBe(false);
    expect(showsOtherText("a\nb\n", "a\r\nb\r\n")).toBe(false);
    expect(showsOtherText("a\n", "\uFEFFa\n")).toBe(false);
  });
});
