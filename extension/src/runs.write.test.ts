// What a person reads when a Run's write is refused, cut or leaves files out (docs/extension.md
// sections 14.5 and 14.7): Recheck in any language, the files left out before anything is written,
// a start cut with the link, and the merge editor of a conflict.
import { posix } from "node:path";
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "./extension";
import { RemoteError } from "./remote/link";
import { approveRun, confirmDetail, handleRunMessage, registerRuns, startRun } from "./runs";

const ui = vi.hoisted(() => ({
  executed: [] as unknown[][],
  shown: [] as { kind: string; message: string; detail?: string; items: string[] }[],
  answer: (_message: string, _items: string[]): string | undefined => undefined,
  git: null as null | { openRepository(root: { fsPath: string }): Promise<unknown> },
  panel: (_type: unknown): unknown => undefined,
  /** The listener of `onDidChangeRemote`, and what desktop's link holds. */
  changed: null as null | (() => void),
  remote: null as null | {
    link: { state: string; reconciled: unknown };
    client(): { call(method: string, params: unknown): Promise<unknown> };
  },
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const show =
    (kind: string) =>
    async (message: string, ...rest: (string | { modal?: boolean; detail?: string })[]) => {
      const items = rest.filter((item): item is string => typeof item === "string");
      const options = rest.find((item) => typeof item === "object") as { detail?: string };
      // The word joiners keep a Korean word whole where the text wraps; nobody reads them.
      const said = message.replaceAll("\u2060", "");
      ui.shown.push({ kind, message: said, detail: options?.detail, items });
      return ui.answer(said, items);
    };
  return {
    ...actual,
    commands: {
      registerCommand: () => ({ dispose() {} }),
      executeCommand: async (...args: unknown[]) => {
        ui.executed.push(args);
        return undefined;
      },
    },
    ViewColumn: { Active: -1 },
    extensions: {
      getExtension: (id: string) =>
        id === "vscode.git" && ui.git
          ? { isActive: true, exports: { getAPI: () => ui.git } }
          : undefined,
    },
    window: {
      ...actual.window,
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      createWebviewPanel: (type: unknown) => ui.panel(type),
      showErrorMessage: show("error"),
      showWarningMessage: show("warning"),
      showInformationMessage: show("information"),
    },
  };
});

vi.mock("./remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote")>();
  return {
    ...actual,
    activeRemote: () => ui.remote,
    confirmDesktopStart: async () => true,
    onDidChangeRemote: (listener: () => void) => {
      ui.changed = listener;
      return { dispose: () => (ui.changed = null) };
    },
  };
});

/** A refusal as `HostError` of extension/src/client.ts is: its kind and its translated sentence. */
const refusal = (kind: string, message: string) => Object.assign(new Error(message), { kind });

type Answers = Record<string, (params: Record<string, unknown>) => unknown>;
const calls: [string, Record<string, unknown>][] = [];

function lemon(answers: Answers): Lemon {
  const kept = new Map<string, unknown>();
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      workspaceState: {
        get: (key: string) => kept.get(key),
        update: async (key: string, value: unknown) => void kept.set(key, value),
      },
    },
    log: { line: () => undefined },
    l10n: {
      language: "ko",
      t: (key: string, args: Record<string, unknown> = {}) =>
        [key, ...Object.values(args)].join("|"),
      onDidChange: () => ({ dispose() {} }),
    },
    service: {
      client: { call: call(answers) },
      stateList: () => [],
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
    },
  } as unknown as Lemon;
}

const call = (answers: Answers) => async (method: string, params: Record<string, unknown>) => {
  calls.push([method, params]);
  const answer = answers[method];
  if (!answer) throw new Error(`no answer to ${method}`);
  return answer(params);
};

const run = (change: Record<string, unknown> = {}) => ({
  id: "cr-1",
  number: 7,
  state: "verified",
  base: { branch: "main", head: "9c41e2a" },
  stale: false,
  agents: [{ letter: "a", worktree: "/root/worktrees/cr-1/a" }],
  ...change,
});

