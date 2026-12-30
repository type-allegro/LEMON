// A paired computer in the story of the reference (docs/inside.md section 9.3): `nas` has the same
// repository in a folder of its own. A conversation there changed two files, and it worked on a step
// that this computer worked on too. What its host answers is written with the IDs of that host.
import { createHash } from "node:crypto";
import type { AppEvent, AppRequest, ChangeSet } from "../../../shared/app.ts";
import type { ChangeFile, ChangeFileDetail, RevertPreview } from "../../../shared/changes.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import { call, computer, project } from "../../../ui/state/testing.ts";
import type { Canned } from "../bridge.ts";
import { at } from "../drafts.ts";
import type { FarSample, Sample } from "../sample.ts";
import type { Language } from "../sample.ts";
import { branchesOf, statusOf } from "../story/git.ts";
import { storyOf } from "../story/host.ts";

/** The project of the story here, and the one of the same repository on the paired computer. */
export const HERE = "w-expense-cli";
export const THERE = "w-nas-expense";
export const NAS = computer("nas", 1);
/** How the window names the project there. */
export const KEY = `${THERE}@${NAS.ref}`;
const REPO = "4c19e0b".padEnd(40, "0");
/** A name no row, no head and no button has room for. */
export const LONG_NAME =
  "build-server-in-the-room-behind-the-kitchen-of-the-second-floor.example.lan";

/** A time of the day of the story: `14:26`. */
export const clock = (time: string): number => {
  const [hours, minutes] = time.split(":").map(Number);
  return at(hours! * 60 + minutes!);
};
export const dayOf = (time: number): number => new Date(time).setHours(0, 0, 0, 0);
const said = (text: string) => ({ code: "", args: {}, text });

// ---- what was changed there ----------------------------------------------------------------------

export const TALK = "codex/importer";
export const TITLE = "Read the bank file";
export const STEP = "step:s2";
export const IMPORT = "src/import.mjs";
const IMPORT_TEST = "test/import.test.mjs";
export const STORE = "src/io/store.mjs";

/** Each file there: before its change, and as it stands now. */
export const TEXTS: Record<string, { before: string; after: string }> = {
  [IMPORT]: {
    before: 'import { readFile } from "node:fs/promises";\n\nexport const read = readFile;\n',
    after: [
      'import { readFile } from "node:fs/promises";',
      "",
      "// The bank writes one row for each payment.",
      "export async function read(path) {",
      '  const text = await readFile(path, "utf8");',
      '  return text.trim().split("\\n");',
      "}",
      "",
    ].join("\n"),
  },
  [IMPORT_TEST]: {
    before: 'import test from "node:test";\n',
    after: 'import test from "node:test";\n\ntest("reads each row", () => {});\n',
  },
  [STORE]: {
    before: 'export const months = new Map();\nexport const first = "2026-01";\n',
    after: 'export const months = new Map();\nexport const first = "2025-12";\n',
  },
};

const SETS = [
  { task: `call:${TALK}`, when: "14:12", paths: [IMPORT, IMPORT_TEST], event: 11 },
  { task: STEP, when: "14:26", paths: [STORE], event: 12 },
] as const;

