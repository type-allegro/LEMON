// The session window's reads of the journal (docs/extension.md sections 6.4, 12.7, 16.3 and
// 17.3): the agent path in visit order, the risk signals of each list row, and today's API cost.
import { describe, expect, it } from "vitest";
import type { PriceTable } from "../prices";
import type { ChangeFile } from "../shared/changes";
import type { FlowGraph } from "../shared/flow";
import type { JournalEvent, Session, ShownEdit } from "../shared/journal";
import type { Usage } from "../shared/session";
import type { WorkspaceState } from "../state";
import { computeOverlays, OVERLAY_NOW_MS } from "../mapView";
import { contributesSetting } from "./index";
import {
  dayCost,
  buildRows,
  detailState,
  emptyOverlays,
  isEditedNow,
  knownChanges,
  overlayFor,
  runRows,
  startOfDay,
  type SessionDetails,
} from "./journal";
import { windowMessage } from "./messages";

const T0 = 1_797_000_000_000;

const graph = {
  nodes: ["bin/cli.ts", "src/commands", "src/budget", "src/core"].map((path, index) => ({
    id: ["cli", "commands", "budget", "core"][index]!,
    level: index === 0 ? "file" : "module",
    path,
    open: false,
  })),
  edges: [],
} as unknown as FlowGraph;

function event(id: number, detail: JournalEvent["detail"], session = 1): JournalEvent {
  return {
    id,
    seq: id,
    session,
    episode: 3,
    workspace: "w1",
    at: T0 + id * 1000,
    actor: "claude-code",
    detail,
    summary: "",
    summaryCode: null,
    files: [],
    kind: detail.kind,
    step: null,
  } as unknown as JournalEvent;
}

const session = {
  id: 1,
  tool: "claude-code",
  state: "running",
  updated: T0 + 6_000,
  episodes: [3],
} as Session;

describe("the agent path of the mini map", () => {
  it("keeps the order the session reached the nodes, a node again when it came back", () => {
    const read = (id: number, ...paths: string[]) => event(id, { kind: "read", paths } as never);
    const edit = (id: number, path: string) =>
      event(id, { kind: "edit", path, added: 1, removed: 0, version: id, patch: "" } as never);
    const detail = {
      session,
      events: [
        read(1, "bin/cli.ts"),
        read(2, "src/commands/add.ts", "src/commands/list.ts"),
        read(3, "src/budget/limits.ts"),
        read(4, "src/core/money.ts"),
        edit(5, "src/commands/add.ts"),
      ],
      episodes: [{ id: 3 }],
    } as unknown as SessionDetails;
    expect(overlayFor(graph, detail, null).path?.nodes).toEqual([
      "cli",
      "commands",
      "budget",
      "core",
      "commands",
    ]);
  });

  it("names the file edited and each file read newest at a node (G8-DESIGN-2 N-P2-26)", () => {
    const read = (id: number, ...paths: string[]) => event(id, { kind: "read", paths } as never);
    const edit = (id: number, path: string) =>
      event(id, { kind: "edit", path, added: 1, removed: 0, version: id, patch: "" } as never);
    const detail = {
      session,
      events: [read(1, "src/budget/limits.ts"), edit(2, "src/commands/add.ts")],
      episodes: [{ id: 3 }],
    } as unknown as SessionDetails;
    const overlays = overlayFor(graph, detail, null, T0 + 6_000);
    expect(overlays.editing.map((e) => [e.node, e.path])).toEqual([
      ["commands", "src/commands/add.ts"],
    ]);
    expect(overlays.reading.map((r) => [r.node, r.path])).toEqual([
      ["budget", "src/budget/limits.ts"],
    ]);
  });
});

