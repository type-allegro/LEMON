// The nine steps of docs/extension.md section 26.1, each through what a person uses: the window's
// buttons and composer, notifications, CodeLens, tabs and the terminal of VS Code.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { sleep, until } from "./vscode.mjs";

const COMPOSER = ".session-composer textarea";

/** The words of the session window, one line each. */
const windowWords = async (s) => (await s.w.words("session")) ?? "";

/** The session a start made: the newest of the tool that was not there before. */
async function newSession(s, tool, known) {
  const said = new Set();
  return until(`a ${tool} session`, async () => {
    // A start that is refused says why in a notification, which leaves by itself.
    for (const { text } of await s.w.toasts())
      if (!said.has(text)) {
        said.add(text);
        s.note(`VS Code says: ${text}`);
      }
    return (await s.sessions()).find((x) => x.tool === tool && !known.has(x.id));
  });
}

const known = async (s) => new Set((await s.sessions()).map((x) => x.id));

/** Closes the tabs of the work before, as a tidy person does, with LEMON's window at the front. */
async function tidy(s) {
  await s.lemon();
  await s.w.command("View: Close Other Editors in Group");
  await until("the other tabs to close", async () => {
    const tabs = await s.w.page('document.querySelectorAll(".tabs-container .tab").length');
    return tabs === 1;
  });
  await sleep(400);
}

/** Closes every editor but LEMON's, so the window has the whole width again. */
async function lemonAlone(s) {
  await s.lemon();
  await s.w.command("View: Close Editors in Other Groups");
  await until("LEMON alone", async () => (await s.w.groups()).length === 1);
  await sleep(500);
}

const sidebar = (s) => s.w.locate("workbench", { css: ".part.sidebar" });

async function hideSidebar(s) {
  if (await sidebar(s)) await s.w.key("ctrl+b");
  await sleep(500);
}

// ------------------------------------------------------------------------------------- 1: the window

async function step1(s) {
  const { w } = s;
  // The first run of LEMON in a profile opens its window by itself; later ones open it by its key.
  await until("LEMON's window", () => w.view("session"), 20_000).catch(async () => {
    await s.lemon();
    await until("LEMON's window", () => w.view("session"));
  });
  await until("the code flow of the folder", async () =>
    (await windowWords(s)).includes(`Entry ${s.names.entry}`),
  );
  const start = await windowWords(s);
  s.check(
    "the window opens on this folder",
    ["what agents do in", "No agent is working in"].some((words) =>
      start.includes(`${words} ${s.names.folder}`),
    ),
  );
  s.check("no session is there before the first one", (await s.sessions()).length === 0);

  // The profile the window runs in, from the Manage menu of VS Code.
  await w.click("workbench", { css: ".activitybar .codicon-settings-view-bar-icon" });
  const profile = await until("the Manage menu", () =>
    w.page(
      '[...document.querySelectorAll(".monaco-menu .action-label")].map((e) => e.innerText.trim()).find((t) => /^Profile/.test(t))',
    ),
  );
  s.check("VS Code runs in the profile LEMON Demo", profile.includes("LEMON Demo"), profile);
  await s.frame("01-profile", { rest: false });
  await w.key("escape");
  await s.frame("02-start");

  // Connect: the button of the start screen for Claude Code, Manage for the two others. The first run
  // of LEMON in a profile has it in its three steps, a later one in the row of the agents that are
  // not connected.
  s.state.agentsBefore = s.agentState();
  const connects = [
    { css: ".session-connect-list button", has: "Connect" },
    { css: ".session-start-tool button", label: "Connect Claude Code" },
  ];
  const connect = await until("Connect on the start screen", async () => {
    for (const button of connects) if (await w.locate("session", button)) return button;
    return null;
  });
  await w.click("session", connect);
  await until("Claude Code connected", async () =>
    existsSync(join(s.folder, ".claude", "settings.local.json")),
  );
  await until("Manage", () => w.locate("session", { css: "button", text: "Manage" }));
  for (const tool of ["Codex", "Cursor"]) {
    await sleep(600);
    await s.clearToasts();
    await w.click("session", { css: "button", text: "Manage" });
    await w.click("workbench", { css: ".quick-input-widget .monaco-list-row", has: tool });
    await until(`${tool} connected`, async () =>
      (await w.toasts()).some((t) => t.text.includes(tool)),
    );
  }
  await sleep(600);
  await s.clearToasts();
  await w.click("session", { css: "button", text: "Manage" });
  const rows = await until("the agents and their state", async () => {
    const found = await w.page(
      '[...document.querySelectorAll(".quick-input-widget .monaco-list-row")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())',
    );
    return found.length === 3 && !found.some((row) => /Not connected/.test(row)) ? found : null;
  });
  s.check("Claude Code, Codex and Cursor are connected", true, rows.join(" | "));
  await s.frame("03-connect", { rest: false });
  await w.key("escape");
  await sleep(300);

  // The banner about /hooks is for a Codex a person starts; the demo starts Codex from LEMON.
  await w.click("session", { css: ".session-banner button", text: "Done" });
  await sleep(400);

  // The map of the code, before any agent has worked.
  await w.click("session", { css: "button", text: "Open map" });
  await until("the map", async () => /Back to /.test(await windowWords(s)));
  await sleep(1200);
  await s.frame("04-map");
  await w.click("session", { css: "button", has: "Back to" });
  await until("the start screen", () => w.locate("session", { css: COMPOSER }));
}

// -------------------------------------------------- 2, 3 and 4: one session of Claude Code in this folder

/** The command the task asks for and the person refuses. */
const INSTALL = /npm (i|install|add)\b/;

/** Answers a question by its option with `text`, or in the person's own words when it has none. */
async function answerWith(s, text) {
  if (await s.w.locate("session", { css: ".ap-card .ap-options button", has: text })) {
    await s.press(".ap-options button", { has: text });
    return;
  }
  await s.w.click("session", { css: ".ap-card textarea" });
  await s.w.paste(text);
  await s.press("button", { text: "Answer" });
}

