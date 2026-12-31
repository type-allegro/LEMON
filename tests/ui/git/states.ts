// Every way a part of git can stand, for the tests and for the pictures. What comes with a press has it
// in `act`. The names of files, branches and commands are made up.
import type { Locator, Page } from "playwright";
import type {
  Branch,
  Branches,
  BranchPreview,
  Call,
  ChangedPath,
  CheckCommand,
  GitFile,
  GitLook,
  GitStatus,
  GitTarget,
} from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { Language } from "../sample.ts";
import { time } from "../story/engine.ts";
import type { Place } from "./host.ts";
import type { Piece } from "./main.tsx";

interface State {
  status?: Partial<GitStatus>;
  look?: Partial<GitLook>;
  next?: Place["next"];
  meanwhile?: GitFile[];
  checks?: CheckCommand;
  branches?: Partial<Branches>;
  fetch?: Partial<Place["fetch"]>;
  previews?: Place["previews"];
  pull?: Place["pull"];
  runs?: Place["runs"];
  /** The conversations that work on a branch. */
  calls?: Pick<Call, "id" | "title" | "state">[];
  files?: readonly string[];
  title?: Record<Language, string>;
  /** Presses what brings the part there. */
  act?: (part: Locator) => Promise<unknown>;
}

const coded = (code: string, text: string, args: Coded["args"] = {}): Coded => ({
  code,
  args,
  text,
});
const HOOK = [
  "> lint-staged",
  "src/report/month.ts",
  "  14:7  error  'zone' is assigned a value but never used  no-unused-vars",
  "",
  "1 problem (1 error, 0 warnings)",
].join("\n");
const DENIED = [
  "remote: error: GH006: Protected branch update failed for refs/heads/main.",
  "To example.com:team/expense-cli.git",
  " ! [remote rejected] main -> main (protected branch hook declined)",
].join("\n");
export const REFUSED = {
  hook: coded("git.refused.hook", "A hook stopped the commit.", { lines: HOOK }),
  merging: coded("git.refused.merging", "A merge is not finished in this folder."),
  noRepository: coded("git.refused.noRepository", "This folder is not a git repository yet."),
  noRemote: coded("git.refused.noRemote", "This repository has no remote."),
  several: coded("git.refused.severalRemotes", "There are several remotes.", {
    branch: "main",
    remotes: "origin, upstream",
  }),
  ahead: coded("git.refused.remoteAhead", "The remote has other commits.", {
    remote: "origin",
    branch: "main",
  }),
  denied: coded("git.refused.remoteDenied", "The remote did not accept the push.", {
    remote: "origin",
    lines: DENIED,
  }),
  noGit: coded("git.refused.noGit", "LEMON found no git on this computer."),
  hasCommit: coded("git.refused.hasCommit", "This folder is a repository with a commit already."),
  initFailed: coded("git.refused.initFailed", "git could not make the repository.", {
    lines: "fatal: cannot mkdir .git: Permission denied",
  }),
  detached: coded("git.refused.detached", "No branch is checked out in this folder."),
  unreachable: coded("git.refused.unreachable", "The remote cannot be reached.", {
    remote: "origin",
    lines:
      "fatal: unable to access 'https://example.com/team/expense-cli.git/': Could not resolve host",
  }),
  changed: coded("branch.refused.changed", "These files are not committed.", {
    paths: "src/report/month.ts, README.md",
  }),
  mergeHook: coded("branch.refused.hook", "A hook stopped the merge.", { lines: HOOK }),
  conflicts: coded("branch.refused.conflicts", "The two conflict.", {
    ...{ branch: "origin/main", into: "main", paths: "src/report/month.ts, src/report/zone.ts" },
  }),
  command: coded(
    "check.refused.command",
    "Give the check command on one line, at most 2,000 characters.",
  ),
};