/** The Korean sentence of `run.refused.folderChanged`: it has no word `Recheck` in it. */
const MOVED =
  "이 격리 실행을 시작한 뒤 폴더가 바뀌었습니다: README.md. 다시 확인하면 다시 만듭니다.";

/** A path as VS Code writes it: `Uri.joinPath` of the stand-in keeps the `..`. */
const plain = (path: string) => posix.normalize(path.replaceAll("\\", "/"));

beforeEach(() => {
  ui.executed = [];
  ui.shown = [];
  ui.answer = () => undefined;
  ui.git = null;
  ui.remote = null;
  calls.length = 0;
});

describe("a refused approve", () => {
  const preview = () => ({ files: [{ path: "a.txt" }], digest: "d1" });

  it("offers Recheck for a folder that moved, though the refusal is in Korean", async () => {
    ui.answer = (_, items) => items.find((item) => item === "runs.recheck");
    let asked = 0;
    const result = await approveRun(
      lemon({
        "coderun.show": () => run({ stale: asked++ > 0 }),
        "coderun.preview": preview,
        "coderun.approve": () => {
          throw refusal("stale", MOVED);
        },
        "coderun.recheck": () => run({ id: "cr-2" }),
      }),
      "local",
      "cr-1",
      undefined,
      "d1",
    );
    expect(result).toBeNull();
    expect(ui.shown.at(-1)).toMatchObject({
      kind: "error",
      message: MOVED,
      items: ["runs.recheck"],
    });
    await vi.waitFor(() => expect(calls.map(([method]) => method)).toContain("coderun.recheck"));
  });

  it("offers no Recheck for a preview that changed or a file that cannot be written", async () => {
    for (const error of [
      refusal("stale", "확인한 뒤 격리 실행의 파일이 바뀌었습니다. 다시 확인하세요."),
      refusal("internal", "LEMON could not write a.txt: the disk is full. Recheck nothing."),
    ]) {
      ui.shown = [];
      await approveRun(
        lemon({
          "coderun.show": () => run(),
          "coderun.preview": preview,
          "coderun.approve": () => {
            throw error;
          },
        }),
        "local",
        "cr-1",
        undefined,
        "d1",
      );
      // The OK of a text that needs more than one line (section 6.7), and nothing that acts.
      expect(ui.shown.map((s) => s.items)).toEqual([["OK"]]);
      expect(ui.shown[0]!.message).toContain(error.message);
    }
  });

  it("reads the code of a refusal that carries it, as desktop's do", async () => {
    const coded = (code: string) =>
      new RemoteError("stale", MOVED, { coded: { code, args: {} } }, true);
    for (const [code, offered] of [
      ["run.refused.baseMoved", ["runs.recheck"]],
      ["run.refused.previewAgain", ["OK"]],
    ] as const) {
      ui.shown = [];
      ui.remote = {
        link: { state: "connected", reconciled: null },
        client: () => ({
          call: call({
            "coderun.show": () => run(),
            "coderun.preview": preview,
            "coderun.approve": () => {
              throw coded(code);
            },
          }),
        }),
      };
      await approveRun(lemon({}), "desktop", "cr-1", undefined, "d1");
      expect(ui.shown.at(-1)!.items, code).toEqual(offered);
    }
  });
});