async function step2(s) {
  const { w } = s;
  const before = await known(s);
  await hideSidebar(s);
  await w.click("session", { css: COMPOSER });
  await w.paste(s.prompts.task);
  await until("the task in the composer", () =>
    w.locate("session", { css: "button", has: "Start" }),
  );
  await s.frame("05-claude-compose");
  await w.key("ctrl+enter");
  const session = await newSession(s, "claude-code", before);
  s.state.claude = session.id;
  s.check(
    "Start began one Claude Code session",
    session.origin === "driven",
    `session ${session.id}`,
  );

  // It asks before it changes anything: the person decides.
  const question = await s.attend(
    "the question the task asks for",
    async () => {
      const card = await s.card();
      return card?.question ? card : null;
    },
    { leave: /npm test/ },
  );
  s.note(`it asks: ${question.asks}`);
  await s.frame("09-question");
  await answerWith(s, s.names.answer);

  // Its first command: approved (step 3 looks at it, step 2 goes on).
  const first = await s.attend("the request to run npm test", async () => {
    const card = await s.card();
    return card && !card.question && /npm test/.test(card.command) ? card : null;
  });
  s.step = "3";
  await s.frame("10-approve");
  s.step = "2";

  // Two editors beside LEMON: what LEMON follows above, the person's README below.
  await hideSidebar(s);
  await w.openFile(s.names.beside, { side: true });
  await w.openFile("README.md");
  await w.command("View: Move Editor into Group Below");
  await until("three editor groups", async () => (await w.groups()).length === 3);
  const [lemon, top] = await w.groups();
  await w.drag({ x: top.x, y: top.y + 300 }, { x: lemon.x + 1135, y: top.y + 300 });
  await sleep(400);
  await s.press("button.ap-primary");
  s.step = "3";
  s.check("one command approved", true, first.command);
  s.step = "2";

  // The person types while the agent works. LEMON opens each file the agent touches above; the
  // caret stays where it is and no letter is lost.
  const readme = (await w.groups()).find((g) => g.tab === "README.md");
  const writeOn = async () => {
    // A page of an extension tells VS Code within 250 ms that it has the focus. A click on the README
    // before that word leaves LEMON's group the active one: the letters go to the README and Ctrl+S
    // does not. A person's hand is slower.
    await until("VS Code to see the press in LEMON", async () =>
      (await w.groups()).some((g) => g.active && g.x === lemon.x),
    );
    await w.clickAt(readme.x + readme.width / 2, readme.y + readme.height - 60);
    await until("the focus in README.md", () => w.focusInEditor());
    await w.key("ctrl+end");
  };
  await writeOn();
  const words = s.prompts.typed.split(" ");
  const followed = [];
  let typed = "";
  // A real agent reads a file before it changes it, and LEMON opens what it reads as well
  // (docs/extension.md section 6.8). The picture is of a file it has changed.
  let seen = null;
  const changed = async () =>
    (await s.detail(s.state.claude)).events
      .filter((e) => e.kind === "edit")
      .flatMap((e) => e.files.map((path) => path.split("/").pop()));
  await w.type("\n");
  await s.attend(
    "a followed file the agent changed",
    async () => {
      // A calm hand: the first words come at once, the rest once such a file is there.
      const word = typed.length < 14 || seen ? words.shift() : null;
      if (word) {
        await w.type((typed ? " " : "") + word);
        typed += (typed ? " " : "") + word;
      }
      const above = (await w.groups()).find((g) => g.x > lemon.x + 100 && g.tab !== "README.md");
      if (above && above.tab !== basename(s.names.beside) && followed.at(-1) !== above.tab) {
        followed.push(above.tab);
        s.note(`LEMON opened ${above.tab} beside the README, ${typed.length} letters typed`);
      }
      if (!seen && typed.length > 12 && followed.length && followed.at(-1) === above?.tab)
        if ((await changed()).includes(above.tab)) {
          seen = above.tab;
          s.check("the focus stayed in the README", await w.editorFocused());
          await s.frame("07-follow", { rest: false, settle: 700 });
        }
      if (seen) return words.length ? null : followed;
      // It asks for the package before its first change: nothing more comes until step 3 answers.
      const card = await s.card();
      return card && !card.question && INSTALL.test(card.command) ? followed : null;
    },
    { leave: INSTALL, back: writeOn },
  );
  for (const word of words.splice(0)) await w.type(` ${word}`);
  if (!seen) await s.frame("07-follow", { rest: false });
  s.check("LEMON never took the focus from the person's editor", await w.editorFocused());
  await w.key("ctrl+s");
  await until("the README saved", () => s.read("README.md").includes(s.prompts.typed));
  s.check("every letter typed while the agent worked is in the README", true, s.prompts.typed);
  // While the person types, LEMON waits for a pause and then opens the newest file: one is enough.
  s.check(
    "Follow opened what the agent changed",
    seen !== null,
    `${followed.join(", ")}; the agent changed ${[...new Set(await changed())].join(", ")}`,
  );

  // The whole window again: the Now line, the steps with their provenance, plan, risk, tokens.
  await lemonAlone(s);
  // Read before the picture too: the next file LEMON opens beside it folds the context away.
  const wide = await windowWords(s);
  await s.frame("06-claude-window");
  const words2 = wide + (await windowWords(s));
  for (const part of ["DOING", "WHY", "WHERE", "PLAN", "RISK", "TOKENS AND COST", "CHANGES"])
    s.check(`the window shows ${part}`, words2.includes(part));
}

async function step3(s) {
  const { w } = s;
  const before = s.read("package.json");
  const card = await s.attend("the request to install a package", async () => {
    const found = await s.card();
    return found && !found.question && INSTALL.test(found.command) ? found : null;
  });
  await s.frame("10b-risk");
  await w.click("session", { css: COMPOSER });
  await w.paste(s.prompts.denyReason);
  await s.press("button", { has: "Deny" });
  const denied = await until("the denial in the host", async () =>
    (
      await s.h.read("approval.list", { workspace: await s.workspace(), state: "denied" })
    ).approvals.find((a) => INSTALL.test(a.detail.command ?? "")),
  );
  s.check(
    "the denial carries the person's reason",
    denied.reason === s.prompts.denyReason,
    denied.title.text,
  );
  await s.openTerminal();
  await s.run("ls && git --no-pager diff --stat package.json && npm ls");
  await sleep(2500);
  await s.lemon();
  await s.frame("11-deny");
  s.check(
    `the denied command did not run: ${card.command}`,
    !existsSync(join(s.folder, "node_modules")) &&
      !existsSync(join(s.folder, "package-lock.json")) &&
      s.read("package.json") === before,
    "no node_modules, no lock file, package.json unchanged",
  );
  await s.closePanel();
}