export const FILES: GitFile[] = [
  { path: "src/report/month.ts", status: "modified" },
  { path: "src/report/zone.ts", status: "added" },
  { path: "src/old-dates.ts", status: "deleted" },
];
const LONG_BRANCH = "feature/reports-share-one-way-to-cut-a-month-in-every-time-zone";
const LONG_FILES: GitFile[] = [
  {
    path: "packages/reports/src/components/monthly-summary/__fixtures__/expenses-over-the-turn-of-the-year.json",
    status: "added",
  },
  { path: "README.md", status: "conflict" },
];
const MANY: GitFile[] = Array.from({ length: 130 }, (_, i) => ({
  path: `src/generated/part-${String(i + 1).padStart(3, "0")}.ts`,
  status: "added",
}));
const TITLE = { en: "Cut months in one time zone", ko: "한 시간대에서 달 나누기" };
const LONG_TITLE = {
  en: "Cut months in one time zone\n\nThe three commands read a date with the clock of the computer, so the first hours of a month fell into the one before.\n\n- add keeps the day as it was typed\n- list and report share one function\n- The tests have fixed dates\n- The readme names the zone",
  ko: "한 시간대에서 달 나누기\n\n명령 세 개가 컴퓨터의 시계로 날짜를 읽어서 매달 첫 몇 시간이 앞 달에 들어갔습니다.\n\n- add는 입력한 날짜를 그대로 둡니다\n- list와 report는 함수 하나를 함께 씁니다\n- 검사에는 고정된 날짜를 씁니다\n- readme에 시간대를 적었습니다",
};
const target = (change: Partial<GitTarget> = {}): GitTarget => ({
  ...{ remote: "origin", branch: "main", follows: true, ahead: 2, behind: 0 },
  ...change,
});
const nobody = { name: null, email: null };
const nowhere = (push: Coded) => ({ target: null, refused: { commit: null, push } });
const stopped = (commit: Coded) => ({ refused: { commit, push: null } });

const DIFFERS = { files: FILES, target: target({ ahead: 0 }) };
const LEAVE = {
  folders: [
    { name: "node_modules", files: 11_204, bytes: 98_400_000 },
    { name: "dist", files: 86, bytes: 2_100_000 },
  ],
  secrets: [".env"],
};

// ---- the branches -------------------------------------------------------------------------------

const [CODEX, CLAUDE, ONE] = ["Codex", "Claude", "One"];
/** A commit by its number. */
const sha = (number: number) => number.toString(16).padStart(40, "0");
const row = (name: string, change: Partial<Branch> = {}): Branch => ({
  ...{ name, remote: null, commit: sha(name.length), title: "Keep the day a person typed" },
  ...{ at: time(18), ahead: 3, behind: 0, worktree: null },
  ...change,
});
const at = (path: string, call: string | null, run: string | null = null) => ({
  worktree: { path, call, run },
});
const TOPIC = row("fix/keep-the-day");
const ZONES = row("report/one-zone", { title: "Cut months in one zone", ahead: 24, behind: 2 });
const AGENT = row("codex/sort-by-date", {
  ...{ title: "Sort the list by its dates", at: time(38), ahead: 2, behind: 1 },
  ...at("/work/copies/sort", "codex/c-sort"),
});
const RUN = row("lemon/run-7-claude", {
  ...{ title: "Write the totals of a year", at: time(33), ahead: 1 },
  ...at("/work/copies/run-7", null, "run-7"),
});
const FAR = row("origin/import-csv", {
  ...{ remote: "origin", title: "Read a CSV of the bank", at: time(-1500), ahead: 5, behind: 12 },
});
const LONG = row(LONG_BRANCH, {
  title:
    "Cut every month in the time zone of the readme, so that the first hours of a month do not fall into the one before",
  ...{ at: time(-3000), ahead: 1204, behind: 318 },
});
const WORK: Pick<State, "calls" | "runs"> = {
  calls: [{ id: "codex/c-sort", title: "Sort the list by date", state: "working" }],
  runs: [{ id: "run-7", title: "Totals of a year for the report command", state: "running" }],
};

