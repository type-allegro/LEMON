// The lines of this part for `tests/ui/table.ts`: the first setup, the settings, the line under the
// title bar, the card of versions that do not fit and the question before the window closes.
import type { PairOffer, Project } from "../../../shared/app.ts";
import type {
  ActionName,
  Actions,
  AgentState,
  Computer,
  ConnectResult,
  Removal,
  UpdateState,
} from "../../../shared/bridge.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { Plan } from "../../../shared/plan.ts";
import type { ApprovalRule } from "../../../shared/session.ts";
import { connect } from "../../../ui/l10n/connect.ts";
import host from "../../../ui/l10n/host.json" with { type: "json" };
import { work } from "../../../ui/l10n/work.ts";
import type { Problem } from "../../../ui/bridge.ts";
import { computer, newer, pairOffer, plan, project } from "../../../ui/state/testing.ts";
import type { OpenOptions, View } from "../harness.ts";
import { LINE_END } from "../keys.ts";
import type { Sample } from "../sample.ts";
import type { Shot } from "../table.ts";

const LITE_AND_PRO = ["lite", "pro"] as const;
const PAGES = ["general", "agents", "rules", "data", "about"] as const;
type Page = (typeof PAGES)[number];

/** The drafts say `By mode` wherever the theme is the one of the mode. */
const byMode = ({ settings }: Sample) => {
  if (settings.brightness === (settings.mode === "pro" ? "dark" : "light"))
    settings.brightness = "mode";
};
const agent = (sample: Sample, name: AgentState["agent"], change: Partial<AgentState>) => {
  const found = sample.agents.find((one) => one.agent === name);
  if (found) Object.assign(found, change);
};

const rule = (id: string, change: Partial<ApprovalRule>): ApprovalRule => ({
  id,
  workspace: "w-expense-cli",
  agent: "*",
  toolName: "Bash",
  match: { readOnly: true },
  session: null,
  risk: [],
  created: 0,
  seq: 1,
  ...change,
});

/** What the drafts of the settings show and the sample does not know. */
export const SETTINGS: NonNullable<Shot["open"]> = {
  change: (sample) => {
    byMode(sample);
    sample.settings.language = "system";
    sample.settings.editor = "code";
    agent(sample, "claude-code", { version: "2.1.358" });
    agent(sample, "codex", { version: "0.180.0", trust: "needed" });
    agent(sample, "cursor", { version: "3.35.4", signedIn: "no", connected: "no" });
  },
  host: { state: "ready", version: "0.1.0" },
  answers: {
    editors: { result: [{ id: "code", name: "VS Code" }] },
    about: {
      result: {
        version: "0.1.0",
        licenses: "",
        sandbox: true,
        folder: "~/.local/share/lemonade",
      },
    },
    "app.settings": { result: { codexWaitMs: 60_000 } },
    "approval.rules": {
      result: {
        rules: [
          rule("r1", { match: { commandPrefix: ["npm", "test"] } }),
          rule("r2", { match: { commandPrefix: ["npm", "install"] } }),
          rule("r3", { toolName: "Edit", match: { pathGlob: "test/**" } }),
        ],
      },
    },
    "app.storage": {
      result: {
        bytes: 269_000_000,
        projects: [
          { id: "w-expense-cli", bytes: 48_000_000 },
          { id: "w-shop-web", bytes: 212_000_000 },
          { id: "w-notes-api", bytes: 9_000_000 },
        ],
      },
    },
  },
};

/** Every page. No draft was drawn for `computers` (14.13). */
type AnyPage = Page | "computers";

const PAGE_NAMES: Record<AnyPage, RegExp> = {
  general: /^(General|일반)$/,
  agents: /^(Agents|에이전트)$/,
  computers: /^(Computers|컴퓨터)$/,
  rules: /^(Rules|규칙)$/,
  data: /^(Records|기록)$/,
  about: /^(About|정보)$/,
};

/** Opens the settings at a page, as the drafts show it: of the agents the first one is unfolded. */
export async function openSettings({ page }: Pick<View, "page">, name: AnyPage): Promise<void> {
  await page.getByRole("button", { name: /^(Settings|설정)$/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: PAGE_NAMES[name] }).click();
  if (name === "agents") await dialog.locator("[aria-expanded]").first().click();
  if (name === "data" || name === "rules") await dialog.locator("table").waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
}

const settings = (mode: string, page: Page, narrow = false): Shot => ({
  name: `${mode}-settings-${page}${narrow ? "-narrow" : ""}`,
  draft: `${mode}:settings:${page}${narrow ? ":narrow" : ""}`,
  open: SETTINGS,
  before: (view) => openSettings(view, page),
});

/** After five seconds the line says that it stopped. */
const STOPPED_MS = 5_300;
const away = async (view: View, wait: number) => {
  await view.send({ type: "host", host: { state: "away" } });
  await view.page.waitForTimeout(wait);
};

const versions = (
  reason: "newerHost" | "olderHost",
  why?: Coded,
): Pick<OpenOptions, "host" | "answers"> => ({
  // This window is 0.1.0.
  host: { state: "failed", reason, version: reason === "newerHost" ? "0.2.0" : "0.0.9", why },
  answers: SETTINGS.answers,
});

