// The screens of chapters 13 and 14 of docs/desktop.md with the real host, as two stories: a person
// who sets LEMON up and calls it, and a day of work with its requests, its ends and what goes wrong.
// Each scene begins where the one before it stood, and has the draft it is put beside. What a scene
// needs of the computer is in its story (real.mjs).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { act, hostIs } from "../e2e/app.mjs";
import { SHOTS as LITE } from "../ui/lite/table.ts";
import { codeOf } from "../ui/pro/code.ts";
import { addressOf, sampleOf } from "../ui/sample.ts";
import { openSettings } from "../ui/setup/table.ts";
import { letGo } from "./view.mjs";

const PAGES = ["general", "agents", "rules", "data", "about"];
const MODES = ["lite", "pro"];
const CLAUDE = "claude-code";
const FIRST = "first-call";
const LIMITS = "budget-limits";
const SPEED = "report-speed";

/**
 * `how` is what was done since the scene before. A state that passes by itself has `lasts`, what must
 * still be there after the last picture, and `held` when the host stands still for its pictures.
 */
const scene = (name, draft, how, reach, { lasts, held = false } = {}) => ({
  name: `real-${name}`,
  ...{ draft, how, reach, lasts, held },
});
/** A state that both modes show: reached in Lite, and the switch to Pro after it. */
const inBoth = (name, draft, how, reach) => [
  scene(`${name}-lite`, `lite:${draft}`, how, async (story) => {
    await story.set({ mode: "lite" });
    await reach(story);
  }),
  scene(`${name}-pro`, `pro:${draft}`, "the mode set to Pro", ({ set }) => set({ mode: "pro" })),
];

const noDialog = ({ page }) => page.getByRole("dialog").waitFor({ state: "detached" });
const nextSetup = ({ page }) => page.locator(".setup footer button").last().click();
const openCard = ({ page }) => page.locator(".asks-foot").first().waitFor();
const notice = ({ page }) => page.locator(".ui-notice").waitFor();
const noNotice = ({ page }) => page.locator(".ui-notice").waitFor({ state: "detached" });

// ---- the first setup --------------------------------------------------------------------------

export const SETUP = [
  scene("setup-mode", "setup:mode:lite", "started with an empty data folder", ({ page }) =>
    page.locator(".setup-cards").waitFor(),
  ),
  scene("setup-agents", "setup:agents:lite", "click Next", async (story) => {
    await nextSetup(story);
    await story.page.locator(".setup-lines, .setup-table").waitFor();
  }),
  scene(
    "trust",
    "lite:trust",
    "click Connect and open, nobody trusted the hooks",
    async (story) => {
      await nextSetup(story);
      await notice(story);
    },
  ),
  scene("start", "lite:start", "close the notice", async (story) => {
    await story.page.locator(".ui-notice button").last().click();
    await noNotice(story);
  }),
  scene("first-call", "lite:free", "the hook of a first call of Claude Code", async (story) => {
    await story.hook(CLAUDE, FIRST, "UserPromptExpansion");
    await story.page.locator(".lite").waitFor();
  }),
  ...MODES.flatMap((mode) =>
    PAGES.map((name) =>
      scene(
        `settings-${name}-${mode}`,
        `${mode}:settings:${name}`,
        `the settings opened in ${mode === "pro" ? "Pro" : "Lite"}, the page ${name}`,
        async (story) => {
          await story.page.keyboard.press("Escape");
          await noDialog(story);
          await story.set({ mode });
          await openSettings(story, name);
        },
      ),
    ),
  ),
];

// ---- a day of work ----------------------------------------------------------------------------

const PROJECT = "w-expense-cli";
/** The file whose checks are looked at. */
const CHECKED = "src/report/totals.mjs";
/** A file whose name has 80 letters. */
const LONG_FILE = `src/${"a-file-with-a-name-that-is-longer-than-any-column-of-the-window-".padEnd(76, "x")}.mjs`;
/** The most letters the host takes: the longest texts of the sample have one more (8.5). */
const MOST = { name: 40, now: 60 };
const MANY = 10_000;

/** The files of the made-up project as programs that use each other as its map says. */
export function seeds() {
  const { files, used, tests } = codeOf(PROJECT);
  const names = new Map(files.map((file) => [file, new Set()]));
  for (const from of Object.values(used))
    for (const [file, symbols] of Object.entries(from))
      for (const symbol of symbols) names.get(file)?.add(symbol);
  const up = (file) => "../".repeat(file.split("/").length - 1) || "./";
  const text = (file) => {
    const uses = Object.entries(used[file] ?? {});
    const lines = [
      ...uses.map(([of, symbols]) => `import { ${symbols.join(", ")} } from "${up(file)}${of}";`),
      ...[...names.get(file)].map((name) => `export function ${name}(value) {\n  return value;\n}`),
      ...uses.map(([, symbols]) => `void [${symbols.join(", ")}];`),
    ];
    return `${lines.join("\n")}\n`;
  };
  const test = (about) =>
    `import test from "node:test";\n${about ? `import "../${about}";\n` : ""}test("it works", () => {});\n`;
  const about = { name: "expense-cli", type: "module", scripts: { test: "node --test" } };
  return {
    ...Object.fromEntries(files.map((file) => [file, text(file)])),
    ...Object.fromEntries(tests.map(([file, of]) => [file, test(of)])),
    "package.json": `${JSON.stringify(about, null, 2)}\n`,
    "README.md": "# expense-cli\n",
  };
}