const change = (path: string, added: number, removed = 0): ChangedPath => ({
  ...{ path, status: "modified", added, removed },
});
const commits = (count: number): BranchPreview["commits"] =>
  Array.from({ length: count }, (_, i) => ({
    ...{ commit: sha(i + 1), author: [CODEX, CLAUDE, ONE][i % 3]!, at: time(18 - i * 7) },
    title: [
      "Keep the day a person typed",
      "Read the day with the clock of the readme",
      "Give the tests fixed dates",
    ][i % 3]!,
  }));
const preview = (branch: string, change: Partial<BranchPreview> = {}): BranchPreview => ({
  ...{ branch, into: "main", digest: `d-${branch}`, how: "forward", moreCommits: 0, moreFiles: 0 },
  commits: commits(3),
  files: [
    { path: "src/add.ts", status: "modified", added: 14, removed: 6 },
    { path: "src/days.ts", status: "added", added: 41, removed: 0 },
    { path: "src/old-dates.ts", status: "deleted", added: 0, removed: 27 },
  ],
  ...{ conflicts: [], refused: null },
  ...change,
});
const FORWARD = preview(TOPIC.name);
const MERGE = preview(ZONES.name, { how: "merge", commits: commits(24) });
const CLASH = ["src/report/month.ts", "src/report/zone.ts"];
const MANY_FILES = [
  { path: "docs/zones.md", status: "renamed" as const, added: 3, removed: 1 },
  { path: "docs/zones.png", status: "modified" as const, added: 0, removed: 0 },
  change(LONG_FILES[0]!.path, 1204, 318),
  ...MANY.map(({ path }, i) => change(path, i + 1, i % 4)),
];
/** One branch of the list, and what it would do. */
const one = (branch: Branch, ...previews: BranchPreview[]) => ({
  branches: { branches: [branch] },
  previews: { [branch.name]: previews },
});
/** The list of a repository with this branch and two others. */
const among = (branch: Branch, ...previews: BranchPreview[]) => ({
  ...WORK,
  branches: { branches: [branch, RUN, FAR] },
  previews: { [branch.name]: previews },
});
const several = { remotes: ["origin", "upstream"], ...nowhere(REFUSED.several) };

const press = (part: Locator, selector: string) => part.locator(selector).first().click();
const commit = async (part: Locator) => {
  await press(part, ".git-end");
  await part.locator(".git-made").waitFor();
};
const ask = async (part: Locator) => {
  await press(part, ".git-long");
  await part.locator(".git-ask").waitFor();
};
/** The second press of a double click counts for nothing, and is no answer to the question of a push. */
export const pause = (page: Page) => page.evaluate(() => window.passTime());
const push = async (part: Locator) => {
  await ask(part);
  await pause(part.page());
  await press(part, ".git-ask .kit-btn");
};
/** Until the line of a push stands so. */
const stands = (part: Locator, form: string) => part.locator(`[data-form="${form}"]`).waitFor();
/** How many pushes the page has sent. */
const pushes = (page: Page) =>
  page.evaluate(
    () =>
      window.harness.log.filter((one) => one.kind === "call" && one.method === "git.push").length,
  );
const choose = (part: Locator) => press(part, ".git-ask .kit-btn:last-child");
/** Opens the preview of the first branch. */
const openRow = async (part: Locator) => {
  await press(part, ".git-row > button");
  await part.locator(".git-preview .git-rows").first().waitFor();
};
const apply = async (part: Locator) => {
  await openRow(part);
  await press(part, ".git-preview .kit-btn-dark");
};
const type = async (part: Locator, text: string) => {
  await part.getByRole("textbox").fill(text);
  await part.getByRole("textbox").press("Enter");
};