describe("the session window's map shows what the Project Map tab shows (G8-DEMO-2 item 1)", () => {
  // A repository whose folder and module have the same path: the folder is open, not drawn.
  const box = (id: string, level: string, path: string, open = false) => ({
    id,
    level,
    path,
    open,
    parent: level === "module" && path === "src" ? "d:src/" : null,
  });
  const same = {
    nodes: [
      box("d:src/", "folder", "src", true),
      box("m:src/", "module", "src"),
      box("m:bin/", "module", "bin"),
    ],
    edges: [],
  } as unknown as FlowGraph;
  const now = T0 + 6_000;
  const events = [
    event(1, { kind: "read", paths: ["bin/orders.js"] } as never),
    event(2, { kind: "edit", path: "src/report.js", added: 5, removed: 1, version: 2 } as never),
    event(3, {
      kind: "command",
      command: "npm test",
      check: true,
      failed: true,
      output: "not ok 1 src/report.js",
    } as never),
  ];
  const detail = (more: Partial<Session> = {}) =>
    ({
      session: { ...session, ...more },
      events,
      episodes: [{ id: 3, number: 14, state: "running" }],
      decisions: [{ id: 1, status: "assumption", paths: ["bin/orders.js"] }],
      approvals: [],
      steps: [],
      questions: [],
    }) as unknown as SessionDetails;

  it("marks the module drawn, never the open folder of the same path", () => {
    const overlays = overlayFor(same, detail(), null, now);
    expect(overlays.editing.map((e) => e.node)).toEqual(["m:src/"]);
    expect(overlays.reading.map((r) => r.node)).toEqual(["m:bin/"]);
    expect(overlays.path?.nodes).toEqual(["m:bin/", "m:src/"]);
  });

  it("shows the changes, the checks and the decisions, with the episode's number", () => {
    const overlays = overlayFor(same, detail(), null, now);
    expect(overlays.changed).toEqual([
      expect.objectContaining({
        node: "m:src/",
        text: expect.objectContaining({ args: { added: 5, removed: 1 } }),
      }),
    ]);
    expect(overlays.checks).toEqual([expect.objectContaining({ node: "m:src/", state: "failed" })]);
    expect(overlays.decisions).toEqual([{ node: "m:bin/", decided: 0, assumptions: 1 }]);
    expect(overlays.path?.episode).toBe(14);
  });

  it("is what the tab computes for that session", () => {
    const d = detail();
    expect(overlayFor(same, d, null, now)).toEqual(
      computeOverlays({
        graph: same,
        now,
        activity: "hour",
        sessions: [d.session],
        episodes: d.episodes,
        events: d.events,
        decisions: d.decisions,
        approvals: d.approvals,
        selectedSession: 1,
      }),
    );
  });

  it("takes the checks from the whole folder, as the sidebar does, and the rest from the session", () => {
    const ended = { failed: false, exitCode: 0 };
    const passed = { ...events[2]!, detail: { ...events[2]!.detail, ...ended } };
    const mine = [events[0]!, events[1]!, passed] as JournalEvent[];
    const yours = [
      event(
        4,
        { kind: "edit", path: "src/report.js", added: 1, removed: 0, version: 4 } as never,
        2,
      ),
      event(5, { kind: "read", paths: ["bin/orders.js"] } as never, 2),
    ];
    const d = { ...detail(), events: mine } as SessionDetails;
    const other = { ...session, id: 2, actor: "person", tool: "person" } as Session;
    const folder = {
      sessions: [d.session, other],
      episodes: d.episodes,
      events: [...mine, ...yours],
      decisions: d.decisions,
      tree: "",
    };
    const state = (overlays: ReturnType<typeof overlayFor>) =>
      overlays.checks.map((c) => [c.node, c.state]);
    expect(state(overlayFor(same, d, null, now))).toEqual([["m:src/", "passed"]]);
    const shown = overlayFor(same, d, folder, now);
    expect(state(shown)).toEqual([["m:src/", "stale"]]);
    const sidebar = computeOverlays({ graph: same, now, activity: "hour", ...folder });
    expect(shown.checks).toEqual(sidebar.checks);
    expect({ ...shown, checks: [] }).toEqual({ ...overlayFor(same, d, null, now), checks: [] });
    expect(sidebar.editing).not.toEqual(shown.editing);
    // The start page has no session: no ring and no path, and the same checks.
    const start = overlayFor(same, null, folder, now);
    expect(start).toEqual({ ...emptyOverlays(), checks: sidebar.checks });
    expect(overlayFor(same, null, null, now)).toEqual(emptyOverlays());
  });

  it("takes the tests box from the whole folder with the checks, as the sidebar does", () => {
    const tests = [{ path: "test/report.test.js", result: "passed" }];
    const graph = {
      nodes: [...same.nodes, { ...box("t:test/", "tests", "test"), tests }],
      edges: [{ from: "t:test/", to: "m:src/" }],
    } as unknown as FlowGraph;
    const d = detail();
    const folder = { sessions: [d.session], events, tree: "" };
    const sidebar = computeOverlays({
      ...{ graph, now, activity: "hour", ...folder },
      episodes: [],
      decisions: [],
    });
    expect(sidebar.tests).toEqual([
      { node: "t:test/", files: [{ path: "test/report.test.js", result: "failed" }], since: null },
    ]);
    expect(overlayFor(graph, d, folder, now).tests).toEqual(sidebar.tests);
    expect(overlayFor(graph, null, folder, now).tests).toEqual(sidebar.tests);
  });

  it("draws an edit in the checkout its map draws, also when that is a linked worktree", () => {
    const path = "src/report.js";
    const named = { kind: "edit", path, added: 1, removed: 0, version: 4, tree: "../wt" } as never;
    const d = { ...detail(), events: [event(4, named)] } as SessionDetails;
    const nodes = (tree: string) =>
      overlayFor(same, d, { sessions: [d.session], events: d.events, tree }, now).changed.map(
        (c) => c.node,
      );
    expect(nodes("")).toEqual([]);
    expect(nodes("../wt")).toEqual(["m:src/"]);
  });

  it("computes the folder's checks once for a list of events, and again for a newer one", () => {
    const d = detail();
    const folder = { sessions: [d.session], events: [...events], tree: "" };
    const first = overlayFor(same, d, folder, now).checks;
    expect(first).toEqual([expect.objectContaining({ node: "m:src/", state: "failed" })]);
    expect(overlayFor(same, d, folder, now).checks).toBe(first);
    const later = event(4, {
      kind: "edit",
      path: "src/report.js",
      added: 1,
      removed: 0,
      version: 4,
    } as never);
    const merged = { ...folder, events: [...events, later] };
    expect(overlayFor(same, d, merged, now).checks.map((c) => c.state)).toEqual(["stale"]);
    // Another map, and an hour later, when that check no longer counts.
    expect(overlayFor(graph, d, folder, now).checks).toEqual([]);
    expect(overlayFor(same, d, folder, now + 2 * 3_600_000).checks).toEqual([]);
  });

  it("keeps the path, and no editing mark, of a session that ended", () => {
    const overlays = overlayFor(same, detail({ state: "ended" }), null, now);
    expect(overlays.editing).toEqual([]);
    expect(overlays.reading).toEqual([]);
    expect(overlays.path?.nodes).toEqual(["m:bin/", "m:src/"]);
  });
});

