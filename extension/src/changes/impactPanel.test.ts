// WHAT CHANGED IT names the step of each episode's newest edit of the start as the Changes tab
// names it (section 12.9, P2-13): the step of shared/editStep.ts among the steps of the edit's
// session, not the step the host stored with the event, which is the session's step of the moment.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { describe, expect, it, vi } from "vitest";
import { NOW, episode, session } from "../../test/fixtures";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { ChangeEdit } from "../shared/changes";
import type { FlowImpact } from "../shared/flow";
import type { Language, Messages } from "../shared/l10n";
import type { ImpactState } from "../shared/messages";
import type { PlanItem, Step } from "../shared/session";
import { ImpactPanels, newestEditOf } from "./impactPanel";

const ui = vi.hoisted(() => ({
  panels: [] as { posted: unknown[]; send: (message: unknown) => Promise<void> }[],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      createWebviewPanel: (_type: string, title: string) => {
        const listeners: ((message: unknown) => unknown)[] = [];
        const disposed = new actual.EventEmitter<void>();
        const entry = {
          posted: [] as unknown[],
          send: async (message: unknown) => {
            for (const listener of listeners) await listener(message);
          },
        };
        ui.panels.push(entry);
        return {
          title,
          visible: true,
          active: true,
          webview: {
            options: {},
            html: "",
            cspSource: "vscode-webview:",
            asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage: (listener: (message: unknown) => unknown) => {
              listeners.push(listener);
              return { dispose() {} };
            },
            postMessage: async (message: unknown) => {
              entry.posted.push(message);
              return true;
            },
          },
          iconPath: undefined,
          reveal() {},
          onDidChangeViewState: () => ({ dispose() {} }),
          onDidDispose: disposed.event,
          dispose: () => disposed.fire(),
        };
      },
    },
    ViewColumn: { Active: -1, One: 1, Two: 2 },
  };
});

const bundle = (language: Language): Messages =>
  JSON.parse(
    readFileSync(join(process.cwd(), "extension/l10n/src", `changes.${language}.json`), "utf8"),
  ) as Messages;

const T = NOW - 3_600_000;

const edit = (event: number, episodeId: number, at: number): ChangeEdit => ({
  event,
  at,
  actor: "claude-code",
  tool: "claude-code",
  session: 5,
  episode: episodeId,
  number: episodeId - 20,
  step: null,
  instruction: "Synthetic prompt",
  via: null,
  confidence: null,
  added: 1,
  removed: 0,
  version: event,
  revertable: true,
});

describe("newestEditOf", () => {
  it("takes the episode's newest edit by time, then by event", () => {
    const edits = [edit(301, 21, T + 1000), edit(305, 22, T + 9000), edit(303, 21, T + 3000)];
    expect(newestEditOf(edits, 21)?.event).toBe(303);
    expect(newestEditOf([...edits, edit(304, 21, T + 3000)], 21)?.event).toBe(304);
    expect(newestEditOf(edits, 23)).toBeUndefined();
  });
});

