// The sidebar CHANGES tree keeps the seq and language of the last root it served, as the Sessions
// and Decisions trees do (src/tree.ts): the sidebar screenshots wait for a root in the shot's
// language (docs/extension.md section 6.14 W15).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { ChangeFile } from "../shared/changes";
import type { ChangesState } from "../shared/messages";
import { ChangesViewProvider } from "./changesView";

const readJson = (path: string) =>
  JSON.parse(readFileSync(join(process.cwd(), path), "utf8")) as Record<string, string>;

/** A file the command `npm install` changed: its row says so in the chosen language. */
const file = {
  path: "package-lock.json",
  tree: "",
  status: "modified",
  added: 3,
  removed: 1,
  base: 1,
  head: 2,
  edits: [{ event: 41, episode: 9, session: 5 }],
  verification: {
    then: "unknown",
    now: "unknown",
    text: { code: "x", args: {}, text: "Not checked" },
  },
  confidence: {
    level: "command",
    reason: { code: "x", args: { command: "npm install" }, text: "By npm install" },
  },
  revertable: true,
} as unknown as ChangeFile;

function fake(withClient = true, files: ChangeFile[] = [file], withReadOnly = false) {
  let setting: "en" | "ko" = "en";
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => setting,
    bundle: (language) => readJson(`extension/l10n/src/changes.${language}.json`),
    catalog: () => ({}),
    loaded: () => undefined,
  });
  const state = {
    id: "w1",
    sessions: new Map([
      [5, { id: 5, actor: "claude-code", episodes: [9], updated: 10 }],
      ...(withReadOnly
        ? ([[6, { id: 6, actor: "codex", episodes: [10], updated: 20 }]] as const)
        : []),
    ]),
    // Episode 9 is the one people read as #8 (section 22.2).
    episodes: new Map([
      [9, { id: 9, number: 8, actor: "claude-code", counts: { edits: 1 }, started: 10, ended: 10 }],
      ...(withReadOnly
        ? ([
            [
              10,
              { id: 10, number: 9, actor: "codex", counts: { edits: 0 }, started: 20, ended: 20 },
            ],
          ] as const)
        : []),
    ]),
    episodeList: () => [],
  };
  const service = {
    stateList: () => [state],
    stateByWorkspace: () => state,
    client: withClient ? { call: async () => ({ files, groups: [], totals: {} }) } : null,
    onDidChange: () => ({ dispose() {} }),
  };
  const lemon = { service, l10n } as unknown as Lemon;
  const provider = new ChangesViewProvider(lemon);
  const fired = () =>
    new Promise<void>((resolve) => {
      const once = provider.onDidChangeTreeData(() => {
        once.dispose();
        resolve();
      });
    });
  return {
    provider,
    fired,
    korean() {
      setting = "ko";
      l10n.refresh();
    },
  };
}

describe("the CHANGES tree's served root", () => {
  it("names the language its rows were made in, not the language at the time of the request", async () => {
    const { provider, fired, korean } = fake();
    expect(provider.served).toBeUndefined();
    await provider.refresh();
    expect(provider.getChildren().map((i) => i.description)).toEqual(["by npm install"]);
    expect(provider.served).toEqual({ seq: 1, language: "en" });

    // The language changes: the rows are made again after the host answers. A root asked for
    // before that still shows the English rows, and says so.
    const rebuilt = fired();
    korean();
    expect(provider.getChildren().map((i) => i.description)).toEqual(["by npm install"]);
    expect(provider.served).toEqual({ seq: 2, language: "en" });
    await rebuilt;
    expect(provider.getChildren().map((i) => i.description)).toEqual(["npm install 실행으로 변경"]);
    expect(provider.served).toEqual({ seq: 3, language: "ko" });
    provider.dispose();
  });

  it("serves an empty root in the chosen language when no host is connected", async () => {
    const { provider, korean } = fake(false);
    expect(provider.getChildren()).toEqual([]);
    expect(provider.served).toEqual({ seq: 1, language: "en" });
    korean();
    await provider.refresh();
    expect(provider.getChildren()).toEqual([]);
    expect(provider.served).toEqual({ seq: 2, language: "ko" });
    provider.dispose();
  });
});

describe("a CHANGES row of a change found after a command", () => {
  const long = "node scripts/generate-table.mjs --all --format wide";
  const byLong = {
    ...file,
    path: "docs/table.md",
    confidence: {
      level: "command",
      reason: { code: "x", args: { command: long }, text: `By ${long}` },
    },
  } as unknown as ChangeFile;

  it("cuts a long command so the status letter stays in the narrow sidebar, and says it whole on hover", async () => {
    const { provider } = fake(true, [byLong]);
    await provider.refresh();
    const [row] = provider.getChildren();
    expect(row?.description).toBe("by node scripts/generate…");
    expect(row?.label).toBe("table.md  M");
    expect(String(row?.tooltip)).toContain("docs/table.md (M) · +3 −1");
    expect(String(row?.tooltip)).toContain(`by ${long}`);
    provider.dispose();
  });

  it("writes a short command as it is", async () => {
    const { provider } = fake();
    await provider.refresh();
    expect(provider.getChildren()[0]?.description).toBe("by npm install");
    provider.dispose();
  });
});