/** A message to the shown session of Claude Code, and its event in the journal. */
async function tell(s, text) {
  const { w } = s;
  await w.click("session", { css: COMPOSER });
  await w.key("ctrl+a");
  await w.paste(text);
  await w.key("ctrl+enter");
  return until("the message in the journal", async () =>
    (await s.detail(s.state.claude)).events.findLast(
      (e) => e.kind === "prompt" && e.detail.text === text,
    ),
  );
}

async function step4(s) {
  const { w } = s;
  // A message while the agent is in the middle of its turn.
  const next = await s.attend("the agent's next check", async () => {
    const card = await s.card();
    return card && !card.question && /npm test/.test(card.command) ? card : null;
  });
  const before = (await s.detail(s.state.claude)).session;
  await tell(s, s.prompts.steer);
  s.check(
    "the message reached Claude Code in the middle of its turn",
    before.process?.state !== "idle",
    `the turn was ${before.process?.state}`,
  );
  await s.frame("13-steer");

  // Always allow: the same command does not ask again. A real agent may put another command into the
  // same call; the person allows that one once, and npm test for good when it comes alone.
  let ruled = false;
  const always = async (card) => {
    if (ruled || !card || card.question || card.command.trim() !== "npm test") return;
    ruled = true;
    s.step = "3";
    await s.press("button", { has: "Always allow npm test" });
    const rules = (await s.h.read("approval.rules", { workspace: await s.workspace() })).rules;
    s.check(
      "Always allow npm test is a rule of this folder",
      rules.some((r) => (r.match.commandPrefix ?? []).join(" ") === "npm test"),
    );
    s.step = "4";
  };
  await always(next);
  if (!ruled) await s.answer(next, ", as it is not npm test alone");

  // The map follows the agent to the file the message named.
  await s.attend(s.names.newFile, async () => {
    await always(await s.card());
    return existsSync(join(s.folder, s.names.newFile));
  });
  await w.command("LEMON: Open Project Map");
  await s.tab("Project Map", "map");
  await until("the Project Map", async () =>
    (await w.words("map")).includes(basename(dirname(s.names.newFile))),
  );
  await sleep(1200);
  await s.tab("Project Map", "map");
  await s.frame("14-map-live", { shows: "map" });
  await s.closeTab("Project Map");
  await s.lemon();

  const ruledTests = async () =>
    (
      await s.h.read("approval.list", { workspace: await s.workspace(), state: "approved" })
    ).approvals.filter((a) => a.decidedBy === "rule" && /npm test/.test(a.detail.command ?? ""));
  const turn = async (from) => {
    await always(await s.card());
    const { session, events } = await s.detail(s.state.claude);
    const ran = !from || events.some((e) => e.kind === "command" && e.id > from);
    return ran && session.process?.state === "idle" ? session : null;
  };
  let done = await s.attend("the end of the turn", () => turn(0));
  for (let i = 0; i < 2 && !(await ruledTests()).length; i += 1) {
    s.note("no npm test came by the rule yet: the person asks for one more");
    const { id } = await tell(s, s.prompts.again);
    done = await s.attend("the end of that turn", () => turn(id));
  }
  s.check(
    "Claude Code finished the task",
    done.verification?.state === "passed",
    done.verification?.state,
  );
  s.check(
    "the work is in the file the message asked for",
    existsSync(join(s.folder, s.names.newFile)),
    s.names.newFile,
  );
  s.step = "3";
  const byRule = await ruledTests();
  s.check("the rule answered the next npm test", byRule.length > 0, `${byRule.length} by rule`);
  await lemonAlone(s);
  // The steps of the whole turn, each with where it comes from: its newest rows.
  s.step = "2";
  await newest(s);
  await s.frame("08-steps");
  const told = await windowWords(s);
  s.check(
    "each step says whether it is the agent's claim, LEMON's inference or a fact",
    ["Agent claim", "LEMON inference", "Fact"].every((kind) => told.includes(kind)),
  );
  s.step = "3";
  await w.click("session", { css: "button", has: "Show all events" });
  await until("the rule's line", async () =>
    /Allowed by rule: npm test/.test(await windowWords(s)),
  );
  const listed = await windowWords(s);
  if (/Ran npm (i|install|add)\b.*\(failed\)/.test(listed))
    s.fault("the list says the denied command ran and failed");
  else s.check("the list says the denied command did not run", /Did not run/.test(listed));
  // The list opens at its first event: the person scrolls to the line.
  await w.inView(
    "session",
    `(doc) => [...doc.querySelectorAll(".session-events > li")]
      .find((e) => e.innerText.includes("Allowed by rule: npm test"))
      ?.scrollIntoView({ block: "center" })`,
  );
  await s.frame("12-always-allow");
  await w.click("session", { css: "button", has: "Show steps" }).catch(() => {});
  await newest(s);
  s.step = "4";

  // The person keeps the work: a commit from the terminal.
  await s.openTerminal();
  await s.run(`git add -A && git commit -q -m '${s.names.commit}' && git --no-pager log --oneline`);
  await until("the commit", () => s.git("status", "--porcelain").trim() === "");
  s.state.committed = true;
  await s.closePanel();
}

// ------------------------------------------------------------- 5: an isolated Run of two agents

/** Goes to the session that waits for the person, by the status bar, and gives its card. */
async function waiting(s) {
  const card = await s.card();
  if (card) return card;
  const inStatusBar = (has) =>
    s.w.locate("workbench", { css: ".part.statusbar .statusbar-item", has });
  const item = (await inStatusBar("approval")) ?? (await inStatusBar("question"));
  if (!item) return null;
  await s.w.clickAt(item.x, item.y);
  await sleep(700);
  return s.card();
}

/** Answers what the agents of a Run ask, as the person of the demo. */
async function answerRun(s, pending) {
  if (!pending.length) return;
  const card = await waiting(s);
  if (card) await s.answer(card);
}

const runView = (s) => s.w.view("run");