/** The plan of a line of Lite as an agent sends it, and what the agent reports of it then. */
export function planOf(name) {
  const shot = LITE.find((one) => one.name === name);
  const sample = sampleOf(addressOf(shot.draft), "en");
  shot.open?.change?.(sample);
  const plan = sample.plans[PROJECT];
  const steps = plan.steps.filter(({ state }) => state !== "dropped");
  const known = new Set(steps.map(({ id }) => id));
  const features = plan.features
    .map(({ id, name }) => ({
      name: name.slice(0, MOST.name),
      steps: steps
        .filter(({ feature }) => feature === id)
        .map(({ id, name, size, after }) => ({
          ...{ id, name, size },
          after: after.filter((one) => known.has(one)),
        })),
    }))
    .filter((feature) => feature.steps.length > 0);
  const reports = steps.flatMap(({ id, state, now, share }) => {
    if (state === "done") return [{ op: "done", step: id }];
    if (state !== "doing") return [];
    const said = { op: "now", step: id, text: (now ?? "").slice(0, MOST.now) };
    return [{ op: "start", step: id }, share === null ? said : { ...said, share }];
  });
  return { input: { title: plan.title, features }, reports };
}

/** The agent of the day sends a plan and what it did of it. */
async function plans({ work, claude, page }, name, more = {}) {
  const { input, reports } = planOf(name);
  await work.plans(claude, "plan.set", { plan: { ...input, ...more } });
  for (const report of reports) await work.plans(claude, "plan.report", { changes: [report] });
  await page.locator("[data-block]").nth(5).waitFor();
}

const mapTools = ({ page }) => page.locator(".pro-centre .ui-tools");
/** Activity, changes and checks, as the draft of the checks has them. */
async function switchLayers(story) {
  for (const at of [0, 1, 3]) await mapTools(story).locator(".ui-toggle").nth(at).click();
}
const mapStands = ({ page }) => page.locator(".pro-centre [data-path]").first().waitFor();

async function openTask({ page }) {
  await letGo(page);
  await page.keyboard.press("Control+n");
  await page.getByRole("dialog").waitFor();
}

