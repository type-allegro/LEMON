// The host behind the workbench of the tests: what it answers of the made-up projects at the moment of
// a draft. `app.state` is answered in the page (../sample.ts, ../bridge.ts); everything else that Pro
// asks comes from here, worked out of the same day, so that the tree, the map, the timeline and the
// changes say the same.
import type { AppEvent, AppMethods, ChangedPath, Comparison } from "../../../shared/app.ts";
import type {
  ChangeEdit,
  ChangeFile,
  ChangeFileDetail,
  RevertPreview,
  RunFilePart,
} from "../../../shared/changes.ts";
import type { CodeRun, CodeRunAgent, CodeRunFileChange } from "../../../shared/coderun.ts";
import type { Coded, Decision } from "../../../shared/journal.ts";
import type { ApprovalRule, Usage } from "../../../shared/session.ts";
import type { Canned } from "../bridge.ts";
import { at, drafts, plain, sayIn, type Language, type Pair } from "../drafts.ts";
import {
  between,
  codeOf,
  flowFind,
  flowGraph,
  flowImpact,
  flowUses,
  type Checked,
  type Code,
} from "./code.ts";
import {
  changedOf,
  changesOf,
  dayOf,
  hasList,
  instructionOf,
  LIST,
  LONG,
  seenAt,
  tasksOf,
  type Happened,
} from "./day.ts";
import { copiesIn } from "./copies.ts";
import { countsOf, textsOf } from "./lines.ts";

/** What a draft shows: which project, when, and its name where it needs something of its own. */
export interface Shown {
  project: string;
  /** Minutes since midnight. */
  minute: number;
  view: string;
}

export interface MadeHost {
  /** Null for a method it does not know. */
  answer: (method: string, params: Record<string, unknown>) => Canned | null;
  /** More happened: the events are stored with the change `seq` of the journal. */
  add: (events: readonly AppEvent[], seq: number) => void;
}

const coded = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });
/** What the two agents say of their versions, as the card of the request has it. */
const SAYS: Pair[] = [
  ["Day first, as in the bank’s file", "은행 예시 파일처럼 일을 먼저"],
  ["Month first, as before", "예전 방식대로 월을 먼저"],
];

// ---- the answers ----------------------------------------------------------------------------

type Params = Record<string, unknown>;
/** A scope of changes, as far as the window asks for one. */
interface Scope {
  task?: string;
  run?: string;
  paths?: string[];
  since?: number;
  until?: number;
}