export const STATES: Record<string, State> = {
  commit: { status: DIFFERS },
  "commit-files": { status: DIFFERS, act: (part) => press(part, ".git-count") },
  "commit-long": {
    status: { ...DIFFERS, files: LONG_FILES, branch: LONG_BRANCH },
    title: LONG_TITLE,
    act: (part) => press(part, ".git-count"),
  },
  "commit-many": {
    status: { ...DIFFERS, files: MANY, more: 20 },
    act: (part) => press(part, ".git-count"),
  },
  "commit-nobody": { status: { ...DIFFERS, ...nobody } },
  "commit-no-email": { status: { ...DIFFERS, email: null } },
  "commit-nothing": { files: ["src/report/month.ts"] },
  "commit-no-repository": {
    status: { repository: "none", branch: null, ...stopped(REFUSED.noRepository) },
    files: ["src/report/month.ts"],
  },
  "commit-merging": { status: { ...DIFFERS, ...stopped(REFUSED.merging) } },
  "commit-merging-long": {
    status: { ...DIFFERS, branch: LONG_BRANCH, ...stopped(REFUSED.merging) },
  },
  "commit-hook": {
    status: DIFFERS,
    next: { "git.commit": [REFUSED.hook] },
    act: async (part) => {
      await press(part, ".git-end");
      await part.getByRole("alert").waitFor();
    },
  },
  "commit-busy": {
    status: DIFFERS,
    next: { "git.commit": ["wait"] },
    act: (part) => press(part, ".git-end"),
  },
  "commit-done": { status: DIFFERS, act: commit },
  "commit-done-files": {
    status: DIFFERS,
    act: async (part) => {
      await commit(part);
      await press(part, ".git-count");
    },
  },
  "commit-done-nowhere": {
    status: { ...DIFFERS, ...nowhere(REFUSED.noRemote) },
    act: commit,
  },
  "commit-done-ask": {
    status: DIFFERS,
    act: async (part) => {
      await commit(part);
      await ask(part);
    },
  },
  "commit-done-behind": {
    status: DIFFERS,
    next: { "git.push": [REFUSED.ahead] },
    pull: { commits: 3 },
    act: async (part) => {
      await commit(part);
      await push(part);
      await stands(part, "behind");
    },
  },
  "commit-done-refused": {
    status: DIFFERS,
    next: { "git.push": [REFUSED.denied] },
    act: async (part) => {
      await commit(part);
      await push(part);
      await part.getByRole("alert").waitFor();
    },
  },
  "commit-again": { status: DIFFERS, meanwhile: FILES.slice(0, 1), act: commit },
  "commit-unread": {
    status: DIFFERS,
    next: { "git.status": [REFUSED.noGit] },
  },
  "commit-loading": { status: DIFFERS, next: { "git.status": ["wait"] } },

  push: { status: { target: target() } },
  "push-one": { status: { target: target({ ahead: 1 }) } },
  "push-long": { status: { branch: LONG_BRANCH, target: target({ branch: LONG_BRANCH }) } },
  "push-ask": { status: { target: target() }, act: ask },
  "push-ask-first": { status: { target: target({ follows: false }) }, act: ask },
  "push-ask-long": {
    status: { target: target({ branch: LONG_BRANCH, follows: false }) },
    act: ask,
  },
  "push-busy": { status: { target: target() }, next: { "git.push": ["wait"] }, act: push },
  "push-done": {
    status: { target: target() },
    act: async (part) => {
      await push(part);
      await part.locator(".git-said").waitFor();
    },
  },
  "push-nothing": { status: { target: target({ ahead: 0 }) } },
  "push-nowhere": { status: nowhere(REFUSED.noRemote) },
  "push-several": { status: nowhere(REFUSED.several) },
  "push-behind": {
    status: { target: target() },
    next: { "git.push": [REFUSED.ahead] },
    pull: { commits: 3 },
    act: async (part) => {
      await push(part);
      await stands(part, "behind");
    },
  },
  pull: { status: { target: target({ behind: 3 }) }, pull: { commits: 3 } },
  "pull-one": {
    status: { target: target({ ahead: 0, behind: 1 }) },
    pull: { commits: 1 },
  },
  "pull-long": {
    status: { branch: LONG_BRANCH, target: target({ branch: LONG_BRANCH, behind: 3 }) },
    pull: { commits: 3 },
  },
  "pull-nobody": {
    status: { target: target({ behind: 3 }), ...nobody },
    pull: { commits: 3 },
  },
  "pull-busy": {
    status: { target: target({ behind: 3 }) },
    next: { "git.pull": ["wait"] },
    act: (part) => press(part, ".kit-btn"),
  },
  "pull-pushing": {
    status: { target: target({ behind: 3 }) },
    pull: { commits: 3 },
    next: { "git.push": ["wait"] },
    act: async (part) => {
      const page = part.page();
      const before = await pushes(page);
      await press(part, ".kit-btn");
      await part.locator(".git-said").waitFor();
      // The push goes out once it can be no second press of a double click. Until it went, the next
      // press would be the second one itself.
      await pause(page);
      await page.waitForFunction(
        (sent) =>
          window.harness.log.filter((one) => one.kind === "call" && one.method === "git.push")
            .length > sent,
        before,
      );
    },
  },
  "pull-done": {
    status: { target: target({ behind: 3 }) },
    pull: { commits: 3 },
    act: async (part) => {
      await press(part, ".kit-btn");
      await stands(part, "pushed");
    },
  },
  "pull-refused": {
    status: { target: target({ behind: 3 }) },
    next: { "git.pull": [REFUSED.unreachable] },
    pull: { commits: 3 },
    act: async (part) => {
      await press(part, ".kit-btn");
      await part.getByRole("alert").waitFor();
    },
  },
  "pull-denied": {
    status: { target: target({ behind: 3 }) },
    next: { "git.push": [REFUSED.denied] },
    pull: { commits: 3 },
    act: async (part) => {
      await press(part, ".kit-btn");
      await part.getByRole("alert").waitFor();
    },
  },
  "pull-conflict": {
    status: { target: target({ behind: 3 }) },
    pull: { commits: 3, conflicts: [...CLASH, LONG_FILES[0]!.path] },
    previews: {
      "origin/main": [
        preview("origin/main", {
          how: "merge",
          conflicts: [...CLASH, LONG_FILES[0]!.path],
        }),
      ],
    },
    act: async (part) => {
      await press(part, ".kit-btn");
      await stands(part, "clash");
      await part.locator(".git-clash li").nth(2).waitFor();
    },
  },
  choose: { status: several },
  "choose-long": {
    status: { ...several, branch: LONG_BRANCH, remotes: [`team-${LONG_BRANCH}`, "origin"] },
  },
  "choose-done": {
    status: several,
    act: async (part) => {
      await choose(part);
      await stands(part, "pushed");
    },
  },
  "choose-behind": {
    status: several,
    next: { "git.push": [REFUSED.ahead] },
    pull: { commits: 3 },
    act: async (part) => {
      await choose(part);
      await stands(part, "behind");
    },
  },
  "push-denied": {
    status: { target: target() },
    next: { "git.push": [REFUSED.denied] },
    act: async (part) => {
      await push(part);
      await part.getByRole("alert").waitFor();
    },
  },
  "push-unread": { next: { "git.status": [REFUSED.noGit] } },

  "branches-none": { branches: { fetched: time(12) } },
  branches: one(TOPIC, FORWARD),
  "branches-many": {
    ...WORK,
    branches: { branches: [AGENT, RUN, TOPIC, FAR, LONG], fetched: time(12) },
  },
  "branches-more": {
    branches: {
      branches: Array.from({ length: 12 }, (_, i) => row(`topic-${i + 1}`, { ahead: i + 1 })),
      ...{ more: 31, fetched: time(-1500) },
    },
  },
  "branches-detached": {
    status: { branch: null },
    ...one(TOPIC, FORWARD),
    branches: {
      ...{ into: null, branches: [TOPIC] },
      refused: { apply: REFUSED.detached, fetch: null },
    },
  },
  "preview-off": {
    ...one(TOPIC, FORWARD),
    branches: { branches: [TOPIC], refused: { apply: REFUSED.merging, fetch: null } },
    act: openRow,
  },
  "branches-no-remote": {
    ...one(TOPIC, FORWARD),
    branches: { branches: [TOPIC], refused: { apply: null, fetch: REFUSED.noRemote } },
  },
  "branches-no-repository": {
    status: { repository: "none", branch: null },
    branches: {
      into: null,
      refused: { apply: REFUSED.noRepository, fetch: REFUSED.noRepository },
    },
  },
  "branches-fetching": {
    ...one(TOPIC, FORWARD),
    next: { "git.fetch": ["wait"] },
    act: (part) => press(part, ".git-fetch .kit-btn"),
  },
  "branches-fetched": {
    ...one(TOPIC, FORWARD),
    fetch: { changed: 2, branches: [TOPIC, FAR] },
    act: async (part) => {
      await press(part, ".git-fetch .kit-btn");
      await part.locator(".git-row").nth(1).waitFor();
    },
  },
  "branches-fetched-nothing": {
    act: async (part) => {
      await press(part, ".git-fetch .kit-btn");
      await part.locator(".git-fetch > span").nth(1).waitFor();
    },
  },
  "branches-fetch-refused": {
    ...one(TOPIC, FORWARD),
    next: { "git.fetch": [REFUSED.unreachable] },
    act: async (part) => {
      await press(part, ".git-fetch .kit-btn");
      await part.getByRole("alert").waitFor();
    },
  },
  preview: { ...among(TOPIC, FORWARD), act: openRow },
  "preview-merge": {
    ...among(
      ZONES,
      preview(ZONES.name, {
        ...{ how: "merge", commits: commits(24), moreCommits: 7 },
        ...{ files: MANY_FILES, moreFiles: 60 },
      }),
    ),
    act: openRow,
  },
  "preview-long": {
    ...one(
      LONG,
      preview(LONG.name, {
        commits: [
          { commit: sha(1), title: LONG.title, author: "One Person of the Team", at: LONG.at },
        ],
        files: [change(LONG_FILES[0]!.path, 1204, 318)],
      }),
    ),
    act: openRow,
  },
  "preview-nobody": {
    ...{ status: nobody, act: openRow },
    ...one(ZONES, MERGE),
  },
  "preview-changed": {
    ...one(TOPIC, { ...FORWARD, refused: REFUSED.changed }),
    act: openRow,
  },
  "preview-busy": {
    ...among(TOPIC, FORWARD),
    next: { "branch.apply": ["wait"] },
    act: apply,
  },
  "preview-agent": {
    ...one(AGENT, preview(AGENT.name, { how: "merge", commits: commits(2) })),
    calls: WORK.calls!,
    act: async (part) => {
      await apply(part);
      await part.locator(".git-over").waitFor();
    },
  },
  "preview-applied": {
    ...among(TOPIC, FORWARD),
    act: async (part) => {
      await apply(part);
      await part.locator(".git-came").waitFor();
    },
  },
  "preview-merged": {
    ...among(ZONES, MERGE),
    act: async (part) => {
      await apply(part);
      await part.locator(".git-came").waitFor();
    },
  },
  "preview-moved": {
    ...one(TOPIC, FORWARD, { ...FORWARD, digest: "d-later", commits: commits(4) }),
    act: async (part) => {
      await apply(part);
      await part.getByRole("alert").waitFor();
    },
  },
  "preview-refused": {
    ...one(ZONES, MERGE),
    next: { "branch.apply": [REFUSED.mergeHook] },
    act: async (part) => {
      await apply(part);
      await part.getByRole("alert").waitFor();
    },
  },
  "preview-conflict": {
    ...among(ZONES, { ...MERGE, conflicts: [...CLASH, LONG_FILES[0]!.path] }),
    act: openRow,
  },
  "branches-unread": { next: { "git.branches": [REFUSED.noGit] } },
  "branches-loading": { next: { "git.branches": ["wait"] } },

  init: { look: LEAVE },
  "init-unticked": {
    look: LEAVE,
    act: (part) => part.getByRole("checkbox", { name: "dist" }).click(),
  },
  "init-plain": { look: { files: 1, bytes: 1_800 } },
  "init-no-files": { look: { files: 0, bytes: 0 } },
  "init-empty": { look: { ...LEAVE, repository: "empty" } },
  "init-nobody": { look: { ...LEAVE, ...nobody } },
  "init-many": { look: { files: 61_204, bytes: 1_240_000_000 } },
  "init-long": {
    look: {
      files: 220,
      bytes: 3_000_000,
      folders: [{ name: "packages/reports/some-long-folder/node_modules", files: 90, bytes: 1e6 }],
      secrets: ["packages/reports/src/components/monthly-summary/deploy/production/.env.local"],
    },
  },
  "init-busy": {
    look: LEAVE,
    next: { "git.init": ["wait"] },
    act: (part) => press(part, ".kit-btn"),
  },
  "init-refused": {
    look: LEAVE,
    next: { "git.init": [REFUSED.initFailed] },
    act: async (part) => {
      await press(part, ".kit-btn");
      await part.getByRole("alert").waitFor();
    },
  },
  "init-has-commit": { next: { "git.look": [REFUSED.hasCommit] } },
  "init-done": {
    look: LEAVE,
    act: async (part) => {
      await press(part, ".kit-btn");
      await part.locator(".git-said").waitFor();
    },
  },

  checks: { checks: { set: null, found: "npm test" } },
  "checks-none": {},
  "checks-set": { checks: { set: "npm run lint && npm test", found: "npm test" } },
  "checks-saved": {
    checks: { set: null, found: "npm test" },
    act: async (part) => {
      await type(part, "npm run check");
      await part.getByRole("status").getByText(/./).waitFor();
    },
  },
  "checks-refused": {
    next: { "app.checks": [REFUSED.command] },
    act: async (part) => {
      await type(part, "npm run lint; npm test");
      await part.getByRole("alert").waitFor();
    },
  },
};