describe("CHANGES rows of files of several checkouts", () => {
  const of = (path: string, tree: string, session: number) =>
    ({
      ...file,
      path,
      tree,
      edits: [{ event: session, episode: 9, session }],
      confidence: { level: "exact", percent: null, reason: { code: "x", args: {}, text: "x" } },
    }) as unknown as ChangeFile;
  const place = "../../roots/001-changes/worktrees";
  const described = async (files: ChangeFile[], run?: object, ko = false) => {
    const { provider, korean } = fake(true, files);
    if (ko) korean();
    if (run) {
      provider.setPanelScope({
        host: "local",
        workspace: "w1",
        scope: { run: "run-1" },
        files,
        run,
      } as unknown as ChangesState);
    }
    await provider.refresh();
    // A refresh that found another one running is done when that one has gone round again.
    await vi.waitFor(() => {
      expect(provider.getChildren()).toHaveLength(files.length);
      expect(provider.served?.language).toBe(ko ? "ko" : "en");
    });
    const rows = provider.getChildren().map((i) => [i.description, String(i.tooltip)]);
    provider.dispose();
    return rows;
  };

  it("name a Run's worktree by its letter", async () => {
    const files = [of("src/a.ts", `${place}/a`, 11), of("test/b.ts", `${place}/b`, 12)];
    const run = {
      number: 1,
      agents: [
        { session: 11, letter: "a" },
        { session: 12, letter: "b" },
      ],
    };
    const rows = await described(files, run);
    expect(rows.map(([d]) => d)).toEqual(["src  M  worktree a", "test  M  worktree b"]);
    expect(rows[0]![1]).toContain(`${place}/a/src/a.ts`);
    expect((await described(files, run, true)).map(([d]) => d)).toEqual([
      "src  M  작업 트리 a",
      "test  M  작업 트리 b",
    ]);
  });

  it("keep the last folder of a long path, and say the whole on hover", async () => {
    const files = [of("src/a.ts", "", 5), of("src/a.ts", "../wt", 5), of("a.ts", `${place}/b`, 5)];
    const rows = await described(files);
    expect(rows.map(([d]) => d)).toEqual(["src  M  main folder", "src  M  ../wt", "M  …/b"]);
    expect(rows[2]![1]).toContain(`${place}/b/a.ts`);
  });
});

describe("the CHANGES view's description (N3-P2-30)", () => {
  /** A view as the tree shows it: its description is what the provider sets. */
  const view = () =>
    ({
      description: undefined as string | undefined,
      onDidChangeVisibility: () => ({ dispose() {} }),
    }) as unknown as import("vscode").TreeView<never> & { description?: string };

  it("names its scope as the Changes tab's scope tab does: Episode #8, not a bare #8", async () => {
    const { provider, korean } = fake();
    const shown = view();
    provider.attach(shown as never);
    await vi.waitFor(() => expect(shown.description).toBe("Episode #8"));
    korean();
    await vi.waitFor(() => expect(shown.description).toBe("에피소드 #8"));
    provider.dispose();
  });

  it("names the selected session's episode by its number, not its ID", async () => {
    const { provider } = fake();
    const shown = view();
    provider.attach(shown as never);
    provider.setSession("w1", 5);
    await vi.waitFor(() => expect(provider.currentScope()?.episodeNumber).toBe(8));
    await vi.waitFor(() => expect(shown.description).toBe("Episode #8"));
    provider.dispose();
  });

  it("N3-P2-30: the active Changes tab drives scope, description and rows", async () => {
    const { provider } = fake();
    const shown = view();
    provider.attach(shown as never);
    await vi.waitFor(() => expect(shown.description).toBe("Episode #8"));
    const panel = {
      host: "local",
      workspace: "w1",
      scope: { run: "r1" },
      run: { number: 1 },
      files: [{ ...file, path: "test/rollover.test.ts" }],
    } as unknown as ChangesState;
    provider.setPanelScope(panel, 1);
    await vi.waitFor(() => expect(shown.description).toBe("Run #1"));
    expect(provider.currentScope()?.scope).toEqual({ run: "r1" });
    expect(provider.currentItems().map((item) => item.path)).toEqual(["test/rollover.test.ts"]);
    provider.setPanelScope({ ...panel, scope: { session: 5 } });
    await vi.waitFor(() => expect(shown.description).toBe("Session"));
    provider.setPanelScope(null);
    await vi.waitFor(() => expect(shown.description).toBe("Episode #8"));
    provider.dispose();
  });

  it("N3-P2-30: a newer read-only episode does not hide a change when no session is selected", async () => {
    const { provider } = fake(true, [file], true);
    await provider.refresh();
    expect(provider.currentScope()?.episodeNumber).toBe(8);
    provider.setSession("w1", 6);
    await vi.waitFor(() => expect(provider.currentScope()?.episodeNumber).toBe(9));
    provider.dispose();
  });
});

describe("a CHANGES row of a reverted file (RV25)", () => {
  it("says so in the person's language and offers no revert", async () => {
    const back = { ...file, path: "src/a.ts", reverted: { event: 50, at: Date.now() } };
    const { provider, fired, korean } = fake(true, [
      { ...back, confidence: { level: "exact" } } as unknown as ChangeFile,
      file,
    ]);
    await provider.refresh();
    const [first, second] = provider.getChildren();
    expect(first!.description).toBe("src  M  reverted");
    expect(first!.tooltip).toMatch(/^src\/a\.ts · reverted by you at \d/);
    expect(first!.contextValue).toBe("lemon.changeFileReverted");
    expect(second!.contextValue).toBe("lemon.changeFile");
    const rebuilt = fired();
    korean();
    provider.getChildren();
    await rebuilt;
    expect(provider.getChildren()[0]!.description).toBe("src  M  되돌림");
    provider.dispose();
  });
});