/** Whole windows, one after the other in both modes. */
const WINDOWS: Shot[] = LITE_AND_PRO.flatMap((mode) => [
  ...PAGES.map((page) => settings(mode, page)),
  settings(mode, "general", true),
  { name: `${mode}-lost`, draft: `${mode}:lost`, before: (view: View) => away(view, 100) },
  {
    name: `${mode}-stopped`,
    draft: `${mode}:stopped`,
    before: (view: View) => away(view, STOPPED_MS),
  },
  { name: `${mode}-versions`, draft: `${mode}:versions`, open: versions("newerHost") },
  {
    name: `${mode}-closing`,
    draft: `${mode}:closing`,
    before: async (view: View) => {
      await view.send({ type: "closing", running: 1, unsaved: 0 });
      await view.page.getByRole("dialog").waitFor();
      await view.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    },
  },
]);

/** The same moments, of which only the piece of this part is compared. */
const piece = (shot: Shot, name: string, from: string, of: string): Shot => ({
  ...shot,
  name,
  piece: from,
  of,
});
const windowOf = (name: string): Shot => {
  const [mode = "", ...view] = name.split("-");
  return WINDOWS.find((shot) => shot.name === name) ?? { name, draft: [mode, ...view].join(":") };
};
const PIECES: Shot[] = LITE_AND_PRO.flatMap((mode) => [
  ...[...PAGES, "general-narrow"].map((page) =>
    piece(
      windowOf(`${mode}-settings-${page}`),
      `settings-${page}-${mode}`,
      ".dlg.sett",
      ".app-settings",
    ),
  ),
  ...["lost", "stopped", "ended", "ended-narrow", "cleared", "trust"].map((view) =>
    piece(windowOf(`${mode}-${view}`), `notice-${view}-${mode}`, ".strip", ".ui-notice"),
  ),
  piece(windowOf(`${mode}-closing`), `notice-closing-${mode}`, ".dlg.askit", ".ui-dialog-question"),
  piece(
    windowOf(`${mode}-versions`),
    `notice-versions-${mode}`,
    mode === "lite" ? ".step.first.pair" : ".callin.pair",
    ".versions-card",
  ),
]);

const setup = (name: string, before: Shot["before"]): Shot => ({
  name: `setup-${name}`,
  draft: `setup:${name.replaceAll("-", ":")}`,
  open: { change: byMode },
  before,
});
const theModes = ({ page }: View) => page.locator(".setup-cards").waitFor();
const toAgents = async ({ page }: View) => {
  await page.getByRole("button", { name: /^(Next|다음)$/ }).click();
  await page.locator(".setup-lines, .setup-table").waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
};
const SETUP: Shot[] = [
  setup("mode-lite", theModes),
  setup("mode-pro", theModes),
  setup("agents-lite", toAgents),
  setup("agents-pro", toAgents),
  setup("agents-lite-mixed", toAgents),
  setup("agents-pro-mixed", toAgents),
  setup("agents-lite-files", async (view) => {
    await toAgents(view);
    await view.page.locator("[aria-expanded]").nth(1).click();
    await view.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await view.page.mouse.move(0, 0);
  }),
];

/** The language of the page, for a sentence that arrives as a text. */
const sayTo = async ({ page }: View, [english, korean]: readonly [string, string]) =>
  (await page.evaluate(() => document.documentElement.lang)) === "ko" ? korean : english;

const quiet = async ({ page }: View) => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
};

/** `Connect and open` in the first setup, which could not write these files of Codex. */
export async function connectInSetup(view: View, failed: ConnectResult["failed"]): Promise<void> {
  const { page } = view;
  await toAgents(view);
  const agents = await page.evaluate(() =>
    structuredClone(window.harness.sample.agents).map((one) => ({
      ...one,
      connected: one.agent === "codex" ? ("part" as const) : ("yes" as const),
    })),
  );
  await view.answer("connect", { result: { agents, failed } });
  await page.getByRole("button", { name: /^(Connect and open|연결하고 열기)$/ }).click();
  await page.locator(".setup-problems li").first().waitFor();
}
/** Two files stay as they were, because their folder may not be written. */
const withFailure = async (view: View) => {
  const reason = await sayTo(view, connect["connect.problem.readOnly"]);
  const paths = ["~/.codex/config.toml", "~/.codex/hooks.json"];
  await connectInSetup(
    view,
    paths.map((path) => ({ agent: "codex", path, reason })),
  );
  await quiet(view);
};

const FOLDER = "/home/person/.local/share/lemonade";
/** When the store was set aside, a time of the days of the drafts. */
const KEPT_AT = Date.parse("2026-12-24T07:00:00Z");
const RECORDS = {
  full: { code: "records.full", args: {} },
  readonly: { code: "records.readOnly", args: {} },
  kept: {
    code: "records.kept",
    args: { path: `${FOLDER}/journal.sqlite.damaged-${KEPT_AT}`, at: KEPT_AT },
  },
} as const;
const withRecords = (name: keyof typeof RECORDS): Shot["open"] => ({
  change: (sample) => {
    sample.state.records = { ...RECORDS[name], text: "" };
  },
});
const STAYS: Coded = {
  code: "versions.older.stays",
  args: { process: "lemonade-host serve" },
  text: "",
};
const NEWER_RECORDS: Coded = { code: "start.failed.newer", args: { folder: FOLDER }, text: "" };
const NOT_STARTED: Shot["open"] = {
  host: {
    state: "failed",
    reason: "silent",
    why: { code: "start.failed.readOnly", args: { folder: FOLDER }, text: "" },
  },
};
/** The person takes a project out of the list in which work goes on. */
const refused = async (view: View) => {
  const { page } = view;
  const code = "call.refused.projectWorks";
  const message = await sayTo(view, work[code]);
  await view.answer("call.forget", { error: { message, code, args: {} } });
  await page.getByRole("button", { name: /^(Project: |프로젝트: )/ }).click();
  await page.getByText(/^(Remove from this list|이 목록에서 제거)$/).click();
  await page.getByRole("menu").nth(1).getByText("shop-web").click();
  await page.locator(".ui-notice").waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(700, 600);
};
const NARROW = { width: 480, height: 900 };
const WIDE = { width: 1440, height: 900 };