describe("the step of WHAT CHANGED IT", () => {
  const item = (text: string, status: PlanItem["status"]): PlanItem => ({
    text,
    status,
    source: "todo",
  });
  const step = (id: number, at: number, change: Partial<Step>): Step => ({
    id,
    session: 5,
    episode: 21,
    at,
    kind: "progress",
    text: "",
    textCode: null,
    provenance: "claim",
    source: "todo",
    kindBy: "agent",
    status: null,
    items: [],
    events: [],
    supersedes: null,
    seq: id,
    ...change,
  });
  // The plan's second item was in progress at the edit; the session went on to its next step.
  const steps: Step[] = [
    step(1, T, {
      kind: "plan",
      items: [item("add a limits module", "completed"), item("check a limit", "in_progress")],
    }),
    step(2, T + 5000, { kind: "next", text: "Test that a limit is checked." }),
  ];
  const impact = (changedBy: FlowImpact["changedBy"]): FlowImpact =>
    ({
      level: "file",
      start: { path: "src/budget/limits.ts", symbol: null },
      chain: [],
      files: [],
      modules: [],
      tests: [],
      decisions: [],
      episodes: (changedBy ?? []).map((by) => by.episode),
      entries: [],
      commands: [],
      inferences: [],
      run: [],
      notReached: [],
      depth: 5,
      ...(changedBy ? { changedBy } : {}),
    }) as unknown as FlowImpact;
  const by = (episodeId: number) => ({
    episode: episodeId,
    number: episodeId - 20,
    actor: "claude-code" as const,
    tool: "claude-code" as const,
    at: T + 2000,
    step: {
      kind: "next" as const,
      text: "Test that a limit is checked.",
      textCode: null,
      provenance: "claim" as const,
    },
  });

  function hostLemon(result: FlowImpact | Error, calls: string[]): Lemon {
    const memento = () => ({ get: () => undefined, update: async () => undefined, keys: () => [] });
    const files = [
      {
        path: "src/budget/limits.ts",
        tree: "",
        edits: [edit(301, 21, T + 1000), edit(302, 21, T + 2000)],
      },
      { path: "src/other.ts", tree: "", edits: [edit(399, 21, T + 4000)] },
    ];
    return {
      context: {
        extensionUri: vscode.Uri.file("/ext"),
        globalState: memento(),
        workspaceState: memento(),
      },
      log: { line: () => undefined },
      l10n: new L10n({
        displayLanguage: () => "en",
        setting: () => "en",
        bundle,
        catalog: () => ({}),
        loaded: () => undefined,
      }),
      service: {
        status: "connected",
        get flow() {
          return this.client;
        },
        client: {
          call: async (method: string, params: { scope?: { paths?: string[] } }) => {
            calls.push(method);
            if (method === "flow.impact") {
              if (result instanceof Error) throw result;
              return result;
            }
            if (method === "changes.list") {
              const paths = params.scope?.paths;
              return {
                files: paths ? files.filter((f) => paths.includes(f.path)) : [],
                groups: [],
                totals: {},
              };
            }
            throw new Error(`not answered: ${method}`);
          },
        },
        journal: {
          call: async (method: string, params: { id: number }) => {
            calls.push(method);
            if (method === "journal.episode") {
              return {
                episode: episode({ id: params.id, number: params.id - 20, session: 5 }),
                session: session({ id: 5, episodes: [21] }),
                events: [],
                decisions: [],
                steps: steps.filter((s) => s.episode === params.id),
              };
            }
            if (method === "journal.session") {
              return {
                session: session({ id: 5, episodes: [21] }),
                episodes: [],
                events: [],
                decisions: [],
                steps,
                approvals: [],
                questions: [],
              };
            }
            throw new Error(`not answered: ${method}`);
          },
        },
        stateList: () => [],
        stateByWorkspace: () => undefined,
        onDidChange: () => ({ dispose() {} }),
        pollNow: () => undefined,
        latency: { rendered: () => undefined },
      },
    } as unknown as Lemon;
  }

  async function stateOf(result: FlowImpact, calls: string[] = []): Promise<ImpactState> {
    ui.panels = [];
    const panels = new ImpactPanels(hostLemon(result, calls));
    await panels.open({ workspace: "w1", paths: ["src/budget/limits.ts"] });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    const state = await vi.waitFor(() => {
      const posted = panel.posted.filter(
        (m): m is { type: "state"; state: ImpactState } =>
          (m as { type?: string }).type === "state",
      );
      expect(posted.length).toBeGreaterThan(0);
      return posted.at(-1)!.state;
    });
    panels.dispose();
    return state;
  }

  it("is the step of the episode's newest edit of the start, among its session's steps", async () => {
    const state = await stateOf(impact([by(21)]));
    expect(state.changedSteps).toEqual({ 21: { number: 2, text: "check a limit", kind: null } });
  });

  it("is absent when no episode changed the start, so the page keeps the host's line", async () => {
    const calls: string[] = [];
    const state = await stateOf(impact(undefined), calls);
    expect(state.changedSteps).toBeUndefined();
    expect(calls).not.toContain("journal.session");
  });

  it("names no step for an episode with no edit of the start", async () => {
    const state = await stateOf(impact([by(22)]));
    expect(state.changedSteps).toEqual({});
  });

  describe("F43: whose change the tab shows", () => {
    const limits = "src/budget/limits.ts";
    /** A tab whose host answers each `flow.impact` with `answer`; what it was asked, and its states. */
    async function tab(
      open: Parameters<ImpactPanels["open"]>[0],
      answer: (params: Record<string, unknown>) => FlowImpact,
    ) {
      ui.panels = [];
      const asked: Record<string, unknown>[] = [];
      const lemon = hostLemon(impact(undefined), []);
      const client = lemon.service.client as unknown as {
        call: (method: string, params: Record<string, unknown>) => Promise<unknown>;
      };
      const others = client.call;
      client.call = async (method, params) => {
        if (method !== "flow.impact") return others(method, params);
        asked.push(params);
        return answer(params);
      };
      const panels = new ImpactPanels(lemon);
      await panels.open(open);
      const panel = ui.panels[0]!;
      const last = async (check: (state: ImpactState) => void) =>
        vi.waitFor(() => {
          const state = panel.posted
            .filter(
              (m): m is { type: "state"; state: ImpactState } =>
                (m as { type?: string }).type === "state",
            )
            .at(-1);
          expect(state).toBeDefined();
          check(state!.state);
          return state!.state;
        });
      await panel.send({ type: "ready" });
      return { panels, panel, asked, last };
    }
    const changed = [
      { path: limits, symbol: "checkLimit", kind: "function" as const },
      { path: limits, symbol: "MAX", kind: "value" as const },
    ];

    it("passes the scope on, and lists the changed symbols below their file", async () => {
      const { panels, panel, asked, last } = await tab(
        { workspace: "w1", paths: [limits], scope: { episode: 21 } },
        () => ({ ...impact(undefined), changedSymbols: changed }),
      );
      const state = await last((s) => expect(s.from).toHaveLength(3));
      expect(asked.at(-1)).toMatchObject({ paths: [limits], scope: { episode: 21 } });
      expect(state.asked).toEqual({ paths: [limits] });
      expect(state.from).toEqual([
        { path: limits, symbol: null },
        { path: limits, symbol: "checkLimit" },
        { path: limits, symbol: "MAX" },
      ]);

      // The Symbol button, then a symbol of the list: the same change.
      const ask = async (over: object, check: (params: Record<string, unknown>) => void) => {
        asked.length = 0;
        await panel.send({
          type: "impact",
          host: "local",
          workspace: "w1",
          paths: [limits],
          ...over,
        });
        await vi.waitFor(() => {
          expect(asked).toHaveLength(1);
          check(asked[0]!);
        });
      };
      await ask({ level: "symbol" }, (params) => {
        expect(params).toMatchObject({ level: "symbol", scope: { episode: 21 } });
        expect(params).not.toHaveProperty("symbols");
      });
      await ask({ symbols: ["MAX"], level: "file" }, (params) =>
        expect(params).toMatchObject({ symbols: ["MAX"], scope: { episode: 21 } }),
      );
      await last((s) => expect(s.asked).toEqual({ paths: [limits], symbols: ["MAX"] }));

      // Another file is not of that change: the host takes the newest episode that changed it. The
      // file the tab was opened on stays in the list, and is of that change again.
      await ask({ paths: ["src/other.ts"] }, (params) =>
        expect(params).not.toHaveProperty("scope"),
      );
      await last((s) => expect(s.asked).toEqual({ paths: ["src/other.ts"] }));
      await last((s) => expect(s.from.map((f) => f.path)).toContain(limits));
      await ask({}, (params) => expect(params).toMatchObject({ scope: { episode: 21 } }));
      panels.dispose();
    });

    it("asks again without the scope where the host does not take it, and shows any other failure", async () => {
      const { panels, asked, last } = await tab(
        { workspace: "w1", paths: [limits], scope: { episode: 21 } },
        (params) => {
          if ("scope" in params) throw new HostError("invalid", "unknown field `scope`", true);
          return impact(undefined);
        },
      );
      const state = await last((s) => expect(s.impact.start.path).toBe(limits));
      expect(state.impact.changedSymbols).toBeUndefined();
      expect(asked.at(-1)).not.toHaveProperty("scope");
      panels.dispose();

      const late = await tab({ workspace: "w1", paths: [limits], scope: { episode: 21 } }, () => {
        throw new HostError("internal", "The host did not answer in time.");
      });
      await vi.waitFor(() =>
        expect((late.panel.posted.at(-1) as { type: string }).type).toBe("unavailable"),
      );
      expect(late.asked.every((params) => "scope" in params)).toBe(true);
      late.panels.dispose();
    });
  });

  it("says by its code that the folder is still being read, and any other failure as a failure", async () => {
    const reasonOf = async (message: string) => {
      ui.panels = [];
      const panels = new ImpactPanels(hostLemon(new Error(message), []));
      await panels.open({ workspace: "w1", paths: ["src/budget/limits.ts"] });
      const panel = ui.panels[0]!;
      await panel.send({ type: "ready" });
      const reason = await vi.waitFor(() => {
        const last = panel.posted.at(-1) as { type: string; reason?: { code: string } };
        expect(last.type).toBe("unavailable");
        return last.reason!;
      });
      panels.dispose();
      return reason;
    };
    const map = (language: Language) =>
      JSON.parse(
        readFileSync(join(process.cwd(), "extension/webview/l10n", `map.${language}.json`), "utf8"),
      ) as Record<string, string>;
    const text = map("en")["flow.folder.reading"]!;
    expect(await reasonOf(text)).toEqual({ code: "flow.folder.reading", args: {}, text });
    expect(map("ko")["flow.folder.reading"]).toMatch(/[가-힣]/);
    expect((await reasonOf("The host is busy.")).code).toBe("changes.impact.error");
  });
});