async function toRun(s) {
  // By the start of its name: the tab "Changes · Run #1" is another one.
  const tab = { css: '.tabs-container .tab[aria-label^="Run #"]' };
  const at = await s.w.locate("workbench", tab);
  if (at) await s.w.clickAt(at.x, at.y);
  else {
    // The tab was closed on the way: the palette opens it, from the list of Runs.
    const row = { css: ".quick-input-widget .monaco-list-row", has: "Run #" };
    const open = () => s.w.locate("workbench", tab);
    for (let asked = 1; !(await open()) && asked <= 3; asked += 1) {
      if (asked > 1) s.note("the list of Runs closed before its row was pressed: opened again");
      await s.w.command("LEMON: Open Run…");
      await until(
        "the Run or the list of Runs",
        async () => (await open()) ?? (await s.w.locate("workbench", row)),
      );
      if (!(await open())) await s.w.click("workbench", row);
      await until("the Run tab in its place", open, 5000).catch(() => undefined);
    }
  }
  await until("the Run tab", () => runView(s));
}

async function step5(s) {
  const { w } = s;
  const { run: words, models } = s.prompts;
  await s.lemon();
  await w.key("alt+n");
  await w.click("session", { css: ".session-composer button", has: "Isolated Run" });
  await w.click("session", { css: COMPOSER });
  await w.key("ctrl+a");
  await w.paste(words.task);
  await w.key("ctrl+enter");
  await until("the New Run form", () => w.locate("session", { css: ".rn-form textarea" }));
  const fill = async (css, nth, text) => {
    if (!text) return;
    await w.click("session", { css: `.rn-form ${css}`, nth });
    await w.key("ctrl+a");
    await w.paste(text);
    await w.key("end");
  };
  await w.click("session", { css: ".rn-form button", has: "Add agent" });
  await until("two agents", () =>
    w.locate("session", { css: ".rn-form .rn-form-agent input", nth: 3 }),
  );
  if (s.real) await fill(".rn-form-agent input", 0, models["claude-code"]);
  await fill(".rn-form-agent input", 1, words["claude-code"]);
  if (s.real) await fill(".rn-form-agent input", 2, models.codex);
  await fill(".rn-form-agent input", 3, words.codex);
  await fill(".rn-form-row input", 0, words.title);
  await s.frame("25-run-form");
  const had = new Set((await s.runs()).map((r) => r.id));
  const head = s.git("rev-parse", "HEAD").trim();
  await w.click("session", { css: ".rn-form button.primary" });
  const run = await until("the Run", async () => (await s.runs()).find((r) => !had.has(r.id)));
  s.state.run = run.id;
  await until("the Run tab", () => runView(s));
  const show = () => s.h.read("coderun.show", { run: run.id });

  // Both agents at work, each in its own worktree: nothing reaches the folder.
  await until(
    "both agents at work",
    async () => {
      const list = (await s.sessions()).filter((x) => x.run === run.id);
      if (list.length === 2 && list.some((x) => x.counts.edits > 0)) return list;
      // A real agent may ask before its first edit.
      if (s.real) await answerRun(s, await s.pending());
      return null;
    },
    s.long,
  );
  await toRun(s);
  await s.frame("26-run-working");
  s.check(
    "nothing reached the folder while they work",
    s.git("status", "--porcelain").trim() === "",
  );

  // Codex in its own session: at work, then asking, then its plan and steps.
  const mine = (await s.sessions()).filter((x) => x.run === run.id);
  const codex = mine.find((x) => x.tool === "codex");
  s.state.codex = codex.id;
  s.state.claudeRun = mine.find((x) => x.tool === "claude-code").id;
  await selectCodex(s);
  await s.frame("15-codex-window");
  const asks = await until(
    "what Codex asks",
    async () => {
      const list = await s.pending();
      // A question has no title: it is answered on the way.
      const its = list.find((a) => a.session === codex.id && a.title);
      if (its) return its;
      await answerRun(s, list);
      const { session } = await s.detail(codex.id);
      return ["idle", "ended"].includes(session.process?.state ?? session.state) ? {} : null;
    },
    s.long,
    500,
  );
  if (asks.id) {
    await selectCodex(s);
    // The window goes to the session that asked last: a person selects Codex again.
    const its = await until(
      "the card of Codex",
      async () => {
        const card = await s.card();
        if (card?.asks.startsWith("Codex")) return card;
        await selectCodex(s);
        return null;
      },
      s.long,
      1000,
    );
    await s.frame("16-codex-approval");
    s.check("Codex asks before it runs a command", true, asks.title.text);
    await s.answer(its);
  } else s.note("Codex asked for nothing in its worktree");

  // Both end; their work is merged and verified before anything is offered. Each file that both
  // changed asks for itself, and a merge that fails the tests goes back to an agent, twice at most.
  let asked = false;
  let repairs = 0;
  const press = async (has) => {
    await toRun(s);
    await w.click("run", { css: ".rn-conflict-actions button", has });
    await sleep(1500);
  };
  const merged = await until(
    "the merged and verified result",
    async () => {
      const now = await show();
      if (now.state === "verified" || now.stage === "approve") return now;
      const works = now.agents.some((a) => ["merging", "fixing"].includes(a.state));
      if (
        !works &&
        now.merge.state === "conflict" &&
        now.merge.conflicts.some((c) => c.choice === null && !c.resolved)
      ) {
        if (!asked) {
          await toRun(s);
          await s.frame("27-run-conflict");
          s.check(
            "a file both agents changed stops the Run and asks",
            now.merge.conflicts.length > 0,
            now.merge.conflicts.map((c) => c.path).join(", "),
          );
          asked = true;
        }
        await press("to merge both");
        return null;
      }
      if (!works && now.block === "verifyFailed" && repairs < 2) {
        repairs += 1;
        s.note(
          `the merged result failed ${now.verification?.command}: an agent is asked to fix it`,
        );
        await press("to fix");
        return null;
      }
      await answerRun(s, await s.pending());
      return now.state === "blocked" && now.merge.state !== "conflict" ? now : null;
    },
    s.long * 2,
    500,
  );
  if (merged.state === "blocked") throw new Error(`The Run is blocked: ${merged.block}`);
  s.check(
    "the merged result passed the project's tests",
    merged.verification?.passed === true,
    `${merged.verification?.command}: ${merged.verification?.testsPassed} passed`,
  );
  await selectCodex(s);
  await s.frame("17-codex-steps");
  await toRun(s);
  await s.frame("28-run-verified");
  s.check(
    "nothing reached the folder before Approve",
    s.git("status", "--porcelain").trim() === "",
  );

  // Approve: the files first, then one question, then the folder has them.
  await w.click("run", { css: ".rn-footer button", has: "Approve and apply" });
  await until("the files of the Run", () =>
    w.locate("changes", { css: ".ch-footer button", has: "Apply to" }),
  );
  await s.frame("28b-run-review");
  const apply = { css: ".ch-footer button", has: "Apply to" };
  const button = await w.locate("changes", apply);
  await w.clickAt(button.x, button.y);
  await w.confirm("Apply to");
  // Pressed once more at once, as an impatient person does.
  await w.clickAt(button.x, button.y);
  const applied = await until("the applied Run", async () => {
    const now = await show();
    return now.applied ? now : null;
  });
  const wrote = s.git("status", "--porcelain", "-uall").trim().split("\n");
  s.check(
    "Approve wrote the files of the Run into the folder",
    applied.applied.files.length === wrote.length,
    applied.applied.files.join(", "),
  );
  const stamps = () =>
    applied.applied.files.map(
      (f) => statSync(join(s.folder, f), { throwIfNoEntry: false })?.mtimeMs,
    );
  const first = JSON.stringify(stamps());

  // What the second press did: a second question is answered like the first one.
  const said = new Set();
  for (let i = 0; i < 12; i++) {
    if (await w.question("Apply to")) said.add("it asked again and was confirmed again");
    for (const toast of await w.toasts()) said.add(toast.text);
    await sleep(250);
  }
  const { events } = await s.h.read("coderun.events", { run: run.id, after: 0, limit: 1000 });
  s.check(
    "Approve pressed twice applied once",
    events.filter((e) => e.kind === "run.approved").length === 1 &&
      JSON.stringify(stamps()) === first,
    [...said].join(" / "),
  );
  const parts = ["codex", "claude-code"].map((tool) => s.names.run[tool]);
  s.check(
    "the parts of both agents are in the folder",
    parts.every(({ file, text }) => s.has(file) && s.read(file).includes(text)),
    parts.map(({ file, text }) => `${text} in ${file}`).join(", "),
  );
  await toRun(s);
  await s.frame("29-run-applied", { toasts: true });
  await s.clearToasts();
  await s.openTerminal();
  await s.run(`npm test && git add -A && git commit -q -m '${s.names.run.commit}'`);
  await until("the commit", () => s.git("status", "--porcelain").trim() === "", 60_000);
  s.check(
    "HEAD moved once, by the person",
    s.git("rev-list", "--count", `${head}..HEAD`).trim() === "1",
  );
  await s.closePanel();
}