// ---- what repairs a settings file, and an older host that stays (docs/inside.md 10, 37) ----

const CODEX = "~/.codex/config.toml";
/** The settings of a person with a table that is not closed, in line 14. */
export const BROKEN = {
  path: CODEX,
  line: 14,
  text: [
    'model = "gpt-5.3-codex"',
    'model_reasoning_effort = "high"',
    'approval_policy = "on-request"',
    'sandbox_mode = "workspace-write"',
    "",
    "# What a session may read beside its project",
    "[sandbox_workspace_write]",
    "network_access = false",
    'writable_roots = ["~/projects/shared-fixtures", "~/projects/expense-cli/test/fixtures", "~/projects/shop-web/public/images"]',
    "",
    "[history]",
    'persistence = "save-all"',
    "",
    "[mcp_servers.docs",
    'command = "npx"',
    'args = ["-y", "docs-server"]',
    "",
    ...Array.from({ length: 24 }, (_, i) => [
      `[projects."~/projects/sample-${i + 1}"]`,
      'trust_level = "trusted"',
      "",
    ]).flat(),
  ].join("\n"),
};

/** One file of each kind that a Connect of Codex could not write, in the language of the page. */
export async function failedFiles(view: View): Promise<ConnectResult["failed"]> {
  /** With its code, as the main process says it (desktop/connect/words.ts). */
  const say = async (
    key: "notWritten" | "readOnly" | "folder" | "unreadable" | "chain",
    code = "",
  ) => ({
    reason: (await sayTo(view, connect[`connect.problem.${key}`])).replace("{code}", code),
    ...{ code: `connect.problem.${key}`, args: { code } },
  });
  const agent = "codex";
  return [
    { agent, path: CODEX, ...(await say("unreadable")), repair: "open", line: BROKEN.line },
    { agent, path: "~/.codex/hooks.json", ...(await say("readOnly")), repair: "writable" },
    {
      ...{ agent, path: "~/.codex-with-a-long-name-of-a-second-home/for-the-work/hooks.json" },
      ...{ ...(await say("notWritten", "EBUSY")), repair: "again" },
    },
    { agent, path: "~/.agents/skills/lemon/SKILL.md", ...(await say("chain")) },
  ];
}

/** Opens the page of the agents and connects Codex, whose files cannot be written. */
export async function connectCodex(view: View, failed: ConnectResult["failed"]): Promise<void> {
  const { page } = view;
  const agents = await page.evaluate(() => structuredClone(window.harness.sample.agents));
  await view.answer("agents", { result: agents });
  await view.answer("connect", { result: { agents, failed } });
  await openSettings(view, "agents");
  await page.getByRole("button", { name: /^(Connect|연결): Codex$/ }).click();
  await page.locator(".agent-problem").first().waitFor();
}
export const button = ({ page }: Pick<View, "page">, name: RegExp) =>
  page.getByRole("dialog").getByRole("button", { name });
/** A button of the first setup, which is no dialog. */
export const stepButton = ({ page }: Pick<View, "page">, name: RegExp) =>
  page.locator(".setup-box").getByRole("button", { name });

/** The states of the files, from where they are shown: the page of the agents, or the first setup. */
const repairsOf = (begin: typeof connectCodex, find: typeof button) => {
  const failed = async (view: View) => {
    await begin(view, await failedFiles(view));
    await quiet(view);
  };
  const file = async (view: View) => {
    const { text } = BROKEN;
    await view.answer("agentFile", { result: { text, hash: "0a".repeat(32) } });
    await begin(view, await failedFiles(view));
    await find(view, /^(Open it|파일 열기): /).click();
    await view.page.locator(".agent-file").waitFor();
  };
  const editing = async (view: View) => {
    await file(view);
    await find(view, /^(Edit|편집)$/).click();
    await view.page.locator("textarea").waitFor();
    await view.page.keyboard.press(LINE_END);
    await view.page.keyboard.type("]");
  };
  const stale = async (view: View) => {
    await editing(view);
    const message = await sayTo(view, host["agentFile.refused.changed"] as [string, string]);
    // With its code, as the main process refuses it (desktop/connect/repair.ts).
    const said = { code: "agentFile.refused.changed", args: {} };
    await view.answer("agentFileSave", { error: { kind: "stale", message, ...said } });
    await view.page.keyboard.press("Control+s");
    await find(view, /^(Reload|다시 불러오기)$/).waitFor();
  };
  const asked = async (view: View) => {
    await editing(view);
    await find(view, /^(Back|이전)$/).click();
    await find(view, /^(Keep editing|계속 편집)$/).waitFor();
  };
  return { failed, file, editing, stale, asked };
};
const IN_SETTINGS = repairsOf(connectCodex, button);
const IN_SETUP = repairsOf(connectInSetup, stepButton);