export function madeHost({ project, minute, view }: Shown, language: Language): MadeHost {
  const say = sayIn(language);
  const now = at(minute);
  const git = view !== "nogit" && view !== "empty";
  const day = seenAt(dayOf(project, language, view), now);
  const known = new Map(day.map(({ event }) => [event.id, event]));
  const stored = new Map<number, number>();
  const expense = project === "w-expense-cli";

  // ---- the events ---------------------------------------------------------------------------

  const events = ({ project: asked, before, after, limit = 1000, kinds }: Params) => {
    const most = Number(limit);
    const all = [...(asked === project ? known.values() : [])]
      .filter(({ kind }) => !Array.isArray(kinds) || kinds.includes(kind))
      .sort((a, b) => a.at - b.at || a.id - b.id);
    const change = ({ id }: AppEvent) => stored.get(id) ?? 1;
    if (typeof after === "number") {
      const news = all.filter((event) => change(event) > after);
      return { seq: 1, events: news.slice(0, most), more: news.length > most };
    }
    const end = typeof before === "number" ? all.findIndex(({ id }) => id === before) : all.length;
    const older = all.slice(0, Math.max(0, end));
    return { seq: 1, events: older.slice(-most), more: older.length > most };
  };

  /** The newest check of the project, not one that an agent ran in its own copy. */
  const checked = (): Checked | null => {
    const last = day.findLast(
      ({ event, run }) =>
        event.kind === "check" && event.ok !== null && (run === null || event.call === null),
    )?.event;
    if (!last) return null;
    const changed = new Map(
      day.flatMap(({ event, changed }) => changed.map(({ path }) => [path, event.at] as const)),
    );
    const failed = last.ok ? [] : ["test/totals.test.mjs"];
    return { event: last.id, began: last.at, at: last.until ?? last.at, failed, changed };
  };

  // ---- the code -----------------------------------------------------------------------------

  /** The files that are there now: what is made later is not. */
  const code = (): Code => {
    if (view === "first" || view === "empty") return codeOf("");
    const made = new Set(
      changedOf("budget").flatMap((f) => (f.status === "added" ? [f.path] : [])),
    );
    for (const { event } of day) event.created.forEach((path) => made.delete(path));
    const here = codeOf(view === "large" ? "large" : project, made);
    if (view !== "checks") return here;
    const totals = ["test/totals.test.mjs", "src/report/totals.mjs"] as const;
    return { ...here, tests: [...here.tests, totals] };
  };
  const graph = () => {
    const whole = flowGraph(code(), checked());
    if (view !== "reading" && view !== "large") return whole;
    return { ...whole, indexing: { done: 4200, total: 10300 }, totalFiles: 10300 };
  };
  const impact = (paths: readonly string[]) => {
    const found = flowImpact(code(), paths, checked());
    const files = new Set([...paths, ...found.files.map((file) => file.path)]);
    const touched = decisions().filter(({ paths }) => paths.some((one) => files.has(one)));
    return { ...found, decisions: touched.map(({ id }) => id) };
  };

  // ---- changes ------------------------------------------------------------------------------

  /** Which set of the drafts a track is. */
  const setOf = (track: string) => (track === "own" ? "mine" : track.slice(track.indexOf(":") + 1));
  const draftOf = (set: string, path: string) =>
    drafts.CHANGES[set]?.files.find((file) => file.p === path);

  /** The files of a Run, each once: who changed it in which copy, and whose version the result has. */
  function runFiles(run: string): ChangeFile[] {
    const { merge, applied } = runs().find(({ id }) => id === run) ?? {};
    const merged = merge?.state === "merged";
    const copies = copiesIn(run);
    const paths = new Set(copies.flatMap(({ files }) => files.map(({ p }) => p)));
    return [...paths].map((path) => {
      const parts = copies.flatMap(({ letter, tool, files }, place): RunFilePart[] => {
        const file = files.find(({ p }) => p === path);
        if (!file) return [];
        const { status, added, removed } = countsOf(file);
        const taken = !merged ? "pending" : place === 0 ? "whole" : "none";
        return [{ agent: letter, tool, status: status as "added", added, removed, taken }];
      });
      const { status, added, removed } = parts[0]!;
      // Once it was applied the edits are those of the files it wrote into the project.
      const edits = day
        .filter((one) => one.run === run && (applied ? one.changed.length > 0 : isEdit(one)))
        .toReversed();
      const by = merged ? parts[0]!.agent : null;
      return {
        ...fileOf({ path, status, added, removed }, edits),
        run: { merged, by, parts },
      };
    });
  }
  const isEdit = ({ event }: Happened) => event.kind === "edit";

  /** The changed files of a scope, each with its edits, the newest first. */
  function changedFiles({ task, run, paths, since = 0, until = now }: Scope): ChangeFile[] {
    if (run !== undefined) return runFiles(run);
    const files = new Map<string, { sum: ChangedPath; edits: Happened[] }>();
    for (const one of day) {
      const { event, track, changed } = one;
      if (event.at < since || event.at > until) continue;
      if (task !== undefined && track !== task) continue;
      for (const file of changed) {
        if (paths && !paths.includes(file.path)) continue;
        const before = files.get(file.path);
        files.set(file.path, {
          sum: {
            ...file,
            status: before?.sum.status ?? file.status,
            added: file.added + (before?.sum.added ?? 0),
            removed: file.removed + (before?.sum.removed ?? 0),
          },
          edits: [one, ...(before?.edits ?? [])],
        });
      }
    }
    return [...files.values()].map(({ sum, edits }) => fileOf(sum, edits));
  }

  function fileOf(sum: ChangedPath, edits: Happened[]): ChangeFile {
    const last = checked();
    const state = !last ? "none" : edits[0]!.event.at > last.at ? "stale" : "passed";
    const texts = {
      none: "Not checked",
      stale: "Not checked since edit",
      passed: "Passed",
    };
    const text = coded(`flow.change.verification.${state}`, {}, texts[state]);
    return {
      ...sum,
      tree: "",
      base: null,
      head: null,
      edits: edits.map((edit) => editOf(edit, sum.path)),
      verification: { then: state, now: state, text },
      confidence: exact,
      revertable: true,
    };
  }
  const exact = { level: "exact" as const, percent: null, reason: coded("", {}, "") };

  function editOf({ event, track, changed }: Happened, path: string): ChangeEdit {
    const set = setOf(track);
    const why = draftOf(set, path)?.why;
    const lines = changed.find((file) => file.path === path);
    const task = set in drafts.TASKS;
    return {
      event: event.id,
      at: event.at,
      actor: event.actor,
      tool: event.actor,
      session: 1,
      episode: event.prompt,
      number: event.prompt,
      step: why
        ? { id: event.id, kind: "progress", text: plain(say(why)), provenance: "claim" }
        : null,
      instruction: task ? instructionOf(set, language) : null,
      asked: event.prompt,
      via: null,
      confidence: exact,
      added: lines?.added ?? 0,
      removed: lines?.removed ?? 0,
      version: event.id,
      revertable: true,
    };
  }

  /** A file of a Run with the text of the base, of the result and of each copy. */
  function runFile(run: string, path: string): ChangeFileDetail | null {
    const file = runFiles(run).find((one) => one.path === path);
    if (!file?.run) return null;
    const textOf = (letter: string) => {
      const copy = copiesIn(run).find((one) => one.letter === letter);
      return textsOf(copy!.files.find(({ p }) => p === path)!);
    };
    const parts = file.run.parts.map((part) => ({ ...part, headText: textOf(part.agent)[1] }));
    const [baseText] = textOf(parts[0]!.agent);
    const headText = file.run.merged || parts.length === 1 ? parts[0]!.headText : null;
    return { ...file, run: { ...file.run, parts }, baseText, headText, checks: [] };
  }

  function changedFile(scope: Scope, path: string): ChangeFileDetail | null {
    if (scope.run !== undefined) return runFile(scope.run, path);
    const file = changedFiles({ ...scope, ...(!scope.task && { paths: [path] }) }).find(
      (one) => one.path === path,
    );
    if (!file) return null;
    const newest = day.find(({ event }) => event.id === file.edits[0]?.event);
    const draft = draftOf(setOf(newest?.track ?? ""), path);
    const [baseText, headText] = draft ? textsOf(draft) : ["", ""];
    const last = checked();
    const passed = last && file.edits[0]!.at <= last.at ? known.get(last.event)?.tests : null;
    const checks = passed ? [{ command: "npm test", ...passed }] : [];
    return { ...file, baseText, headText, checks };
  }

  /** The lines the changes gave a file. */
  function linesOf(scope: Scope, path: string): string[] {
    const { baseText, headText } = changedFile(scope, path) ?? {};
    const before = new Set((baseText ?? "").split("\n"));
    return (headText ?? "").split("\n").filter((line) => !before.has(line));
  }

  const undone = (target: RevertPreview["target"]): RevertPreview => {
    const scope = "scope" in target ? ((target.scope ?? {}) as Scope) : {};
    const run = "run" in target && target.run !== undefined ? { run: target.run } : {};
    const only = "paths" in target ? target.paths : "path" in target ? [target.path] : null;
    const all = changedFiles({ ...scope, ...run });
    const files = all.filter(({ path }) => !only || only.includes(path));
    const newest = day.find(({ event }) => event.id === files[0]?.edits[0]?.event);
    const [copy] = copiesIn(run.run ?? "");
    const draft = (path: string) =>
      copy ? copy.files.find(({ p }) => p === path) : draftOf(setOf(newest!.track), path);
    return {
      id: "undo-1",
      digest: "d-1",
      target,
      title: coded("", {}, say(drafts.TASKS[setOf(newest?.track ?? "")]?.title ?? ["", ""])),
      ok: true,
      refusal: null,
      pause: null,
      files: files.map(({ path, status }) => {
        const [base, head] = textsOf(draft(path)!);
        return {
          path,
          tree: "",
          action: status === "added" ? "delete" : "restore",
          why: coded("", {}, ""),
          current: { sha256: "1".repeat(64), text: head },
          result: { text: base },
          conflict: null,
        };
      }),
      also: [],
      ways: [],
    };
  };

  // ---- decisions, rules, tokens -------------------------------------------------------------

  const DECEMBER = 24 * 60;
  function decisions(): Decision[] {
    const make = (
      ...[id, key, status, actor, made, confirmed]: [
        id: number,
        key: string,
        status: Decision["status"],
        actor: Decision["actor"],
        made: number,
        confirmed: number | null,
      ]
    ): Decision => {
      const draft = drafts.DECISIONS[key]!;
      const text = view === "long" && key === "month" ? LONG.decision : draft.text;
      return {
        ...{ id, number: id, workspace: project, key, value: plain(say(text)), status },
        ...{ actor, session: actor === "person" ? null : 1, episode: null },
        event:
          day.find(({ event }) => event.kind === "decision" && event.at === at(made))?.event.id ??
          null,
        rationale: draft.says ? plain(say(draft.says)) : null,
        paths: draft.used.split(", "),
        ...{ supersedes: null, replacedBy: null, created: at(made) },
        ...{ confirmed: confirmed === null ? null : at(confirmed), seq: 1 },
      };
    };
    const all = expense
      ? [
          make(1, "cents", "decided", "person", 600 - 22 * DECEMBER, null),
          make(2, "columns", "confirmed", "claude-code", 640 - 13 * DECEMBER, 650 - 13 * DECEMBER),
          make(3, "rows", "assumption", "codex", 851, null),
          make(4, "month", "assumption", "claude-code", 861, null),
        ]
      : project === "w-shop-web"
        ? SHOP_ASSUMED.map(([text, path], i) => ({
            ...make(i + 1, "rows", "assumption", "claude-code", 700 + 20 * i, null),
            ...{ key: `assumed ${i + 1}`, value: say(text), rationale: null, paths: [path] },
          }))
        : [];
    return all.filter(({ created }) => created <= now).sort((a, b) => b.created - a.created);
  }

  const rule = (
    id: string,
    agent: ApprovalRule["agent"],
    toolName: string,
    match: ApprovalRule["match"],
  ): ApprovalRule => ({
    ...{ id, workspace: project, agent, toolName, match, session: null, risk: [] },
    ...{ created: at(-16 * DECEMBER), seq: 1 },
  });
  const rules = () => [
    rule("rule-1", "*", "Read", { readOnly: true }),
    rule("rule-2", "*", "Edit", { pathGlob: "**" }),
    rule("rule-3", "*", "Bash", { commandPrefix: ["npm", "test"] }),
    rule("rule-4", "codex", "Bash", { commandPrefix: ["npm", "run", "bench"] }),
  ];

  const used = (end: number): Usage => {
    const total =
      view === "empty" || end <= at(828)
        ? 0
        : !expense
          ? 1_200_000
          : end < at(864)
            ? 460_000
            : 830_000;
    const part = (share: number) => Math.round(total * share);
    return {
      ...{ input: part(0.12), output: part(0.03), cacheRead: part(0.8), cacheWrite: part(0.05) },
      ...{ reasoning: 0, total, costUsd: null, billing: "subscription", reported: total > 0 },
      ...{ contextWindow: null, contextUsed: null, models: [] },
    };
  };

  // ---- work in copies -----------------------------------------------------------------------

  const runs = (): CodeRun[] => {
    if (!expense) return [];
    const over = minute > 873;
    const blocked = minute < 872;
    const files = drafts.CHANGES.csv?.files.map(({ p }) => p) ?? [];
    const csv = runOf(
      "run-csv",
      4,
      drafts.TASKS.csv?.title ?? ["", ""],
      instructionOf("csv", language),
      {
        createdAt: at(832),
        agents: [
          agentOf("a", "codex", "csv-codex", 1),
          agentOf("b", "claude-code", "csv-claude", 2),
        ],
        state: over ? "approved" : blocked ? "blocked" : "verified",
        stage: over ? "apply" : blocked ? "merge" : "approve",
        block: blocked ? "mergeConflict" : null,
        merge: {
          ...{ state: blocked ? "conflict" : "merged", commit: blocked ? null : "7d02f4a" },
          ...{ files: files.length, merged: files, error: null, changes: applied() },
          conflicts: [
            {
              path: "src/io/csv.mjs",
              lines: [40, 42],
              agents: ["a", "b"],
              choice: blocked ? null : { agent: "a" },
              sides: drafts.SIDES.map(({ code: text }, i) => ({
                agent: "ab"[i]!,
                lines: text.split("\n"),
              })),
              resolved: !blocked,
              by: blocked ? null : "a",
            },
          ],
        },
        verification: blocked
          ? null
          : {
              ...{ passed: true, command: "npm test", exitCode: 0, output: "" },
              ...{ at: at(873), testsPassed: 53, testsFailed: 0 },
            },
        applied: over ? { files, at: at(873.1), change: "apply-1", episode: 1 } : null,
      },
    );
    const totals = runOf(
      ...(["run-totals", 3, drafts.TASKS.totals?.title ?? ["", ""]] as const),
      instructionOf("totals", language),
      {
        createdAt: at(700),
        agents: [agentOf("a", "codex", "category-totals-codex", 3)],
        ...{ state: "cancelled", stage: "work" },
      },
    );
    const hasFailed = view === "failed";
    const lister = agentOf("a", "claude-code", "list-by-month", hasFailed ? 3 : 1);
    if (hasFailed)
      Object.assign(lister, {
        state: "failed",
        failure: {
          code: "run.attempt.sessionFailed",
          args: { tool: "Claude Code", number: 3 },
          text: "Claude Code's work ended with an error on attempt 3.",
        },
      });
    const list = runOf("run-list", 5, LIST.title, say(LIST.asked), {
      createdAt: at(870),
      agents: [lister],
      ...(hasFailed && { state: "blocked", block: "taskFailed" }),
    });
    return [...(hasList(view) ? [list] : []), ...(minute >= 832 ? [csv] : []), totals];
  };
  const applied = (): CodeRunFileChange[] =>
    changedOf("csv").map((file) => ({ ...file, status: file.status as "added" | "modified" }));

  function agentOf(
    letter: string,
    tool: CodeRunAgent["tool"],
    branch: string,
    attempt: number,
  ): CodeRunAgent {
    return {
      ...{ id: letter, letter, tool, model: null, extra: null },
      ...{ worktree: `/home/person/.local/share/lemonade/copies/${branch}` },
      ...{ branch: `lemonade/${branch}`, state: "done", attempt, attempts: 3, session: 1 },
      ...{ result: null, verify: null, failure: null },
    };
  }
  function runOf(
    id: string,
    number: number,
    title: Pair,
    task: string,
    change: Partial<CodeRun> & Pick<CodeRun, "createdAt" | "agents">,
  ): CodeRun {
    return {
      ...{ id, number, workspace: project, title: say(title), task },
      base: { head: "4c19e0b", commit: "4c19e0b", dirty: false, digest: "d-0", branch: "main" },
      ...{ verify: "npm test", state: "running", stage: "work", block: null },
      ...{ hold: false, interrupted: false, verification: null, disposition: null, applied: null },
      merge: {
        ...{ state: "pending", commit: null, files: 0, merged: [], error: null, changes: [] },
        conflicts: [],
      },
      ...{ successor: null, notice: null, confirmedAt: null, stale: false, stalePaths: [] },
      ...{ updatedAt: now, seq: 1, lastEvent: 1 },
      ...change,
    };
  }

  const compared = (): Comparison => {
    const ok = (text: string) => ({ text, ok: true });
    const version = (i: number) => {
      const { code: text } = drafts.SIDES[i]!;
      return {
        agent: "ab"[i]!,
        tools: [i === 0 ? ("codex" as const) : ("claude-code" as const)],
        says: say(SAYS[i]!),
        places: [
          {
            start: 40,
            lines: [
              "export function parseDate(text) {",
              ...text.split("\n").map((l) => `  ${l}`),
              "}",
            ],
          },
        ],
        checks: { passed: 53, total: 53 },
        assumed: i === 0 ? [say(["skips rows with no amount", "금액이 없는 행은 건너뜀"])] : [],
        attempts: i + 1,
        took: (i === 0 ? 31 : 36) * 60_000,
      };
    };
    return {
      ...{ run: "run-csv", path: "src/io/csv.mjs", symbol: "parseDate()" },
      files: [{ path: "src/io/csv.mjs", taken: null }],
      base: {
        places: [
          {
            start: 40,
            lines: ["export function parseDate(text) {", "  return new Date(text);", "}"],
          },
        ],
        checks: { passed: 52, total: 52 },
      },
      sides: [version(0), version(1)],
      examples: [
        {
          input: "03/04/2026",
          base: ok("2026-03-03"),
          sides: [ok("2026-04-03"), ok("2026-03-04")],
        },
        {
          input: "12/05/2026",
          base: ok("2026-12-04"),
          sides: [ok("2026-05-12"), ok("2026-12-05")],
        },
        {
          input: "25/12/2025",
          base: { text: "RangeError: Invalid time value", ok: false },
          sides: [ok("2025-12-25"), ok("2025-12-25")],
        },
      ],
    };
  };

  // ---- all together -------------------------------------------------------------------------

  const testsOf = (path: string) => flowImpact(code(), [path], checked()).tests.map((t) => t.path);
  const failures = (path: string): AppMethods["check.failed"]["result"] => {
    const last = checked();
    const failed = last?.failed.filter((test) => testsOf(path).includes(test)) ?? [];
    if (!last || failed.length === 0) return null;
    const title = say(["Totals of March", "3월 합계"]);
    const lines = ["expected  1240", "received  1190"];
    return { event: last.event, at: last.at, tests: [{ path: failed[0]!, title, lines }] };
  };

  const answers: Record<string, (params: Params) => unknown> = {
    "app.events": events,
    "app.changes": ({ project: asked, since, until }) =>
      changesOf(
        asked === project ? day : [],
        typeof until === "number" ? until : now,
        typeof since === "number" ? since : 0,
      ),
    "app.words": ({ project: asked, events: ids }) => ({
      words: (asked === project && Array.isArray(ids) ? ids : []).flatMap((id) => {
        const words = day.find(({ event }) => event.id === id)?.words ?? null;
        return words === null ? [] : [{ event: Number(id), text: words }];
      }),
    }),
    "app.compare": compared,
    "approval.rules": () => ({ rules: rules() }),
    "changes.list": ({ scope }) => {
      const files = changedFiles(scope as Scope);
      const sum = (of: "added" | "removed") => files.reduce((all, file) => all + file[of], 0);
      const totals = { files: files.length, added: sum("added"), removed: sum("removed") };
      return { files, groups: [], totals };
    },
    "changes.file": ({ scope, path }) => changedFile(scope as Scope, String(path)),
    "check.command": ({ path }) => {
      if (typeof path !== "string") return { command: "npm test", whole: true };
      const tests = testsOf(path);
      return tests.length > 0
        ? { command: `npm test -- ${tests.join(" ")}`, whole: false }
        : { command: "npm test", whole: true };
    },
    "check.failed": ({ path }) => failures(String(path)),
    "coderun.list": () => ({ runs: runs() }),
    "coderun.preview": () => ({ files: applied(), digest: "d-1" }),
    "coderun.ready": () =>
      git
        ? { ready: true }
        : {
            ready: false,
            refused: coded(
              "run.refused.notARepository",
              {},
              "This folder is not a git repository.",
            ),
          },
    // What `Make a repository here` shows in the window of a new task (docs/inside.md section 7).
    "git.look": () => ({
      repository: "none",
      files: 14,
      bytes: 52_000,
      most: 50_000,
      folders: [],
      secrets: [],
      name: "One",
      email: "one@example.com",
    }),
    "coderun.show": ({ run }) => runs().find(({ id }) => id === run) ?? null,
    "flow.find": ({ query, limit }) => ({
      matches: flowFind(code(), String(query)).slice(0, Number(limit ?? 50)),
    }),
    "flow.graph": graph,
    "flow.impact": ({ paths }) => impact(paths as string[]),
    "flow.status": () => {
      const { revision, indexing, totalFiles } = graph();
      return { revision, files: code().files.length, totalFiles, generated: now, indexing };
    },
    "flow.uses": ({ paths, scope }) => {
      const uses = flowUses(code(), paths as string[]);
      return {
        revision: 1,
        uses: scope ? between(uses, (path) => linesOf(scope as Scope, path)) : uses,
      };
    },
    "journal.decisions": () => ({ decisions: decisions() }),
    "revert.preview": ({ target }) => undone(target as RevertPreview["target"]),
    "usage.show": ({ until }) => ({
      usage: used(typeof until === "number" ? until : now),
      bySession: [],
    }),
  };

  return {
    answer(method, params) {
      const answer = answers[method];
      if (!answer) return null;
      const result = view === "long" ? longer(answer(shorter(params))) : answer(params);
      return result === null && method !== "check.command" && method !== "check.failed"
        ? { error: { message: "There is no such thing." } }
        : { result };
    },
    add(more, seq) {
      for (const event of more) {
        known.set(event.id, event);
        stored.set(event.id, seq);
      }
    },
  };
}