describe("what an approval meets in the folder", () => {
  it("a file the person has where the Run writes one is named before the question", async () => {
    const answers = lemon({
      "coderun.show": () => run(),
      "coderun.preview": () => ({ files: [{ path: ".env" }], digest: "d1", changed: [".env"] }),
      "coderun.approve": () => {
        throw new Error("nothing is approved");
      },
    });
    expect(await approveRun(answers, "local", "cr-1")).toBeNull();
    expect(ui.shown).toHaveLength(1);
    expect(ui.shown[0]).toMatchObject({
      kind: "error",
      message: "run.refused.folderChanged|.env",
      items: ["runs.recheck"],
    });
    expect(calls.map(([method]) => method)).not.toContain("coderun.approve");
  });

  it("a folder no recheck takes away is named without Recheck", async () => {
    for (const [changed, message, items] of [
      [["build/"], "run.refused.folderInPlace|1|build/", []],
      [[".env", "build/"], "run.refused.folderChanged|.env, build/", ["runs.recheck"]],
    ] as const) {
      ui.shown = [];
      const answers = lemon({
        "coderun.show": () => run(),
        "coderun.preview": () => ({ files: [{ path: "build" }], digest: "d1", changed }),
      });
      expect(await approveRun(answers, "local", "cr-1")).toBeNull();
      expect(ui.shown).toMatchObject([{ kind: "error", message, items }]);
    }
  });

  it("the question says which files change in their kind, not in their lines", async () => {
    const files = [
      { path: "tool.sh", status: "modified", added: 0, removed: 0, kind: "program", was: "file" },
      { path: "a.txt", status: "modified", added: 1, removed: 0, kind: "file" },
    ];
    await approveRun(
      lemon({
        "coderun.show": () => run(),
        "coderun.preview": () => ({ files, digest: "d1", changed: [] }),
      }),
      "local",
      "cr-1",
    );
    expect(ui.shown[0]).toMatchObject({
      kind: "warning",
      detail: "runs.file.program|tool.sh\na.txt",
    });
  });
});

describe("the files a person leaves out", () => {
  it("are counted and named before anything is written, and counted again after it", async () => {
    ui.answer = (_, items) => items[0];
    await approveRun(
      lemon({
        "coderun.show": () => run(),
        "coderun.preview": (params) => ({
          files: (params.files as string[]).map((path) => ({ path })),
          digest: "d1",
          rest: ["dist/bundle.js", "src/big.json"],
        }),
        "coderun.approve": () => ({
          files: ["src/a.txt"],
          rest: ["dist/bundle.js", "src/big.json"],
        }),
      }),
      "local",
      "cr-1",
      ["src/a.txt"],
    );
    expect(ui.shown[0]).toMatchObject({
      kind: "warning",
      message: "runs.approve.confirm|7|1|main",
      detail:
        "runs.approve.leftOut|2\ndist/bundle.js\nsrc/big.json\n\nruns.approve.written|1\nsrc/a.txt",
    });
    expect(ui.shown.at(-1)!.message).toBe(
      "runs.approve.applied|7|1|main runs.approve.appliedWithout|2",
    );
  });

  it("a confirmation of all files lists them, and never more than a dialog holds", () => {
    const l = lemon({});
    expect(confirmDetail(l, ["a", "b"], [])).toBe("a\nb");
    const many = Array.from({ length: 300 }, (_, i) => `f${i}`);
    const lines = confirmDetail(l, many, []).split("\n");
    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe("runs.approve.more|288");
  });
});