/** Codex with every file, as Connect answers once the file can be read. */
const answerConnected = async (view: View) => {
  const { agents, failed } = await view.page.evaluate(() => ({
    agents: window.harness.sample.agents.map((one) => ({ ...one, connected: "yes" as const })),
    failed: [],
  }));
  await view.answer("connect", { result: { agents, failed } });
};
const withSaved = async (view: View) => {
  await IN_SETTINGS.editing(view);
  const hash = "0b".repeat(32);
  const text = BROKEN.text.replace("[mcp_servers.docs\n", "[mcp_servers.docs]\n");
  await view.answer("agentFileSave", { result: { hash } });
  await view.answer("agentFile", { result: { text, hash } });
  await answerConnected(view);
  await view.page.keyboard.press("Control+s");
  await view.page.getByText(/^(Saved\. Codex is connected|저장했습니다\. Codex가)/).waitFor();
  // The field is gone, and the person goes on in the text.
  await view.page.locator(".agent-file-box:focus").waitFor();
  await quiet(view);
};
const REPAIRS = {
  failed: IN_SETTINGS.failed,
  file: IN_SETTINGS.file,
  editing: IN_SETTINGS.editing,
  saved: withSaved,
  stale: IN_SETTINGS.stale,
  asked: IN_SETTINGS.asked,
};
/** The main process does not give the right to write what belongs to somebody else. */
const withRefusal = async (view: View) => {
  await connectInSetup(view, await failedFiles(view));
  const message = await sayTo(view, host["agentFile.refused.notYours"] as [string, string]);
  await view.answer("writable", { error: { kind: "unsupported", message } });
  await stepButton(view, /^(Make it writable|쓸 수 있게 바꾸기): /).click();
  await view.page.getByText(message).waitFor();
  await quiet(view);
};
/** A file is tried again, and the answer is on its way. */
const withTry = async (view: View) => {
  await connectInSetup(view, await failedFiles(view));
  await view.answer("connect", { never: true });
  await stepButton(view, /^(Try again|다시 시도): /).click();
  await stepButton(view, /^(Try again|다시 시도): /)
    .and(view.page.locator("[aria-busy]"))
    .waitFor();
  await quiet(view);
};
/** The last file was written. */
const withNone = async (view: View) => {
  await connectInSetup(view, (await failedFiles(view)).slice(2, 3));
  await answerConnected(view);
  await stepButton(view, /^(Try again|다시 시도): /).click();
  await view.page.locator(".setup-problems li").waitFor({ state: "detached" });
};
/** The question of `End it`. */
const withEnding = async (view: View) => {
  const older = { version: "0.0.9", process: 41208, running: 2 };
  await view.answer("olderHost", { result: older });
  await view.page.getByRole("button", { name: /^(End it|종료)$/ }).click();
  await view.page.getByRole("dialog").waitFor();
};
/** The settings with a Codex of which not every file is connected. */
export const PART: NonNullable<Shot["open"]> = {
  ...SETTINGS,
  change: (sample) => {
    SETTINGS.change?.(sample);
    agent(sample, "codex", { connected: "part", trust: "ok" });
  },
};
/** Each is a dialog over the window, and is measured alone (repair.test.mjs). */
export const REPAIRED: Shot[] = LITE_AND_PRO.flatMap((mode) => [
  ...Object.entries(REPAIRS).flatMap(([name, before]): Shot[] => [
    {
      ...{ name: `${mode}-repair-${name}`, draft: `${mode}:settings:agents` },
      ...{ open: PART, before },
    },
    {
      ...{ name: `${mode}-repair-${name}-narrow`, draft: `${mode}:settings:general:narrow` },
      ...{ size: NARROW, open: PART, before },
    },
  ]),
  ...[undefined, NARROW].map((size): Shot => ({
    ...{ name: `${mode}-versions-end${size ? "-narrow" : ""}`, draft: `${mode}:versions`, size },
    ...{ open: versions("olderHost", STAYS), before: withEnding },
  })),
]);

/** The same in the first setup (4.8 and 13), wider than its own window and narrow (repair.test.mjs). */
export const SETUP_REPAIRED: Shot[] = LITE_AND_PRO.flatMap((mode) =>
  Object.entries({
    ...IN_SETUP,
    refused: withRefusal,
    trying: withTry,
    repaired: withNone,
  }).flatMap(([name, before]) =>
    Object.entries({ wide: WIDE, narrow: NARROW }).map(([width, size]): Shot => ({
      ...setup(`agents-${mode}`, before),
      ...{ name: `setup-repair-${name}-${mode}-${width}`, size },
    })),
  ),
);

/**
 * The states of chapter 14 no draft was drawn for. Each stands beside the draft that is nearest to
 * it, so what differs is the state itself.
 */
export const UNDRAWN: Shot[] = [
  ...LITE_AND_PRO.flatMap((mode): Shot[] => [
    { ...setup(`agents-${mode}`, withFailure), name: `setup-agents-${mode}-failed` },
    // Below 1060 the way stands over the question, below 760 the cards stand in one column.
    ...[1000, 700].flatMap((width): Shot[] => [
      {
        ...setup(`mode-${mode}`, theModes),
        ...{ name: `setup-mode-${mode}-${width}`, size: { width, height: 700 } },
      },
      {
        ...setup(`agents-${mode}-mixed`, toAgents),
        ...{ name: `setup-agents-${mode}-${width}`, size: { width, height: 700 } },
      },
    ]),
    {
      ...{ name: `setup-versions-${mode}`, draft: `setup:mode:${mode}` },
      open: { ...versions("olderHost"), change: byMode },
    },
    ...(["full", "readonly", "kept"] as const).map((name) => ({
      ...{ name: `${mode}-records-${name}`, draft: `${mode}:stopped` },
      open: withRecords(name),
    })),
    { name: `${mode}-refused`, draft: `${mode}:stopped`, before: refused },
    { name: `${mode}-not-started`, draft: `${mode}:stopped`, open: NOT_STARTED },
    {
      ...{ name: `${mode}-versions-older`, draft: `${mode}:versions` },
      open: versions("olderHost"),
    },
    {
      ...{ name: `${mode}-versions-stays`, draft: `${mode}:versions` },
      open: versions("olderHost", STAYS),
    },
    {
      ...{ name: `${mode}-versions-records`, draft: `${mode}:versions` },
      open: {
        host: { state: "failed", reason: "newerHost", why: NEWER_RECORDS },
        answers: SETTINGS.answers,
      },
    },
  ]),
  {
    ...{ name: "lite-records-kept-narrow", draft: "lite:ended:narrow", size: NARROW },
    open: withRecords("kept"),
  },
  {
    ...{ name: "lite-not-started-narrow", draft: "lite:ended:narrow", size: NARROW },
    open: NOT_STARTED,
  },
];