export const DAY = [
  scene("call", "lite:free", "a conversation calls and changes a file", async (story) => {
    story.claude = await story.work.talk(CLAUDE, LIMITS);
    await story.claude.asked("Add monthly budget limits");
    await story.claude.writes("src/budget.mjs", "export const budgetLeft = () => 0;\n");
    await story.page.locator("[data-block]").first().waitFor();
  }),
  scene(
    "plan",
    "lite:run",
    "Codex calls too, Claude Code sends the plan of the draft",
    async (story) => {
      story.codex = await story.work.talk("codex", SPEED);
      await story.codex.asked("Speed up report for 5 years");
      const names = ["readMonth", "append", "readLimits"];
      const text = names.map((name) => `export const ${name} = () => [];\n`).join("");
      await story.codex.writes("src/io/store.mjs", text);
      await plans(story, "lite-run");
    },
  ),
  scene("pro", "pro:calm", "the mode set to Pro", async (story) => {
    await story.set({ mode: "pro" });
    await mapStands(story);
  }),
  scene("events", "pro:events", "click the tab Events", ({ page }) =>
    page.locator("#timeline-tab-events").click(),
  ),
  scene("map-names", "pro:names", "click Timeline and Names", async ({ page }) => {
    await page.locator("#timeline-tab-timeline").click();
    await page.locator(".pro-centre").getByRole("radio").nth(0).click();
  }),
  scene(
    "map-checks",
    "pro:checks",
    "the checks run, click Files, a file and Checks",
    async (story) => {
      await story.page.locator(".pro-centre").getByRole("radio").nth(1).click();
      await story.checks(CHECKED);
      await story.page.locator(`.pro-centre [data-path="${CHECKED}"]`).first().click();
      await switchLayers(story);
    },
  ),
  scene("ask-pro", "pro:ask", "Claude Code asks for a command", async (story) => {
    await switchLayers(story);
    await story.asks(CLAUDE, LIMITS, "PermissionRequest", {}, "a command");
    await story.page.locator("#pro-side-tab-requests").click();
    await openCard(story);
  }),
  scene("ask-lite", "lite:ask", "the mode set to Lite", async (story) => {
    await story.set({ mode: "lite" });
    await openCard(story);
  }),
  ...inBoth(
    "terminal",
    "terminal",
    "Codex asks, and its request goes to the terminal",
    async (story) => {
      await story.quiet();
      const approval = await story.asks("codex", SPEED, "PermissionRequest");
      const given = { approval, decision: "terminal", change: "to-the-terminal" };
      await story.work.client.rpc("approval.decide", given);
      await story.page.locator(".asks-rest").first().waitFor();
    },
  ),
  ...inBoth("cursor", "cursor", "Cursor calls and wants a risky command", async (story) => {
    // Codex goes on in its terminal, and its request is over.
    await story.codex.done();
    await story.quiet();
    const place = { workspace_roots: [story.work.repo] };
    await story.hook("cursor", "usage-guide", "beforeSubmitPrompt", place);
    const command = "git push --force origin main";
    await story.asks("cursor", "usage-guide", "beforeShellExecution", { ...place, command });
    await openCard(story);
  }),
  ...inBoth("ended", "ended", "the conversation of Claude Code ends", async (story) => {
    await story.quiet();
    await story.hook(CLAUDE, LIMITS, "SessionEnd", { reason: "prompt_input_exit" });
    await notice(story);
  }),
  scene("called-again", "lite:run", "the same conversation calls again", async (story) => {
    await story.set({ mode: "lite" });
    await story.hook(CLAUDE, LIMITS, "UserPromptExpansion");
    await noNotice(story);
  }),
  ...inBoth("cleared", "cleared", "the conversation is cleared", async (story) => {
    await story.hook(CLAUDE, LIMITS, "SessionEnd", { reason: "clear" });
    await story.hook(CLAUDE, "after-clear", "SessionStart", { source: "clear" });
    await notice(story);
  }),
  ...inBoth("long", "long", "a plan and a file with the longest names", async (story) => {
    await story.hook(CLAUDE, LIMITS, "UserPromptExpansion");
    await story.claude.writes(LONG_FILE, "export const long = 80;\n");
    const { client, project } = story.work;
    const { id } = await client.rpc("plan.show", { workspace: project });
    await plans(story, "lite-long", { replace: id });
  }),
  scene("nogit", "pro:nogit", "a folder without git opened, press Ctrl+N", async (story) => {
    await story.opens("notes", (root) => writeFileSync(join(root, "notes.mjs"), "export {};\n"));
    await mapStands(story);
    await openTask(story);
  }),
  scene("empty", "pro:empty", "press Escape, an empty folder opened", async (story) => {
    await story.page.keyboard.press("Escape");
    await noDialog(story);
    await story.opens("empty", () => {});
    await story.page.locator(".map-nothing").waitFor();
  }),
  scene(
    "reading",
    "pro:reading",
    `a repository of ${MANY} files opened`,
    async (story) => {
      await story.opens("large", (root, git) => {
        for (let i = 0; i < MANY; i++) {
          const file = join(root, `src/part-${i % 100}/file-${i}.ts`);
          if (i < 100) mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, `export const value${i} = ${i};\n`);
        }
        git("init", "-q", "-b", "main");
        git("add", "-A");
      });
      await story.page.locator(".map-reading").waitFor();
    },
    { lasts: ".map-reading", held: true },
  ),
  scene(
    "lost",
    "pro:lost",
    "the first project opened, the host killed, and the system starts none",
    async (story) => {
      await story.set({ project: story.work.project });
      await mapStands(story);
      await story.kill();
    },
    { lasts: ".ui-notice:not(:has(.ui-button))" },
  ),
  scene("stopped", "pro:stopped", "five seconds later", ({ page }) =>
    page.locator(".ui-notice .ui-button").first().waitFor(),
  ),
  scene("silent", "pro:stopped", "after five starts that failed", ({ page }) =>
    hostIs(page, "failed", 60_000),
  ),
  scene("back", "pro:calm", "the system starts hosts again, click Start again", async (story) => {
    story.revive();
    await story.page.locator(".ui-notice button").first().click();
    await hostIs(story.page, "ready");
  }),
  scene("work", "pro:work", "press Ctrl+N, type a task, click Start", async (story) => {
    const { page } = story;
    const reply = await act(page, { do: "connect", agents: [CLAUDE, "codex"] });
    if (!reply.ok || reply.result.failed.length > 0) throw new Error(JSON.stringify(reply));
    await openTask(story);
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("Let list print its entries as JSON.");
    await dialog.locator("footer button").last().click();
    await noDialog(story);
    await page.locator(".start-talk li").nth(1).waitFor();
  }),
  scene("closing", "pro:closing", "click the button that closes the window", async (story) => {
    await story.page.locator(".ui-title button").last().click();
    await story.page.getByRole("dialog").waitFor();
  }),
  scene("work-stopped", "pro:work", "press Escape, click Stop", async (story) => {
    const { page } = story;
    await page.keyboard.press("Escape");
    await noDialog(story);
    await page.locator(".start-work .ui-button").nth(1).click();
    await page.locator('.start-state[data-state="stopped"]').waitFor();
  }),
];