/** Lines only in the one, and only in the other: enough for texts this short. */
function counts(path: string): { added: number; removed: number } {
  const { before, after } = TEXTS[path]!;
  const [old, now] = [before, after].map((text) => text.split("\n"));
  return {
    added: now!.filter((line) => !old!.includes(line)).length,
    removed: old!.filter((line) => !now!.includes(line)).length,
  };
}
export const setOf = (task: string): ChangeSet => {
  const { when, paths } = SETS.find((one) => one.task === task)!;
  return {
    ...{ task, run: null, at: clock(when), agents: ["codex"], reverted: false },
    files: paths.map((path) => ({ path, status: "modified", ...counts(path) })),
  };
};
const fileOf = (path: string, when: string, event: number): ChangeFile => ({
  ...{ path, status: "modified", ...counts(path), tree: "", base: null, head: null },
  edits: [
    {
      ...{ event, at: clock(when), actor: "codex", tool: "codex", session: 1, episode: null },
      ...{ number: null, step: null, instruction: null, asked: null, via: null },
      confidence: { level: "exact", percent: null, reason: said("") },
      ...{ ...counts(path), version: event, revertable: true },
    },
  ],
  verification: { then: "none", now: "none", text: said("Not checked") },
  confidence: { level: "exact", percent: null, reason: said("") },
  revertable: true,
});
const eventOf = (id: number, when: string, change: Partial<AppEvent>): AppEvent => ({
  ...{ id, at: clock(when), until: clock(when), call: TALK, actor: "codex", subagent: null },
  ...{ kind: "edit", ok: null, text: said(""), files: [], created: [], deleted: [], lines: null },
  ...{ tests: null, step: null, prompt: null },
  ...change,
});

/** What the undo of these files does. `id` names the preview, which its press names again. */
export const undoOf = (paths: readonly string[], change: Partial<RevertPreview> = {}) =>
  ({
    result: {
      ...{ id: "undo-nas", digest: "d-nas", target: { kind: "files" }, title: said("") },
      ...{ ok: true, refusal: null, pause: null, also: [], ways: [] },
      files: paths.map((path) => ({
        ...{ path, tree: "", action: "restore", why: said(""), conflict: null },
        current: { sha256: "1".repeat(64), text: TEXTS[path]!.after },
        result: { text: TEXTS[path]!.before },
      })),
      ...change,
    },
  }) satisfies Canned;

export const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");
export const fileAsk = (path: string) =>
  `journal.file ${JSON.stringify({ workspace: THERE, path })}` as const;
export const onDisk = (path: string, text: string): Canned => ({
  result: { path, tree: "", text, hash: hashOf(text), size: Buffer.byteLength(text) },
});

/** The answers of the host there. `until`: the moments that are looked at, besides now. */
function answersThere(now: number): Record<string, Canned> {
  const since = dayOf(now);
  const answers: Record<string, Canned> = {
    "app.changes": {
      result: { sets: SETS.map(({ task }) => setOf(task)).toReversed(), files: [] },
    },
    "app.events": {
      result: {
        ...{ seq: 7, more: false },
        events: [
          eventOf(11, "14:12", { files: [IMPORT, IMPORT_TEST] }),
          eventOf(13, "14:20", { kind: "check", ok: true, tests: { passed: 7, total: 7 } }),
          eventOf(12, "14:26", { files: [STORE], step: "s2" }),
        ],
      },
    },
    "revert.apply": {
      result: { revert: "r-nas", files: [...SETS[0].paths], session: 1, episode: 81 },
    },
    // All that is committed there is pushed, and no branch has anything new.
    "git.status": { result: statusOf() },
    "git.branches": { result: branchesOf() },
  };
  // Nothing of what was changed there is committed. Git is asked about the files of one set.
  for (const { paths } of SETS)
    answers[`git.status ${JSON.stringify({ project: THERE, files: paths })}`] = {
      result: statusOf({ files: paths.map((path) => ({ path, status: "modified" })) }),
    };
  // At 14:20 the change of the step was still to come.
  const first = clock("14:12");
  answers[`app.changes ${JSON.stringify({ project: THERE, since, until: first })}`] = {
    result: { sets: [setOf(SETS[0].task)], files: [] },
  };
  for (const { task, when, paths, event } of SETS)
    for (const span of [{ since }, { since, until: first }]) {
      const scope = { task, ...span };
      const files = paths.map((path) => fileOf(path, when, event));
      const sum = (of: "added" | "removed") => files.reduce((all, file) => all + file[of], 0);
      const totals = { files: files.length, added: sum("added"), removed: sum("removed") };
      const asked = { workspace: THERE, scope };
      answers[`changes.list ${JSON.stringify(asked)}`] = { result: { files, groups: [], totals } };
      for (const file of files)
        answers[`changes.file ${JSON.stringify({ ...asked, path: file.path })}`] = {
          result: {
            ...{ ...file, checks: [] },
            ...{ baseText: TEXTS[file.path]!.before, headText: TEXTS[file.path]!.after },
          } satisfies ChangeFileDetail,
        };
      const target = { kind: "files", scope, paths, tree: "" };
      answers[`revert.preview ${JSON.stringify({ workspace: THERE, target })}`] = undoOf(paths);
    }
  for (const [path, { after }] of Object.entries(TEXTS))
    answers[fileAsk(path)] = onDisk(path, after);
  return answers;
}