// ---- a newer version, and removing LEMON (14.12) ----

const refusal = (code: string, args: Coded["args"] = {}): Coded => ({ code, args, text: "" });
const MB = 1_000_000;

/** What the main process says of a newer version. */
export const NEWER = {
  found: newer.found("0.2.0"),
  "found-elsewhere": newer.found("0.2.0", false),
  getting: newer.working("0.2.0", "getting", 31 * MB, 84 * MB),
  "getting-unsized": newer.working("0.2.0", "getting", 31 * MB, null),
  checking: newer.working("0.2.0", "checking", 84 * MB, 84 * MB),
  installing: newer.working("0.2.0", "installing", 84 * MB, 84 * MB),
  failed: newer.failed("0.2.0", refusal("update.failed.get")),
  "failed-elsewhere": newer.failed("0.2.0", refusal("update.failed.get"), false),
  "failed-install": newer.failed(
    "0.2.0",
    refusal("update.failed.install", {
      version: "0.2.0",
      page: "https://example.invalid/type-allegro/LEMON/releases/tag/v0.2.0",
    }),
  ),
} as const satisfies Record<string, UpdateState>;

/** How the main process answers one `update` of the page. */
export interface UpdateAnswer {
  /** It tells this state first, then answers with it. */
  update?: UpdateState;
  error?: Partial<Problem>;
  /** The answer is still on its way. */
  never?: true;
}

/** Answers one kind of `update` this way from now on. */
export const onUpdate = (
  { page }: Pick<View, "page">,
  what: Actions["update"]["params"]["what"],
  answer: UpdateAnswer,
): Promise<void> =>
  page.evaluate(
    ({ what, answer: { update, error, never } }) => {
      const real = window.lemonade.act;
      window.lemonade.act = async (action) => {
        const reply = await real(action);
        if (action.do !== "update" || action.what !== what) return reply;
        if (never) return new Promise(() => {});
        if (error)
          return { ok: false, error: { kind: "conflict", message: "", code: null, ...error } };
        if (update) window.harness.send({ type: "update", update });
        return { ok: true, result: update ?? null };
      };
    },
    { what, answer },
  );

/** What would go with LEMON, as Windows tells it: its entry in the list of apps has a long path. */
export const REMOVAL: Removal = {
  can: true,
  why: null,
  program: [
    "~\\AppData\\Local\\Programs\\lemonade",
    "~\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\LEMON.lnk",
  ],
  agents: ["claude-code", "codex"],
  records: { path: "~\\AppData\\Local\\lemonade", bytes: 269 * MB },
};
export const NOT_REMOVED: Removal = {
  ...REMOVAL,
  ...{ can: false, why: refusal("remove.refused.notInstalled"), program: [] },
};

// ---- the paired computers (14.13) ----

const WRONG_KEY: Coded = {
  ...refusal("sample.computers.key"),
  text: "It did not prove the key it was paired with.",
};
const WRONG_KEY_KO: Coded = {
  ...refusal("sample.computers.key"),
  text: "페어링할 때의 키를 증명하지 못했습니다.",
};
/** 80 characters, the longest name of 15.3. */
export const LONG_COMPUTER =
  "workstation-in-the-room-at-the-end-of-the-second-floor-beside-the-large-window-1";

/** One computer in each state, and one with a long name. `now` is the time of the window. */
export const computersAt = (now: number, language = "en"): Computer[] => [
  computer("macbook-air", 11, { seen: now }),
  computer("nas", 12, { state: "away", seen: now - 40 * 60_000 }),
  computer("build-server", 13, { state: "away", seen: null }),
  computer("studio", 14, {
    ...{ state: "refused", address: "192.168.0.14" },
    why: language === "ko" ? WRONG_KEY_KO : WRONG_KEY,
  }),
  computer(LONG_COMPUTER, 15, {
    ...{
      state: "away",
      seen: now - 50 * 60 * 60_000,
      address: "fd7a:115c:a1e0:ab12:4843:cd96:6258:b240",
    },
  }),
];
export const ADDRESSES = [
  "100.64.1.7:47110",
  "192.168.0.21:47110",
  "[fd7a:115c:a1e0:ab12:4843:cd96:6258:b240]:47110",
];
const TEN_MINUTES = 600_000;

/** The time of the window, which stands still. */
export const nowOf = ({ page }: Pick<View, "page">): Promise<number> =>
  page.evaluate(() => Date.now());
/** An offer that began just now. */
export const offerNow = async (
  view: Pick<View, "page">,
  change: Partial<PairOffer> = {},
): Promise<PairOffer> => pairOffer((await nowOf(view)) + TEN_MINUTES, change);

export const tellComputers = (
  view: Pick<View, "send">,
  computers: Computer[],
  offer: PairOffer | null = null,
): Promise<void> => view.send({ type: "computers", computers, offer });

/** How the main process answers one action of the page. */
export interface PairAnswer {
  /** It tells these computers and this offer first. */
  tells?: { computers: Computer[]; offer: PairOffer | null };
  result?: unknown;
  /** With its code, which the plain answers of the bridge leave out. */
  error?: Partial<Problem>;
  /** The answer comes once `letGo` was called. */
  waits?: true;
}