// ------------------------------------------------------------------ 6: a part done with Cursor

/** The newest rows of the shown session, by the button that counts them, when the list is above. */
async function newest(s) {
  const below = await s.w.locate("session", { css: ".session-timeline-new" });
  if (!below) return;
  await s.w.clickAt(below.x, below.y);
  await sleep(500);
}

/** Opens a session from the list of the window, by words of its row or of the part `css` of it. */
async function select(s, has, css = ".session-row") {
  await s.lemon();
  // With two computers in the list the older sessions of each are folded.
  const folded = { css: "[aria-expanded='false']", has: "RECENT" };
  if (!(await s.w.locate("session", { css, has })))
    if (await s.w.locate("session", folded)) await s.w.click("session", folded);
  await s.w.click("session", { css, has });
  await sleep(700);
}

/** Opens Codex's session of the Run, by its name: the last words of the other agent may hold it too. */
const selectCodex = (s) => select(s, "Codex", ".session-run-tool");

async function step6(s) {
  const { w } = s;
  const before = await known(s);
  await tidy(s);
  await s.openTerminal();
  // Never without these two: see cursorLinks in setup.mjs.
  await s.run(`cursor-agent -p --force --disable-auto-update "${s.prompts.cursor}"`);
  const session = await newSession(s, "cursor", before);
  s.state.cursor = session.id;
  s.check(
    "the cursor-agent of the terminal is a session of the same list",
    session.origin === "hook",
    `session ${session.id}, from Connect's hooks`,
  );
  await select(s, "Cursor");
  await until(
    "what cursor-agent reads first",
    async () => (await s.detail(session.id)).events.some((e) => e.kind === "read"),
    s.long,
  );
  await s.frame("18-cursor-session");
  // Its command line holds the prompt. Once it has left the terminal, LEMON gets ten seconds to say so.
  const works = () => spawnSync("pgrep", ["-f", "--", s.prompts.cursor.slice(0, 40)]).status === 0;
  let left = null;
  const ended = await until(
    "cursor-agent to end",
    async () => {
      const detail = await s.detail(session.id);
      if (detail.session.state === "ended") return detail;
      left = works() ? null : (left ?? Date.now());
      return left && Date.now() - left > 10_000 ? detail : null;
    },
    s.long,
  );
  if (ended.session.state !== "ended")
    s.fault(`cursor-agent has ended, and its session still says ${ended.session.state}`);
  const edited = new Set(ended.events.filter((e) => e.kind === "edit").flatMap((e) => e.files));
  s.check(
    "its edits and commands are in its timeline",
    edited.has("README.md") && edited.has(s.names.cursor.newFile),
    `${[...edited].join(", ")}; ${ended.session.counts.commands} commands`,
  );
  await s.closePanel();
  // Its hooks, one line each: what it read, wrote and ran.
  await w.click("session", { css: "button", has: "Show all events" });
  await s.frame("19-cursor-timeline");
  await w.click("session", { css: "button", has: "Show steps" });
  await newest(s);
}

// ------------------------------------------------------------------------------- 7: three reverts

const revertPage = (s) => until("the revert preview", () => s.w.view("revert"));
const words = async (s, kind) => (await s.w.words(kind)) ?? "";

