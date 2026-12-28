// The lines of this part for `tests/ui/table.ts`: the first setup, the settings, the line under the
// title bar, the card of versions that do not fit and the question before the window closes.
import type { AgentState } from "../../../shared/bridge.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { ApprovalRule } from "../../../shared/session.ts";
import { connect } from "../../../ui/l10n/connect.ts";
import { work } from "../../../ui/l10n/work.ts";
import type { OpenOptions, View } from "../harness.ts";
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

const PAGE_NAMES: Record<Page, RegExp> = {
  general: /^(General|일반)$/,
  agents: /^(Agents|에이전트)$/,
  rules: /^(Rules|규칙)$/,
  data: /^(Records|기록)$/,
  about: /^(About|정보)$/,
};

/** Opens the settings at a page, as the drafts show it: of the agents the first one is unfolded. */
export async function openSettings({ page }: Pick<View, "page">, name: Page): Promise<void> {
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
      await view.send({ type: "closing", running: 1 });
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

/** Two files stay as they were, because their folder may not be written. */
const withFailure = async (view: View) => {
  await toAgents(view);
  const reason = await sayTo(view, connect["connect.problem.readOnly"]);
  const agents = await view.page.evaluate(() =>
    structuredClone(window.harness.sample.agents).map((one) => ({
      ...one,
      connected: one.agent === "codex" ? ("part" as const) : ("yes" as const),
    })),
  );
  const failed = ["~/.codex/config.toml", "~/.codex/hooks.json"].map((path) => ({
    agent: "codex",
    path,
    reason,
  }));
  await view.answer("connect", { result: { agents, failed } });
  await view.page.getByRole("button", { name: /^(Connect and open|연결하고 열기)$/ }).click();
  await view.page.locator(".setup-problems li").first().waitFor();
  await view.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await view.page.mouse.move(0, 0);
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
  await page.getByText(/^(Remove from this list|이 목록에서 빼기)$/).click();
  await page.getByRole("menu").nth(1).getByText("shop-web").click();
  await page.locator(".ui-notice").waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(700, 600);
};
const NARROW = { width: 480, height: 900 };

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

export const SHOTS: Shot[] = [...SETUP, ...WINDOWS, ...UNDRAWN, ...PIECES];