function workspace(events: unknown[], sessions: Session[]): WorkspaceState {
  return {
    id: "w1",
    events,
    sessions: new Map(sessions.map((item) => [item.id, item])),
    episodeList: () => [],
  } as unknown as WorkspaceState;
}

describe("the rows of sessions of no agent (N5-P1-2, section 6.3)", () => {
  const base = {
    tool: "claude-code",
    started: T0,
    updated: T0,
    ended: null,
    seq: 1,
    process: null,
    now: null,
    verification: { state: "none", checks: [] },
  };
  const make = (over: Record<string, unknown>) => ({ ...base, ...over }) as unknown as Session;
  const waiting = { activity: "approval", text: { code: "now.approval", args: {}, text: "" } };

  it("lists a session of unlinked MCP calls while a request of it waits, and not after", () => {
    const unlinked = make({
      id: 4,
      actor: "other",
      tool: "mcp",
      title: "Unlinked MCP calls",
      state: "running",
      now: waiting,
    });
    const agent = make({ id: 5, actor: "codex", tool: "codex", state: "running" });
    const person = make({ id: 6, actor: "person", tool: "person", state: "running" });
    const rows = buildRows([workspace([], [unlinked, agent, person])], new Map(), T0);
    expect(rows.map((row) => [row.session.id, row.pending, row.group])).toEqual([
      [5, 0, "running"],
      [4, 1, "running"],
    ]);
    // Answered: the request no longer waits, and the session is no row; a person's never is.
    const answered = { ...unlinked, seq: 2, now: { ...waiting, activity: "idle" } } as Session;
    expect(
      buildRows([workspace([], [answered, agent, person])], new Map(), T0).map(
        (row) => row.session.id,
      ),
    ).toEqual([5]);
  });

  it("goes by a session's newest record: a waiting record older than an answered one lists nothing", () => {
    const old = make({ id: 4, actor: "other", tool: "mcp", state: "running", now: waiting });
    const answered = { ...old, seq: 3, now: null } as Session;
    const rows = buildRows([workspace([], [answered])], new Map([["w1", [old]]]), T0);
    expect(rows).toEqual([]);
  });
});