/** Answers an action this way from now on. */
export const onPair = (
  { page }: Pick<View, "page">,
  name: ActionName,
  answer: PairAnswer,
): Promise<void> =>
  page.evaluate(
    ({ name, answer: { tells, result, error, waits } }) => {
      const real = window.lemonade.act;
      window.lemonade.act = async (action) => {
        const reply = await real(action);
        if (action.do !== name) return reply;
        if (waits) await new Promise((go) => addEventListener("letGo", go, { once: true }));
        if (error)
          return { ok: false, error: { kind: "conflict", message: "", code: null, ...error } };
        if (tells) window.harness.send({ type: "computers", ...tells });
        return { ok: true, result: result ?? null };
      };
    },
    { name, answer },
  );
export const letGo = ({ page }: Pick<View, "page">): Promise<void> =>
  page.evaluate(() => void dispatchEvent(new Event("letGo")));

const press = async ({ page }: View, name: RegExp) =>
  page.getByRole("dialog").getByRole("button", { name }).click();
const ADD = /^(Add a computer|컴퓨터 추가)$/;
const ENTER = /^(Enter a code|코드 입력)$/;
const fields = ({ page }: View) => page.getByRole("dialog").getByRole("textbox");
const typeCode = async (view: View) => {
  await press(view, ENTER);
  await fields(view).first().fill(ADDRESSES[0]!);
  await fields(view).last().fill("k7qm-4xtr");
};
const WRONG_CODE = {
  en: "The code is not the one that computer shows. Two tries are left.",
  ko: "그 컴퓨터에 표시된 코드가 아닙니다. 두 번 더 시도할 수 있습니다.",
};
const languageOf = ({ page }: View) =>
  page.evaluate(() => (document.documentElement.lang === "ko" ? "ko" : "en"));

/** Each state of the page, from the page as it opens. `none`: no computer is paired. */
export const COMPUTER_STATES: readonly {
  name: string;
  none?: true;
  run?: (view: View) => Promise<unknown>;
}[] = [
  { name: "none", none: true },
  { name: "list" },
  {
    ...{ name: "offer", none: true },
    run: async (view) => {
      await onPair(view, "pairOffer", { result: await offerNow(view) });
      await press(view, ADD);
      await view.page.locator(".settings-code").waitFor();
    },
  },
  {
    ...{ name: "offer-three", none: true },
    run: async (view) => {
      const offer = await offerNow(view, { addresses: ADDRESSES });
      await onPair(view, "pairOffer", { result: offer });
      await press(view, ADD);
      await view.page.locator(".settings-code").waitFor();
    },
  },
  {
    ...{ name: "offer-ended", none: true },
    run: async (view) => {
      await tellComputers(view, [], await offerNow(view));
      await view.page.locator(".settings-code").waitFor();
      await tellComputers(view, []);
      await view.page.locator(".settings-code").waitFor({ state: "detached" });
    },
  },
  { name: "join", none: true, run: typeCode },
  {
    ...{ name: "join-waits", none: true },
    run: async (view) => {
      await onPair(view, "pairJoin", { waits: true });
      await typeCode(view);
      await press(view, /^(Pair|페어링)$/);
    },
  },
  {
    ...{ name: "join-refused", none: true },
    run: async (view) => {
      const message = WRONG_CODE[await languageOf(view)];
      await onPair(view, "pairJoin", { error: { message } });
      await typeCode(view);
      await press(view, /^(Pair|페어링)$/);
      await view.page.getByText(message).waitFor();
    },
  },
  { name: "again", run: (view) => press(view, /^(Pair studio again|studio 다시 페어링)$/) },
  {
    name: "again-offer",
    run: async (view) => {
      const computers = computersAt(await nowOf(view), await languageOf(view));
      const offer = await offerNow(view);
      await onPair(view, "pairOffer", { result: offer, tells: { computers, offer } });
      await press(view, /^(Pair studio again|studio 다시 페어링)$/);
      await press(view, ADD);
      await view.page.locator(".settings-code").waitFor();
    },
  },
  { name: "remove", run: (view) => press(view, /^(Remove nas|nas 제거)$/) },
  {
    name: "remove-long",
    run: async (view) => {
      await press(view, new RegExp(`^(Remove ${LONG_COMPUTER}|${LONG_COMPUTER} 제거)$`));
      await view.page.locator(".settings-computers .settings-question").scrollIntoViewIfNeeded();
    },
  },
];

/** Opens the page of the computers in one of its states. */
export async function openComputers(
  view: View,
  { none, run }: (typeof COMPUTER_STATES)[number],
): Promise<void> {
  const computers = none ? [] : computersAt(await nowOf(view), await languageOf(view));
  await tellComputers(view, computers);
  await openSettings(view, "computers");
  await run?.(view);
}

// ---- the projects that two computers have (14.13) ----

/** What a paired computer has, as its own host says it. */
export interface There {
  seq: number;
  projects: Project[];
  plans: Record<string, Plan | null>;
}
/** The made-up hosts of the paired computers, by their `ref`. */
interface FarHandle {
  there: Record<string, There>;
  /** What was asked of them, and each `plan.yield`, also of this computer. */
  log: { computer: string | null; method: string; params: Record<string, unknown> }[];
  /** `plan.yield` is refused with these words, or waits for `letGo`. */
  refuses: string | null;
  waits: boolean;
}
declare global {
  interface Window {
    far?: FarHandle;
  }
}