// ---- two answers there ---------------------------------------------------------------------------

/** The request of the story for two answers, as the host there has it, and its key here. */
export const RUN = "run-csv";
const REQUEST = `${RUN}:src/io/csv.mjs`;
export const REQUEST_KEY = `${REQUEST}@${NAS.ref}`;

/** Moves the two answers of the story to the paired computer: this one does not know them any more. */
function moveTwo(sample: Sample, there: FarSample, language: Language): void {
  const { requests } = sample.state;
  const own = requests.find(({ kind }) => kind === "conflict")!;
  sample.state.requests = requests.filter((one) => one !== own);
  there.state.requests = [{ ...own, project: THERE } satisfies AppRequest];
  const { host } = storyOf("pro-two", language);
  const ask = (method: string, params: object) =>
    structuredClone((host.answer(method, { ...params }) as { result: unknown }).result);
  const { path } = own.detail as { path: string };
  const { runs } = ask("coderun.list", { workspace: HERE }) as { runs: CodeRun[] };
  const work = runs.find(({ id }) => id === RUN)!;
  Object.assign(there.answers, {
    "app.compare": { result: ask("app.compare", { run: RUN, path }) },
    "coderun.list": { result: { runs: [{ ...work, workspace: THERE }] } },
    [`changes.file ${JSON.stringify({ workspace: THERE, scope: { run: RUN }, path })}`]: {
      result: ask("changes.file", { workspace: HERE, scope: { run: RUN }, path }),
    },
    "coderun.resolve": { result: { ...work, workspace: THERE } },
  } satisfies Record<string, Canned>);
}

// ---- all together --------------------------------------------------------------------------------

export interface FarOptions {
  language?: Language;
  /** The computer has this name. */
  name?: string;
  /** The two answers of the story are there. */
  two?: boolean;
  /** Changes what is there before the page starts. */
  there?: (paired: FarSample) => void;
}

/** Pairs this computer with one that has its repository. */
export function pair(sample: Sample, { language = "en", name, two, there }: FarOptions = {}): void {
  const own = sample.state.projects.find(({ id }) => id === HERE)!;
  own.repo = REPO;
  const paired: FarSample = {
    computer: { ...NAS, seen: sample.now, ...(name !== undefined && { name }) },
    state: {
      seq: 7,
      projects: [project(THERE, { name: own.name, repo: REPO, root: "/srv/expense-cli" })],
      calls: [
        call(TALK, {
          ...{ project: THERE, session: 1, title: TITLE, conversation: "importer" },
          ...{ called: clock("14:02"), state: "idle" },
        }),
      ],
      ...{ requests: [], running: 0, runs: 1, records: null },
    },
    plans: { [THERE]: null },
    answers: answersThere(sample.now),
    // Nothing is said here of what was done there but what the answers above have.
    events: { [THERE]: [] },
    ...{ stored: {}, words: {}, outputs: {}, has: [] },
  };
  if (two) moveTwo(sample, paired, language);
  there?.(paired);
  const self = { computer: "h-00000000000000ff", name: "laptop" };
  sample.far = { self, computers: [paired] };
}