describe("a start on desktop", () => {
  const start = (error: unknown, refused?: (reason: string) => void) => {
    ui.remote = {
      link: { state: "connected", reconciled: null },
      client: () => ({
        call: async () => {
          throw error;
        },
      }),
    };
    return startRun(
      lemon({}),
      {
        host: "desktop",
        workspace: "w1",
        task: "Fix it",
        agents: [{ tool: "codex" }],
        verify: "",
      },
      refused,
    );
  };

  it("cut with the link says that it is sent again, not that it could not start", async () => {
    expect(
      await start(
        new RemoteError("away", "The connection to desktop dropped.", {
          uncertain: { method: "coderun.start", key: "ext-1" },
        }),
      ),
    ).toBeNull();
    expect(ui.shown).toEqual([
      { kind: "information", message: "runs.startLater", detail: undefined, items: [] },
    ]);
  });

  it("that never left this computer says that it was not sent", async () => {
    await start(new RemoteError("away", "The connection to desktop dropped."));
    expect(ui.shown.map((s) => [s.kind, s.message])).toEqual([["warning", "runs.startNotSent"]]);
  });

  it("from the session window leaves the sentence to the window, which holds what was sent", async () => {
    // The window keeps the request under "sent once more when desktop is back" (section 6.5): a
    // notification beside it would say the same twice, or offer to start a second Run.
    const refused = vi.fn();
    const cut = { uncertain: { method: "coderun.start", key: "ext-1" } };
    await start(new RemoteError("away", "The connection to desktop dropped.", cut), refused);
    await start(new RemoteError("invalid", "No commit.", {}, true), refused);
    expect(refused.mock.calls).toEqual([["remote.writesOff"], ["No commit."]]);
    expect(ui.shown).toEqual([]);
  });

  it("refused by desktop says why", async () => {
    await start(new RemoteError("invalid", "커밋이 없습니다.", {}, true));
    expect(ui.shown.map((s) => [s.kind, s.message])).toEqual([
      ["error", "runs.startFailed|커밋이 없습니다."],
    ]);
  });

  it("answered after the link came back opens the Run's tab once", () => {
    const opened: unknown[] = [];
    ui.panel = (type) => {
      opened.push(type);
      throw new Error("no panel in this test");
    };
    const link = { state: "connected", reconciled: null as unknown };
    ui.remote = { link, client: () => ({ call: call({ "coderun.show": () => run() }) }) };
    const registered = registerRuns(lemon({}));
    const answer = (change: Record<string, unknown>) => {
      link.reconciled = {
        method: "coderun.start",
        key: "ext-1",
        outcome: "applied",
        result: { id: "cr-9" },
        ...change,
      };
      ui.changed!();
    };
    ui.changed!();
    answer({ method: "approval.decide", result: { id: "cr-9" } });
    answer({ outcome: "refused", result: null });
    expect(opened).toHaveLength(0);
    answer({});
    // The link says every change; the same answer is no second Run.
    ui.changed!();
    ui.changed!();
    expect(opened).toHaveLength(1);
    answer({ key: "ext-2" });
    expect(opened).toHaveLength(2);
    for (const each of registered) each.dispose();
  });
});

describe("Open merge editor", () => {
  const press = (l: Lemon, host = "local") =>
    handleRunMessage(l, {
      type: "runResolve",
      host,
      run: "cr-1",
      path: "src/io/csv.ts",
      choice: "editor",
    });
  const at = (id: string) =>
    ui.executed
      .filter(([command]) => command === id)
      .map(([, uri]) => plain((uri as vscode.Uri).fsPath));

  it("opens VS Code's merge editor on the file, in a repository the git extension knows", async () => {
    const order: string[] = [];
    ui.git = {
      openRepository: async (root) => {
        order.push(plain(root.fsPath));
        return { status: async () => void order.push("status") };
      },
    };
    await press(lemon({ "coderun.resolve": () => run() }));
    expect(order).toEqual(["/root/worktrees/cr-1/merge", "status"]);
    expect(at("git.openMergeEditor")).toEqual(["/root/worktrees/cr-1/merge/src/io/csv.ts"]);
    expect(at("vscode.open")).toEqual([]);
    expect(ui.shown).toEqual([]);
  });

  it("without the git extension opens the text and says so", async () => {
    await press(lemon({ "coderun.resolve": () => run() }));
    expect(at("git.openMergeEditor")).toEqual([]);
    expect(at("vscode.open")).toEqual(["/root/worktrees/cr-1/merge/src/io/csv.ts"]);
    expect(ui.shown.map((s) => s.message)).toEqual(["runs.mergeEditor.asText|src/io/csv.ts"]);
  });

  it("is not chosen for a Run on desktop, whose file is not here", async () => {
    ui.remote = {
      link: { state: "connected", reconciled: null },
      client: () => ({ call: call({ "coderun.resolve": () => run() }) }),
    };
    await press(lemon({}), "desktop");
    expect(calls).toEqual([]);
    expect(ui.shown.map((s) => s.message)).toEqual(["runs.mergeEditor.onDesktop"]);
  });
});