/** The part that a state is of. Some parts have more states than one page has room for. */
function partOf(state: string): Piece["part"] {
  const [group = ""] = state.split("-");
  if (group === "pull" || group === "choose") return "push";
  return group === "preview" ? "branches" : (group as Piece["part"]);
}

/** How a state is put on the page. */
export function pieceOf(
  name: string,
  language: Language,
): Piece & { place: Place; checks: CheckCommand; calls: NonNullable<State["calls"]> } {
  const state = STATES[name];
  if (!state) throw new Error(`No state ${name}`);
  const { status, look, next = {}, meanwhile, checks, calls = [], title = TITLE } = state;
  const files = state.files ?? status?.files?.map(({ path }) => path) ?? [];
  const place: Place = {
    status: {
      ...{ repository: "ready", branch: "main", target: null, files: [], more: 0 },
      refused: { commit: null, push: null },
      ...{ name: "One", email: "one@example.com" },
      ...status,
    },
    look: {
      ...{ repository: "none", files: 11_402, bytes: 101_200_000, most: 50_000 },
      ...{ folders: [], secrets: [], name: "One", email: "one@example.com" },
      ...look,
    },
    next,
    ...(meanwhile && { meanwhile }),
    branches: {
      ...{ into: "main", branches: [], more: 0, fetched: null },
      refused: { apply: null, fetch: null },
      ...state.branches,
    },
    fetch: { changed: 0, at: time(39), ...state.fetch },
    previews: state.previews ?? {},
    pull: state.pull ?? { commits: 0 },
    runs: state.runs ?? [],
  };
  return {
    ...{ id: name, part: partOf(name), files: [...files] },
    ...{ title: title[language], checks: checks ?? { set: null, found: null }, calls },
    // A test changes what a place knows, and the next one begins anew.
    place: structuredClone(place),
  };
}