describe("today on this computer", () => {
  const table: PriceTable = {
    date: "2026-12-20",
    source: "test",
    models: { "claude-sonnet-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
  };
  const usage = (extra: Partial<Usage>): Usage => ({
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
    costUsd: null,
    billing: "api",
    reported: true,
    contextWindow: null,
    contextUsed: null,
    models: [],
    ...extra,
  });

  it("adds the reported cost of API sessions and the estimate of those without one", () => {
    const tokens = {
      model: "claude-sonnet-5",
      input: 100_000,
      output: 10_000,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      costUsd: null,
    };
    const result = {
      usage: usage({}),
      bySession: [
        { session: 1, usage: usage({ costUsd: 1.6 }) },
        // 100k x $3 + 10k x $15 per million = 0.30 + 0.15
        { session: 2, usage: usage({ models: [tokens] }) },
        { session: 3, usage: usage({ billing: "subscription", costUsd: 9 }) },
      ],
    };
    expect(dayCost(result, table, "api")!.costUsd).toBeCloseTo(2.05, 10);
    // The third has no counts to estimate: nothing is known of the subscription.
    expect(dayCost(result, table, "subscription")).toBeNull();
  });

  it("adds the estimates of subscription sessions and counts those without a price", () => {
    const tokens = (model: string) => ({
      model,
      input: 100_000,
      output: 10_000,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      costUsd: null,
    });
    const paid = (...models: string[]) =>
      usage({ billing: "subscription", costUsd: 9, models: models.map(tokens) });
    const result = (...sessions: Usage[]) => ({
      usage: usage({}),
      bySession: sessions.map((own, index) => ({ session: index + 1, usage: own })),
    });
    const day = result(
      paid("claude-sonnet-5"),
      paid("claude-sonnet-5"),
      paid("grok-4.7-medium"),
      paid("claude-sonnet-5", "grok-4.7-medium"),
      usage({ billing: "subscription" }),
      usage({ costUsd: 1.6 }),
    );
    const spent = dayCost(day, table, "subscription")!;
    expect(spent.costUsd).toBeCloseTo(0.9, 10);
    expect(spent.unpriced).toBe(2);
    // No figure where no session has one: never "$0.00" for tokens nobody can price.
    expect(dayCost(result(paid("grok-4.7-medium")), table, "subscription")).toBeNull();
    expect(
      dayCost(result(usage({ models: [tokens("grok-4.7-medium")] })), table, "api"),
    ).toBeNull();
    // An API session that cost nothing today says so.
    expect(dayCost(result(), table, "api")).toEqual({ costUsd: 0, unpriced: 0 });
  });

  it("starts at local midnight", () => {
    const at = new Date(2026, 11, 18, 14, 8, 12).getTime();
    expect(startOfDay(at)).toBe(new Date(2026, 11, 18).getTime());
  });
});

describe("the edit of the timeline's EDITING NOW row (section 6.4)", () => {
  const PATH = "src/commands/add.ts";
  const AT = T0 + 5_000;
  // An edit as a host records it: a version and no patch. The diff comes beside the events.
  const recorded = (id: number, path = PATH) =>
    event(id, { kind: "edit", path, added: 1, removed: 1, version: 7 });
  const editing: ShownEdit = {
    event: 5,
    episode: 3,
    at: AT,
    path: PATH,
    tree: "",
    added: 1,
    removed: 1,
    version: 7,
    diff: "@@ -4,3 +4,3 @@\n a\n-b\n+c\n d\n@@ -40,1 +40,2 @@\n x\n+y\n",
    more: 0,
    deleted: false,
    revertable: true,
  };
  const working = {
    ...session,
    tree: "",
    counts: { prompts: 1, episodes: 1, commands: 0, edits: 1, failures: 0 },
    now: { activity: "edit", where: { path: PATH, adds: null } },
  } as unknown as Session;
  const detail = (over: Partial<SessionDetails> = {}): SessionDetails => ({
    session: working,
    episodes: [],
    events: [event(1, { kind: "prompt", text: "Go", via: "agent-ui" }), recorded(5)],
    decisions: [],
    steps: [],
    approvals: [],
    questions: [],
    editing,
    ...over,
  });
  const shown = (over: Partial<SessionDetails> = {}, now = AT + 1_000) =>
    detailState(detail(over), true, false, null, now);

  it("comes from the host's own field, with the lines its diff names", () => {
    expect(shown().editingNow).toEqual({ ...editing, now: true, live: true, lines: [4, 41] });
    expect("editing" in shown()).toBe(false);
  });

  it("is no row for a session without an edit, and from a host that does not send it", () => {
    expect(shown({ editing: null }).editingNow).toBeNull();
    const { editing: _, ...old } = detail();
    expect(detailState(old, true, false, null, AT).editingNow).toBeNull();
  });

  it("names no lines where the diff names no place, holds none or is not stored", () => {
    const lines = (diff: string | null) =>
      shown({ editing: { ...editing, diff } }).editingNow!.lines;
    expect(lines("-old\n+new\n")).toBeNull();
    expect(lines("")).toBeNull();
    expect(lines(null)).toBeNull();
    expect(lines("@@ -1,2 +0,0 @@\n-a\n-b\n")).toBeNull();
    expect(lines("@@ -0,0 +1 @@\n+a\n")).toEqual([1, 1]);
  });

  it("is made now while the session runs, for 10 s, until anything newer is told", () => {
    const now = (over: Partial<SessionDetails>, at = AT + 1_000) =>
      isEditedNow(detail(over), editing, at);
    expect(now({})).toBe(true);
    expect(now({}, AT + OVERLAY_NOW_MS)).toBe(true);
    expect(now({}, AT + OVERLAY_NOW_MS + 1)).toBe(false);
    // It waits on the person within its turn: the session still runs.
    const asks = { state: "pending" } as SessionDetails["approvals"][number];
    const idle = { ...working, state: "idle" } as Session;
    expect(now({ session: idle })).toBe(false);
    expect(now({ session: idle, approvals: [asks] })).toBe(true);
    for (const state of ["paused", "ended"] as const)
      expect(now({ session: { ...working, state } })).toBe(false);
    // WHERE names another file.
    const where = { ...working.now!, where: { path: "src/b.ts", adds: null } };
    expect(now({ session: { ...working, now: where } })).toBe(false);
    // A newer edit, command or prompt; a read or a reply is part of the same work.
    const and = (...more: JournalEvent[]) => ({ events: [...detail().events, ...more] });
    expect(now(and(recorded(6, "src/b.ts")))).toBe(false);
    expect(now(and(event(6, { kind: "command", command: "npm test" } as never)))).toBe(false);
    expect(now(and(event(6, { kind: "prompt", text: "Wait", via: "lemon" })))).toBe(false);
    expect(now(and(event(6, { kind: "read", paths: [PATH] })))).toBe(true);
  });

  it("keeps its lines while the session runs, also when it is no longer made now", () => {
    expect(shown({}, AT + 60_000).editingNow).toMatchObject({ now: false, live: true });
    const ended = { ...working, state: "ended" } as Session;
    expect(shown({ session: ended }).editingNow).toMatchObject({ now: false, live: false });
  });
});

describe("openSetting (section 17.3)", () => {
  const manifest = {
    contributes: { configuration: [{ properties: { "lemon.prices": {}, "lemon.language": {} } }] },
  };

  it("accepts a LEMON setting key and nothing else", () => {
    expect(windowMessage({ type: "openSetting", key: "lemon.prices" })).toEqual({
      type: "openSetting",
      key: "lemon.prices",
    });
    expect(windowMessage({ type: "openSetting", key: "editor.fontSize" })).toBeNull();
    expect(windowMessage({ type: "openSetting", key: "lemon.prices; rm" })).toBeNull();
    expect(windowMessage({ type: "openSetting" })).toBeNull();
  });

  it("opens only a setting the extension contributes", () => {
    expect(contributesSetting(manifest, "lemon.prices")).toBe(true);
    expect(contributesSetting(manifest, "lemon.unknown")).toBe(false);
    expect(
      contributesSetting(
        { contributes: { configuration: { properties: { "lemon.prices": {} } } } },
        "lemon.prices",
      ),
    ).toBe(true);
    expect(contributesSetting(null, "lemon.prices")).toBe(false);
  });
});

describe("the Runs of the session list (section 6.3)", () => {
  const row = (id: number, run: string | null, host = "local") => ({
    host,
    session: { ...session, id, run } as Session,
  });
  const seven = { number: 7, title: "CSV import dates" };

  it("are those a host told of, once per computer however many agents they have", () => {
    const rows = [row(1, null), row(2, "cr-7"), row(3, "cr-7"), row(4, "cr-7", "desktop")];
    expect(runRows(rows, new Map([["cr-7", seven]]))).toEqual([
      { host: "local", run: "cr-7", ...seven },
      { host: "desktop", run: "cr-7", ...seven },
    ]);
  });

  it("leave out a Run its host does not know, or has not told yet", () => {
    const rows = [row(1, "cr-gone"), row(2, "cr-new")];
    expect(runRows(rows, new Map([["cr-gone", null]]))).toEqual([]);
    expect(runRows([row(3, "cr-7")], new Map([["cr-7", seven]]))).toHaveLength(1);
  });
});

describe("the files of a session that edits in two worktrees", () => {
  const PATCH = "@@ -1 +1 @@\n-a\n+b\n";
  const edit = (id: number, path: string, added: number, tree?: string) =>
    event(id, {
      kind: "edit",
      path,
      added,
      removed: 0,
      version: id,
      patch: PATCH,
      ...(tree === undefined ? {} : { tree }),
    });
  const detail = (where: { path: string; tree?: string }, events: JournalEvent[]) =>
    ({
      session: { ...session, tree: "", now: { where: { adds: null, ...where } } },
      episodes: [],
      events,
      steps: [],
      approvals: [],
      questions: [],
      decisions: [],
    }) as unknown as SessionDetails;

  it("keeps the same path of two trees apart, each with its own counts and status", () => {
    const { changes } = detailState(
      detail({ path: "a.ts" }, [edit(1, "a.ts", 2), edit(2, "a.ts", 5, "../wt")]),
      true,
      false,
      knownChanges([
        {
          path: "a.ts",
          tree: "../wt",
          status: "added",
          added: 5,
          removed: 0,
          edits: [{ event: 2 }],
        },
        { path: "a.ts", tree: "", status: "modified", added: 2, removed: 0, edits: [{ event: 1 }] },
      ] as unknown as ChangeFile[]),
    );
    const own = { path: "a.ts", tree: "", added: 2, removed: 0, status: "modified" };
    const other = { path: "a.ts", tree: "../wt", added: 5, removed: 0, status: "added" };
    expect(changes).toEqual([other, own]);
  });

  it("takes the file WHERE names in its own tree for the edit under way", () => {
    // The host names the edit with its tree (host/tests/journal/trees.rs).
    const editing = { event: 2, episode: null, at: T0, path: "a.ts", tree: "../wt", diff: null };
    const shown = (where: { path: string; tree?: string }) =>
      detailState(
        { ...detail(where, [edit(2, "a.ts", 5, "../wt")]), editing } as unknown as SessionDetails,
        true,
        false,
        null,
        T0 + 1_000,
      ).editingNow;
    expect(shown({ path: "a.ts", tree: "../wt" })).toMatchObject({ tree: "../wt", now: true });
    expect(shown({ path: "a.ts" })).toMatchObject({ tree: "../wt", now: false });
  });
});