async function step7(s) {
  const { w } = s;
  const { heading: title, newFile } = s.names.cursor;
  const has = (text) => s.read("README.md").toLowerCase().includes(text.toLowerCase());
  // The person writes a line of their own into the part Cursor wrote.
  await w.openFile("README.md");
  const lines = s.read("README.md").split("\n");
  const heading = lines.findIndex(
    (l) => /^#+ /.test(l) && l.toLowerCase().includes(title.toLowerCase()),
  );
  const at = lines.findIndex((l, i) => i > heading + 1 && l.trim() && !/^\s{4}|^```/.test(l));
  await w.goToLine(at + 1);
  await w.type(`\n${s.prompts.personLine}`, 25);
  await w.key("ctrl+s");
  await until("the line saved", () => s.read("README.md").includes(s.prompts.personLine));
  await sleep(1500);
  await lemonAlone(s);

  // Reverting all of Cursor's work would take the person's line with it: refused, with ways on.
  const before = s.git("status", "--porcelain") + s.read("README.md");
  await episodeOf(s, "Cursor");
  await w.click("changes", { css: ".ch-footer button", has: "Revert whole episode" });
  await revertPage(s);
  await until("the refusal", async () => /ways forward/i.test(await words(s, "revert")));
  await s.frame("31-revert-refused");
  s.check(
    "a revert that would remove the person's line is refused, with ways forward",
    s.git("status", "--porcelain") + s.read("README.md") === before,
    "nothing was written",
  );

  // First the person's own line goes, by the CodeLens above it: what Cursor wrote around it stays.
  const previewOfOne = async () => {
    await revertPage(s);
    await until("the preview of one edit", async () => {
      const button = await w.locate("revert", { css: ".rv-btn.primary", has: "Revert 1 file" });
      return button && !button.disabled;
    });
  };
  await w.openFile("README.md");
  await s
    .lens(s.prompts.personLine, "Revert this edit", { who: "You", ms: 8000 })
    .catch(async (error) => {
      s.note(`${error.message} By the card of the line instead`);
      await w.goToLine(at + 2);
      await w.command("Show or Focus Hover");
      await w.click("workbench", { css: ".monaco-hover-content a", has: "Revert this edit" });
    });
  await previewOfOne();
  await applyRevert(s);
  s.check(
    "the person's line reverted from its CodeLens, what Cursor wrote stays",
    !has(s.prompts.personLine) && has(title),
  );

  // Then one edit of the agent, by its CodeLens: the newest one Cursor made of the README. When its
  // section stands close below what the person typed in step 2, the two have one row, the person's:
  // then the one Cursor made of its new file.
  const press = async (path, ms) => {
    await lemonAlone(s);
    await w.openFile(path);
    const edit = await newestEdit(s, s.state.cursor, path);
    await w.goToLine(edit.line);
    await s.lens(edit.text, "Revert this edit", { who: "Cursor", ms });
    return { path, ...edit };
  };
  const edit = await press("README.md", 8000).catch((error) => {
    s.note(`${error.message} The edit of ${newFile} instead`);
    return press(newFile);
  });
  const other = edit.path === newFile ? "README.md" : newFile;
  await previewOfOne();
  await s.frame("30-revert-edit");
  await applyRevert(s);
  s.check(
    "one edit of Cursor reverted from its CodeLens, the rest of its work stays",
    !(s.has(edit.path) && s.read(edit.path).includes(edit.text)) &&
      (other === newFile ? s.has(newFile) : has(title)),
    `line ${edit.line} of ${edit.path}: ${edit.text.trim()}`,
  );

  // Now nothing overlaps: the rest of the episode goes, from the Changes tab.
  await lemonAlone(s);
  await episodeOf(s, "Cursor");
  await w.click("changes", { css: ".ch-footer button", has: "Revert whole episode" });
  await revertPage(s);
  await until("the preview of the episode", () =>
    w.locate("revert", { css: ".rv-btn.primary", has: "Revert" }),
  );
  // The file of that edit is back already; what is left to go is in the other one.
  await w.click("revert", { css: ".rv-files .rv-path", has: other });
  await s.frame("32-revert-episode");
  await applyRevert(s);
  s.check(
    "Cursor's episode reverted: its section and its new file are gone",
    !has(title) && !s.has(newFile),
  );
  s.state.reverted = true;
  s.check(
    "the folder is as it was before Cursor",
    s.git("status", "--porcelain").trim() === "",
    s.git("status", "--porcelain"),
  );

  // What a revert of the whole Run would do, looked at and left alone.
  if (s.state.run) {
    const kept = s.git("rev-parse", "HEAD^{tree}");
    await toRun(s);
    await w.click("run", { css: "button", has: "Revert Run #" });
    await until("the preview of the Run's revert", async () =>
      /Revert Run #/.test(await words(s, "revert")),
    );
    await sleep(500);
    await s.frame("33-revert-run");
    await w.click("revert", { css: ".rv-footer button", text: "Cancel" });
    s.check(
      "looking at a revert and leaving it changes nothing",
      s.git("status", "--porcelain").trim() === "" && s.git("rev-parse", "HEAD^{tree}") === kept,
    );
  }
}

/** The newest edit an agent made of a file: one line of it that is there once, and its number. */
async function newestEdit(s, session, path) {
  const text = s.read(path);
  const edit = (await s.detail(session)).events.findLast(
    (e) => e.kind === "edit" && e.files.includes(path),
  );
  const { ranges } = await s.h.read("journal.blame", {
    workspace: await s.workspace(),
    tree: "",
    path,
    text,
  });
  const lines = text.split("\n");
  const found = ranges
    .filter((range) => range.event === edit?.id)
    .flatMap(({ start, end }) =>
      lines.slice(start - 1, end).map((line, i) => ({ line: start + i, text: line })),
    )
    .find((own) => own.text.trim() && lines.filter((l) => l.includes(own.text)).length === 1);
  if (!found) throw new Error(`No line of ${path} is known as the newest edit of that session.`);
  return found;
}

/** The Changes tab on an agent's session, by "Review all" beside the session. */
async function changesOf(s, who) {
  await select(s, who);
  await s.w.click("session", { css: ".link", text: "Review all" });
  await until("the Changes tab", () => s.w.view("changes"));
  await until("the changes of its session", async () => (await words(s, "changes")).includes(who));
}

/** The Changes tab on the newest episode of an agent's session. */
async function episodeOf(s, who) {
  await changesOf(s, who);
  await s.w.click("changes", { css: ".ch-seg button", has: "Episode" });
  await until("the episode", () =>
    s.w.locate("changes", { css: ".ch-footer button", has: "Revert whole episode" }),
  );
  await sleep(500);
}

async function applyRevert(s) {
  await s.w.click("revert", { css: ".rv-btn.primary" });
  await until("the applied revert", async () => /applied once\./i.test(await words(s, "revert")));
  await sleep(700);
}

// ------------------------------------------------------------------ 8: an agent on desktop

/** The small map of the desktop's folder beside its session. */
const mapOfDesktop = (s, ms = 60_000) =>
  until(
    "the map of the folder on desktop",
    async () => !/Reading the project|is not loaded yet/.test(await windowWords(s)),
    ms,
  );

async function step8(s) {
  const { w } = s;
  // The frames of the real desktop: those of the run of record of B06, of this commit and VSIX.
  if (s.remote) {
    for (const [id, path] of Object.entries(s.remote.frames)) s.bring(id, path);
    s.state.desktop = "B06";
    s.check(
      "the frames of the desktop session are those of B06, of this commit and VSIX",
      true,
      `${s.remote.folder}, taken from ${s.remote.started} to ${s.remote.ended}`,
    );
    return;
  }
  s.note(`this step runs with ${s.desktop.what}`);
  s.state.desktop = s.desktop.kind;
  await tidy(s);
  const desktop = await s.desktop.start();
  // The person is at a session of the laptop when the one of desktop shows up and asks. A demo of
  // this step alone has none.
  if ((await s.sessions()).length) await select(s, "Local");
  const theirs = { css: ".session-row", has: s.prompts.desktop.title };
  const row = () =>
    w.inView(
      "session",
      `(doc, title) => [...doc.querySelectorAll(".session-row")].map((e) => e.innerText).find((t) => t.includes(title)) ?? ""`,
      s.prompts.desktop.title,
    );
  await until(
    "the request of desktop in the list",
    async () => /Waiting for approval/.test((await row()) ?? ""),
    s.long,
  );
  await s.frame("34-remote-watch");
  await w.click("session", theirs);
  await s.attend("its request", () => s.card());
  await mapOfDesktop(s);
  await s.frame("35-remote-approve");
  await s.press("button.ap-primary");
  await until("the approval on desktop", () => desktop.approved(), s.long);
  s.check("the approval pressed here ran the command on desktop", true);

  await w.click("session", { css: COMPOSER });
  await w.paste(s.prompts.desktop.message);
  await w.key("ctrl+enter");
  await until("the message on desktop", () => desktop.heard(s.prompts.desktop.message), s.long);
  s.check("the message written here reached the agent on desktop", true);
  await sleep(1500);
  await s.frame("36-remote-message");

  // The link drops; the agent on desktop works on; the list catches up when it is back.
  if (desktop.freeze) {
    // Its host stands still for this, and a request nobody can answer meanwhile would be declined.
    await s.attend("no request before the link drops", async () => !(await s.card()));
    desktop.freeze(true);
    await until(
      "the lost link",
      async () => /Lost|not answer|reconnect/i.test(await windowWords(s)),
      60_000,
    );
    s.check("while desktop does not answer, the window says so", true);
    await s.frame("36b-remote-away");
    desktop.freeze(false);
    await until("the link back", async () => /Back at/.test(await windowWords(s)), 60_000);
    s.check("the window says what it missed", true);
    s.check(
      "the map of the folder on desktop is there again",
      await mapOfDesktop(s, 20_000).then(
        () => true,
        () => false,
      ),
    );
  }
  await s.frame("37-remote-back");
  // The person leaves no request of desktop behind.
  await s.attend("the end of the turn on desktop", () => desktop.rests());
}

// ------------------------------------------------- 9: what changed, where it reaches, why, how much

async function step9(s) {
  const { w } = s;
  await tidy(s);
  await select(s, "Claude Code");
  await s.frame("23-tokens-claude");
  s.check(
    "tokens and cost of the Claude Code session are shown",
    /TOKENS AND COST/.test(await windowWords(s)),
  );
  await changesOf(s, "Claude Code");
  // By its path alone: the agent's words in the row of one file can name another.
  await w.click("changes", { css: ".ch-row-btn .ch-path", has: s.names.changed });
  await sleep(700);
  await s.frame("20-changes");
  const listed = await words(s, "changes");
  s.check(
    "Changes names who changed the file, for which prompt, and its checks",
    /Claude Code/.test(listed) && listed.includes(s.names.word) && /Passed/.test(listed),
  );

  await w.click("changes", { css: ".ch-d-actions .link", text: "Impact" });
  await until("the Impact tab", () => w.view("impact"));
  await sleep(1200);
  await w.click("impact", { css: ".im-run button" });
  await until(
    "the related tests",
    async () => /passed/i.test(await words(s, "impact")),
    60_000,
  ).catch(() => undefined);
  await sleep(800);
  await s.closePanel();
  await s.frame("21-impact");
  s.check(
    "Impact lists the tests that reach the change",
    /\.test\.[cm]?[jt]s/.test(await words(s, "impact")),
  );

  // Why this line is there.
  await w.openFile(s.names.newFile);
  await sleep(1500);
  await s.lens(null, "Why?");
  await until("the Why card", () =>
    w.locate("workbench", { css: ".monaco-hover-content", has: "Why did this change?" }),
  );
  await s.frame("22-why", { rest: false });
  s.check(
    "Why names the prompt and the check",
    /You asked/.test(await s.hover()) && /Verified/.test(await s.hover()),
  );
  await w.key("escape");
  if (s.state.codex) {
    await selectCodex(s);
    await s.frame("24-tokens-codex");
    s.check(
      "tokens and cost of the Codex session are shown",
      /TOKENS AND COST/.test(await windowWords(s)),
    );
  }
}

export const STEPS = {
  1: step1,
  2: step2,
  3: step3,
  4: step4,
  5: step5,
  6: step6,
  7: step7,
  8: step8,
  9: step9,
};

/** What a step stands on. */
export const NEEDS = {
  2: ["1"],
  3: ["1", "2"],
  4: ["1", "2", "3"],
  5: ["1"],
  6: ["1"],
  7: ["1", "6"],
  8: ["1"],
  9: ["1", "2", "3", "4"],
};

// --------------------------------------------------------------------------------------- the end

/** What of LEMON's window a person has to find again: read from the screen itself. */
async function standing(w) {
  const page = await w.inView(
    "session",
    `(doc, composer) => ({
      title: doc.querySelector("h1")?.textContent.trim() ?? "",
      sessions: doc.querySelectorAll("[data-session-row]").length,
      draft: doc.querySelector(composer)?.value ?? "",
      // One line, with the button's word after a dot: this is a cell of the table in restored.md.
      banners: [...doc.querySelectorAll(".session-banner")]
        .map((e) => e.innerText.trim().split("\\n").map((line) => line.trim()).filter(Boolean).join(" · "))
        .join(" / "),
    })`,
    COMPOSER,
  );
  return page && { ...page, tabs: (await openTabs(w)).join(", ") };
}

const openTabs = (w) =>
  w.page(
    '[...document.querySelectorAll(".tabs-container .tab .label-name")].map((e) => e.innerText.trim())',
  );

/**
 * VS Code quit with its key and started again on the same folder: LEMON's window comes back by
 * itself, with the session that was selected and the words that were not sent (B02). The frames and
 * the words go to B02/ of this run too.
 */
async function restart(s) {
  await tidy(s);
  if (s.state.claude) await select(s, "Claude Code");
  await s.w.click("session", { css: COMPOSER });
  await s.w.paste("Words that were not sent when VS Code was closed");
  await sleep(1500);
  const before = await standing(s.w);
  await s.frame("43-before-restart", { shows: "session" });
  const { window, from } = await s.again();
  s.w = window;
  // Nothing is pressed from here to the frame.
  let after = await until(
    "LEMON's window to come back by itself",
    async () => {
      const now = await standing(s.w);
      return now?.draft && now.title === before.title ? now : null;
    },
    60_000,
  ).catch(() => standing(s.w));
  const took = ((Date.now() - from) / 1000).toFixed(1);
  // What LEMON does by itself after a start has happened by then.
  await sleep(5000);
  after = (await standing(s.w)) ?? after;
  const same = JSON.stringify(after) === JSON.stringify(before);
  s.check(
    "VS Code quit and started again: LEMON's window is back by itself, as it was",
    same,
    `${took} s after the start: ${JSON.stringify(after)}${same ? "" : `, before ${JSON.stringify(before)}`}`,
  );
  await s.frame("44-restored", { shows: "session" });
  const folder = join(s.out, "B02");
  mkdirSync(folder, { recursive: true });
  for (const [name, id] of [
    ["before-restart", "43-before-restart"],
    ["restored", "44-restored"],
  ])
    copyFileSync(join(s.out, "frames", `${id}.png`), join(folder, `${name}.png`));
  const row = (what, key) =>
    `| ${what} | ${before[key] || "none"} | ${after ? after[key] || "none" : "no window"} |`;
  writeFileSync(
    join(folder, "restored.md"),
    [
      "# B02: VS Code quit and started again",
      "",
      `Made by tests/ext/demo.mjs (${s.real ? "real" : "stand-in"} agents). VS Code was quit with Ctrl+Q while LEMON's window was open, and started again on the same folder. Nothing was pressed after the start. LEMON's window was back ${took} s after VS Code was started.`,
      "",
      "| In LEMON's window | Before | After |",
      "| --- | --- | --- |",
      row("The selected session", "title"),
      row("Sessions in the list", "sessions"),
      row("Words in the composer that were not sent", "draft"),
      row("Notices above the session", "banners"),
      row("Tabs in the editor area", "tabs"),
      "",
      "![Before](before-restart.png)",
      "",
      "![After](restored.png)",
      "",
    ].join("\n"),
  );
  // The composer is empty again for what follows.
  await s.w.click("session", { css: COMPOSER });
  await s.w.key("ctrl+a");
  await s.w.key("delete");
}

/** The state the person is left with, and LEMON itself. */
export async function finish(s) {
  let { w } = s;
  await tidy(s);
  if (s.state.claude) await select(s, "Claude Code");
  await s.openTerminal();
  await s.run("npm test && git --no-pager log --oneline");
  await sleep(6000);
  await s.frame("38-final");
  // Without step 4 what Claude Code wrote is still there, without step 7 what Cursor wrote.
  if ((!s.state.claude || s.state.committed) && (!s.state.cursor || s.state.reverted))
    s.check("the folder is clean at the end", s.git("status", "--porcelain").trim() === "");
  await s.closePanel();

  // The same facts for scripts: the lemon command, put on PATH by its own command.
  await w.command("LEMON: Put the lemon Command on PATH");
  await sleep(1500);
  await s.openTerminal();
  await s.run("lemon status && lemon sessions");
  await sleep(4000);
  await s.frame("41-cli");
  s.check(
    "the lemon command answers from the demo's own host",
    (s.state.claude ? /claude-code\/claude-code/ : /LEMON host is running/).test(
      await s.terminalText(),
    ),
  );
  await s.closePanel();

  // A light theme: the same window.
  await w.command("Preferences: Color Theme");
  await w.paste("Light Modern");
  await sleep(700);
  await w.key("enter");
  await sleep(1500);
  await s.frame("42-light");
  await w.command("Preferences: Color Theme");
  await w.paste("Dark 2026");
  await sleep(700);
  await w.key("enter");
  await sleep(1000);

  // LEMON among the extensions.
  await w.key("ctrl+shift+x");
  await sleep(1500);
  await w.key("ctrl+a");
  await w.paste("@installed lemon");
  await sleep(1500);
  await w.click("workbench", { css: ".extensions-list .monaco-list-row", has: "LEMON" });
  // Its commands and keys. The pictures of the Details page need the address of a repository, which
  // the person has not chosen yet (docs/extension.md section 24.2).
  await w.click("workbench", { css: ".extension-editor .navbar .action-label", has: "FEATURES" });
  await w.click("workbench", { css: ".extension-editor .monaco-list-row", text: "Commands" });
  await sleep(1500);
  await s.frame("40-extension");
  await w.key("ctrl+w");
  await hideSidebar(s);

  if (s.again) {
    await restart(s);
    w = s.w;
  }

  // Disconnect: the agents' settings are as they were before Connect.
  await s.lemon();
  for (const tool of ["Claude Code", "Codex", "Cursor"]) {
    await w.command(`LEMON: Disconnect ${tool}`);
    await sleep(1500);
  }
  await s.frame("39-disconnect", { toasts: true });
  s.check(
    "Disconnect leaves the agents' settings as they were before Connect",
    JSON.stringify(s.agentState()) === JSON.stringify(s.state.agentsBefore),
    s
      .agentState()
      .map((x) => `${x.path} ${x.sha ? x.sha.slice(0, 14) : "none"}`)
      .join(", "),
  );
}