/** The bridge of the tests knows this computer alone: this answers for the paired ones. */
const setThere = ({ page }: Pick<View, "page">, there: Record<string, There>): Promise<void> =>
  page.evaluate((there) => {
    const real = window.lemonade.call;
    const far: FarHandle = { there, log: [], refuses: null, waits: false };
    window.far = far;
    window.lemonade.call = async (method, params, options) => {
      const computer = options?.computer ?? null;
      if (computer === null && method !== "plan.yield") return real(method, params);
      far.log.push({ computer, method, params });
      await Promise.resolve();
      const { sample, send } = window.harness;
      const own = computer === null ? null : far.there[computer];
      if (method === "plan.yield") {
        if (far.waits) await new Promise((go) => addEventListener("letGo", go, { once: true }));
        if (far.refuses)
          return { ok: false, error: { kind: "conflict", message: far.refuses, code: null } };
        const plans = own ? own.plans : sample.plans;
        const id = String(params["project"]);
        const plan = plans[id];
        if (plan) plans[id] = { ...plan, state: "replaced" };
        if (own && computer) send({ type: "farNews", computer, seq: (own.seq += 1) });
        else send({ type: "news", seq: (sample.state.seq += 1) });
        return { ok: true, result: {} };
      }
      if (!own) return { ok: false, error: { kind: "away", message: "Away.", code: null } };
      const { project, workspace } = params;
      const planOf = (id: unknown) => own.plans[String(id)] ?? null;
      const { seq, projects } = own;
      const lists = { seq, projects, calls: [], requests: [], runs: 0 };
      const answers: Record<string, () => unknown> = {
        "app.state": () => ({ ...lists, ...(project !== undefined && { plan: planOf(project) }) }),
        "plan.show": () => planOf(workspace),
        // Nothing was done in these projects yet: the timeline of Pro asks, and gets no event.
        "app.events": () => ({ seq, events: [], more: false }),
      };
      const answer = answers[method];
      if (!answer) {
        const message = `These computers have no answer to ${method}.`;
        return { ok: false, error: { kind: "unsupported", message, code: null } };
      }
      return { ok: true, result: structuredClone(answer()) };
    };
  }, there);

export const SELF = { computer: "h-00000000000000ff", name: "laptop" };
const REPOSITORIES: Record<string, string> = {
  "w-expense-cli": "e".repeat(40),
  "w-shop-web": "5".repeat(40),
  "w-notes-api": "a".repeat(40),
};
/** The settings with projects that have a repository. */
export const WITH_REPOSITORIES: NonNullable<Shot["open"]> = {
  ...SETTINGS,
  change: (sample) => {
    SETTINGS.change?.(sample);
    for (const one of sample.state.projects ?? []) one.repo = REPOSITORIES[one.id] ?? null;
    sample.plans["w-shop-web"] = null;
  },
};
const FAR_TITLES = {
  en: ["Add a monthly report", "Pay by card"],
  ko: ["월별 보고서 추가", "카드 결제"],
};

/**
 * Two paired computers that are connected and one that was never reached. The first has a plan of two
 * projects, one of which has a plan here too, and does not have the third. The one with the long name
 * has a plan of the first project as well.
 */
export async function pairProjects(
  view: View,
  titles?: (typeof FAR_TITLES)["en"],
): Promise<Computer[]> {
  const now = await nowOf(view);
  const [report, pay] = titles ?? FAR_TITLES[await languageOf(view)];
  const computers = [
    computer("macbook-air", 11, { seen: now }),
    computer("build-server", 13, { state: "away", seen: null }),
    computer(LONG_COMPUTER, 15, { seen: now }),
  ];
  const has = (id: string) => project(id, { repo: REPOSITORIES[id] ?? null });
  const planned = (id: string, title = "") => plan(`${id}-there`, [], { workspace: id, title });
  const [air, , long] = computers;
  await setThere(view, {
    [air!.ref]: {
      seq: 1,
      projects: [has("w-expense-cli"), has("w-shop-web")],
      plans: {
        "w-expense-cli": planned("w-expense-cli", report),
        "w-shop-web": planned("w-shop-web", pay),
      },
    },
    [long!.ref]: {
      seq: 1,
      projects: [has("w-expense-cli")],
      plans: { "w-expense-cli": planned("w-expense-cli", report) },
    },
  });
  await tellPaired(view, computers);
  for (const { ref } of [air!, long!]) await view.send({ type: "farNews", computer: ref, seq: 1 });
  return computers;
}
/** Tells the computers together with the name this one has on them. */
export const tellPaired = (view: Pick<View, "send">, computers: Computer[]): Promise<void> =>
  view.send({ type: "computers", computers, offer: null, self: SELF });
/** `plan.yield` is refused or waits from now on. */
export const onYield = (
  { page }: Pick<View, "page">,
  change: Partial<Pick<FarHandle, "refuses" | "waits">>,
): Promise<void> => page.evaluate((change) => void Object.assign(window.far!, change), change);
/** What was asked of the paired computers so far, and each `plan.yield`. */
export const farLog = ({ page }: Pick<View, "page">): Promise<FarHandle["log"]> =>
  page.evaluate(() => window.far!.log);

const REFUSED = {
  en: "A paired computer can only choose its own plan in place of this one.",
  ko: "페어링한 컴퓨터에서는 그 컴퓨터의 계획으로만 바꿀 수 있습니다.",
};
const projectsIn = ({ page }: View) => page.locator(".settings-projects");
const KEEP_HERE = /^(Keep the plan of this computer|이 컴퓨터의 계획 유지)$/;
const KEEP_THERE = /^(Keep the plan of macbook-air|macbook-air의 계획 유지)$/;
const DO_KEEP = /^(Keep|유지)$/;
const choose = async (view: View, name: RegExp) => {
  await projectsIn(view).getByRole("button", { name }).first().click();
  await projectsIn(view).locator(".settings-question").scrollIntoViewIfNeeded();
};