/** A folder and a file that have a long name in the draft `long` and another one everywhere else. */
const RENAMED: [usual: string, long: string][] = [
  ["src/commands", `src/${LONG.folder}`],
  ["/report.mjs", `/${LONG.file}`],
];
/** Whatever the page asks for and is told, each name is replaced by the other one. */
const renamed =
  (from: 0 | 1) =>
  <T>(value: T): T => {
    const to = from === 0 ? 1 : 0;
    const text = RENAMED.reduce(
      (all, names) => all.replaceAll(names[from], names[to]),
      JSON.stringify(value),
    );
    return JSON.parse(text) as T;
  };
const [longer, shorter] = [renamed(0), renamed(1)];

/** What agents assumed in the large project, one in each of five files. */
const SHOP_ASSUMED: [text: Pair, path: string][] = [
  [
    ["A refund goes back to the card it came from.", "환불은 결제한 카드로 돌려준다."],
    "src/payments/refunds/refund.ts",
  ],
  [
    ["A parcel that is one day late is no delay.", "하루 늦은 배송은 지연으로 보지 않는다."],
    "src/orders/shipping/tracking.ts",
  ],
  [
    ["A person stays signed in for 30 days.", "로그인은 30일 동안 유지한다."],
    "src/members/sign-in/session.ts",
  ],
  [
    ["One coupon for each order.", "주문마다 쿠폰은 하나만 쓴다."],
    "src/payments/coupons/coupon.ts",
  ],
  [["Sold out means none in any store.", "모든 매장에 없으면 품절이다."], "src/catalog/stock/a.ts"],
];

/** The number of tasks that go on, for the tests of the status bar. */
export const runningAt = (project: string, language: Language, view: string, minute: number) =>
  tasksOf(project, language, view).filter(
    ({ began, ended }) => began <= minute && (ended === null || ended > minute),
  ).length;