/** Each state of the part, from the page as it opens with what `pairProjects` tells. */
export const PROJECT_STATES: readonly {
  name: string;
  run?: (view: View, computers: Computer[]) => Promise<unknown>;
}[] = [
  { name: "projects" },
  { name: "projects-keep-here", run: (view) => choose(view, KEEP_HERE) },
  { name: "projects-keep-there", run: (view) => choose(view, KEEP_THERE) },
  {
    name: "projects-keep-long",
    run: (view) => choose(view, new RegExp(`Keep the plan of ${LONG_COMPUTER}|${LONG_COMPUTER}의`)),
  },
  {
    name: "projects-keeping",
    run: async (view) => {
      await onYield(view, { waits: true });
      await choose(view, KEEP_HERE);
      await projectsIn(view).getByRole("button", { name: DO_KEEP }).click();
    },
  },
  {
    name: "projects-kept",
    run: async (view) => {
      await choose(view, KEEP_HERE);
      await projectsIn(view).getByRole("button", { name: DO_KEEP }).click();
      await projectsIn(view)
        .getByText(/^(The plan is on this computer\.|계획은 이 컴퓨터에 있습니다\.)$/)
        .waitFor();
    },
  },
  {
    name: "projects-refused",
    run: async (view) => {
      const refuses = REFUSED[await languageOf(view)];
      await onYield(view, { refuses });
      await choose(view, KEEP_HERE);
      await projectsIn(view).getByRole("button", { name: DO_KEEP }).click();
      await view.page.getByText(refuses).waitFor();
    },
  },
  {
    name: "projects-away",
    run: async (view, computers) => {
      const seen = await nowOf(view);
      await tellPaired(
        view,
        computers.map((one) => (one.seen === null ? one : { ...one, state: "away", seen })),
      );
      await projectsIn(view).getByRole("button").first().waitFor({ state: "detached" });
    },
  },
];

/** Opens the page with the projects of two computers in one of its states. */
export async function openProjects(
  view: View,
  { run }: (typeof PROJECT_STATES)[number] = {} as (typeof PROJECT_STATES)[number],
  titles?: (typeof FAR_TITLES)["en"],
): Promise<Computer[]> {
  const computers = await pairProjects(view, titles);
  await openSettings(view, "computers");
  // Both computers were asked for their plans.
  await projectsIn(view).getByRole("button").nth(3).waitFor();
  await run?.(view, computers);
  return computers;
}

// ---- what opens in a page of the settings, and the line of a newer version ----

/** Its page with one computer in each state. The window has a text of its own for the reason of the host. */
async function openPaired(view: View, name: string): Promise<void> {
  const { none, run } = COMPUTER_STATES.find((state) => state.name === name)!;
  const computers = none ? [] : computersAt(await nowOf(view));
  const why = refusal("computer.why.key", { name: "studio" });
  await tellComputers(
    view,
    computers.map((one) => (one.why ? { ...one, why } : one)),
  );
  await openSettings(view, "computers");
  await run?.(view);
}
/** A page with what one of its buttons opened. Lite has the same dialog. */
const opened = (
  name: string,
  page: Page,
  before: (view: View) => Promise<unknown>,
  answers: OpenOptions["answers"] = {},
): Shot => ({
  ...{ name: `pro-${name}`, draft: `pro:settings:${page}` },
  open: { ...SETTINGS, answers: { ...SETTINGS.answers, ...answers } },
  before,
});

/**
 * Windows with controls that no other window has. No draft was drawn for them: each stands beside the
 * page it belongs to.
 */
export const OPENED: Shot[] = [
  opened("wait-asked", "general", async (view) => {
    await openSettings(view, "general");
    const until = view.page.getByRole("radio", { name: /^(Until I answer|답할 때까지)$/ });
    // It is chosen only after the yes.
    await until.click({ force: true });
    await view.page.locator(".wait-ask").waitFor();
  }),
  opened("rule-new", "rules", async (view) => {
    await openSettings(view, "rules");
    await press(view, /^(Add a rule|규칙 추가)$/);
    await view.page.locator(".settings-rule").waitFor();
  }),
  opened(
    "removal",
    "about",
    async (view) => {
      await openSettings(view, "about");
      await press(view, /^(Remove LEMON…|LEMON 제거…)$/);
      await view.page.locator(".settings-removal").waitFor();
    },
    { removal: { result: REMOVAL } },
  ),
  ...["list", "offer", "join", "again", "remove"].map((state) =>
    opened(`computers-${state}`, "general", (view) => openPaired(view, state)),
  ),
  ...PROJECT_STATES.slice(0, 2).map((state): Shot => ({
    ...{ name: `pro-computers-${state.name}`, draft: "pro:settings:general" },
    open: WITH_REPOSITORIES,
    // The titles of the plans are the person's own words, in every language of the window.
    before: (view) => openProjects(view, state, FAR_TITLES.en),
  })),
  ...(["found", "failed"] as const).map((state): Shot => ({
    ...{ name: `pro-newer-${state}`, draft: "pro:ask" },
    before: (view) => view.send({ type: "update", update: NEWER[state] }),
  })),
];

export const SHOTS: Shot[] = [
  ...[...SETUP, ...WINDOWS, ...UNDRAWN, ...REPAIRED, ...OPENED],
  ...PIECES,
];
