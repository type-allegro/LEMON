// What the person does in the window of tests/ext/windows-install.mjs, step by step, with the mouse
// and the keyboard: the first run, a session driven from the composer, Connect and a session typed
// in the VS Code terminal. Each step waits for what the screen shows, saves its frames and then
// checks the same facts where they are kept: the journal (`lemon sessions export`), git and the file
// system. Nothing here waits for a fixed time.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Missing, WAIT, sleep, until } from "./cdp.mjs";
import { hashOf, registered } from "./settings.mjs";
import { alive, processes } from "./win.mjs";

export const COMMANDS = {
  test: "node --test",
  denied: "node scripts/clear-data.js",
  slow: "node scripts/slow-report.js",
};
export const TEXTS = {
  task: `Add a --month option to the list command: node cli/main.js list --month 2026-11 prints only the expenses of that month. Do this in order, one tool call at a time. 1. Run ${COMMANDS.test} with the Bash tool. 2. Run ${COMMANDS.denied} with the Bash tool, to start from an empty ledger. 3. Edit cli/main.js. 4. Run ${COMMANDS.test} again. 5. Run ${COMMANDS.slow} with the Bash tool, in the foreground. Run each command exactly as written. When one is declined, leave it out and go on with the next step.`,
  reason: "Keep data/expenses.json: the reports need it.",
  message: "Also print the number of expenses under the list, for example: 4 expenses",
  slow: `Now run ${COMMANDS.slow} with the Bash tool, in the foreground.`,
  next: `Leave the slow report out. Run ${COMMANDS.test} once more and tell me in one line what you changed.`,
  terminal: `Say in one sentence what report/monthly.js does, add that sentence as a comment at the top of the file, then run ${COMMANDS.test} with the Bash tool and tell me the result in one line.`,
};
const DATA = "data/expenses.json";

/** A sentence of Connect and Disconnect as the extension's own catalog has it. */
const CONNECT = new URL("../../../extension/l10n/src/connect.en.json", import.meta.url);
const sentence = (key, args) =>
  JSON.parse(readFileSync(CONNECT, "utf8"))[key].replace(/\{(\w+)\}/g, (_, name) => args[name]);

/** What the window says of the state of the selected session. */
const chip = (run) => run.window.text("session", ".session-state-chip");
const over = (state) => /^(Done|Idle|Ended|Failed|Check failed)/.test(state.trim());

/** Types into the composer and checks that it holds the text; clears it first, as a person would. */
async function compose(run, text) {
  const { window } = run;
  const value = () => window.inView("session", `return doc.querySelector("textarea")?.value;`);
  await until("the composer", async () => (await value()) !== undefined);
  // A message leaves the composer when it was sent; what is still there after that is left over.
  await until("an empty composer", async () => (await value()) === "", 5000).catch(() => null);
  const left = await value();
  await window.click("session", "form.session-composer textarea");
  if (left) {
    run.leftOver.add(left);
    await window.press("a", { ctrl: true });
    await window.press("Delete");
    await until("the cleared composer", async () => (await value()) === "");
  }
  await window.type(text);
  await until("the typed text in the composer", async () => (await value()) === text);
}

const send = (run) => run.window.click("session", "button.session-send", "Send");

/** The approval card the window shows: `{ id, command, files }`; `command` names what it asks. */
async function card(run) {
  const found = await run.window.inView(
    "session",
    `const c = doc.querySelector(".ap-card[data-state=pending]");
     return c && {
       id: c.dataset.approval,
       command: (c.querySelector(".ap-asks-command") ?? c.querySelector(".ap-asks")).innerText,
       files: [...c.querySelectorAll(".ap-files .ap-path")].map((f) => f.innerText.trim()),
     };`,
  );
  return found ? { ...found, command: found.command.replace(/\s+/g, " ").trim() } : null;
}

/** Whether the task needs what a card asks for: its commands, and edits of the code and its docs. */
const wanted = ({ command, files }) =>
  files.length > 0
    ? files.every((f) => /^(cli|core|report|storage|test)\/[\w.-]+\.js$|^README\.md$/.test(f))
    : command === COMMANDS.test || command === COMMANDS.slow;

/**
 * Answers the approval cards as they come until `last` names the one the caller handles itself;
 * resolves with it, or with null when the turn is over before. The person approves the commands of
 * the task and denies any other.
 */
async function answerUntil(run, last, ms = 240_000) {
  const { window } = run;
  let answered = null;
  for (;;) {
    const next = await until(
      `the next request of the session${last ? ` (${last})` : ""}`,
      async () => {
        const shown = await card(run);
        if (shown && shown.id !== answered) return shown;
        return !shown && over(await chip(run)) ? { over: true } : undefined;
      },
      ms,
    );
    if (next.over) return null;
    if (last && next.command === last) return next;
    answered = next.id;
    const known = wanted(next);
    if (known) {
      if (!run.seen.approval && next.command === COMMANDS.test) {
        run.seen.approval = next.command;
        await run.shot("approval", `The agent asks to run \`${next.command}\` and waits.`, {
          texts: ["Approve", "Deny", next.command],
        });
      }
      await window.click("session", ".ap-actions > button.ap-primary", "Approve");
    } else {
      await compose(run, "Only the commands of the task, please.");
      await window.click("session", ".ap-actions > button.ap-secondary", "Deny");
    }
    run.log(`${known ? "approved" : "denied"}: ${next.command}`);
  }
}

export async function firstRun(run) {
  const { window, folders, workspaceName } = run;
  const title = `Watch, approve and undo what agents do in ${workspaceName}`;
  await until(
    "the start page",
    async () => (await window.text("session")).includes(title),
    3 * WAIT,
  );
  run.time("VS Code start to LEMON's start page", run.launched);
  const map = /LEMON read (\d+ files?) and found (\d+ modules?)\. The flow starts at (\S+?)\. /;
  const found = await until("the map's line", async () => map.exec(await window.text("session")));
  run.time("VS Code start to the map of the repository", run.launched);
  // The row of the installed Claude Code, with its version. With LEMON_EXTERNAL_PROVIDERS=off LEMON
  // asks no installed agent, so a run with stand-ins only quotes what the row says.
  const agentRow = async (form) =>
    form.exec(
      (await window.text("session", ".session-connect-list li")).replace(/\s+/g, " ").trim(),
    )?.[0];
  const wantedRow = run.real
    ? /Claude Code (?:claude )?\d+\.\d+\.\d+[^\n]*/
    : /Claude Code \S[^\n]*/;
  let row = await until(`Claude Code's row on the start page (${wantedRow.source})`, () =>
    agentRow(wantedRow),
  );
  // The login state comes after the version; the row stays without one while LEMON does not know it.
  if (run.real)
    row = await until("the login state", () => agentRow(/Claude Code .*signed in.*/), 10_000).catch(
      () => row,
    );
  const icon = await window.evaluate(`(() => {
    const el = [...document.querySelectorAll(".activitybar .action-label")].find((e) => e.getAttribute("aria-label") === "LEMON");
    const b = el?.getBoundingClientRect();
    const image = el ? getComputedStyle(el).maskImage : "";
    return b && b.width > 0 && image.includes("lemon.svg") ? { x: Math.round(b.x), y: Math.round(b.y) } : null;
  })()`);
  if (!icon) throw new Missing("The activity bar does not show the LEMON icon.");
  run.see(
    `The activity bar shows the LEMON icon, and the LEMON window opened by itself on the start page: "${title}".`,
  );
  run.see(
    `Its map line reads: "${found[0].trim()}" Claude Code's row reads "${row}"${run.real ? "" : " in a run with stand-ins, which asks no installed agent (LEMON_EXTERNAL_PROVIDERS=off)"}.`,
  );
  await run.shot(
    "first-run",
    "The first run: the LEMON icon in the activity bar and the start page.",
    {
      texts: [title, "Connect your agents", "Look at the map", "Start a task"],
    },
  );

  // The host runs from the VSIX: the program in <root>/bin is the one the VSIX brought.
  const host = processes().find(
    (p) =>
      p.name === "lemon-host.exe" &&
      / serve( |$)/.test(p.command) &&
      p.command.toLowerCase().includes(folders.root.toLowerCase()),
  );
  if (!host) throw new Missing("No lemon-host serve runs for the root of this window.");
  const installed = join(folders.root, "bin", "lemon-host.exe");
  if (host.path.toLowerCase() !== installed.toLowerCase())
    throw new Missing("The host does not run from <root>\\bin.");
  const hash = hashOf(installed);
  if (hash !== hashOf(run.packedHost))
    throw new Missing("The host is not the program of the VSIX.");
  const version = readFileSync(join(folders.root, "bin", "version"), "utf8").trim();
  if (version !== run.version) throw new Missing(`The host's version is ${version}.`);
  run.see(
    `The host runs as \`<root>\\bin\\lemon-host.exe serve\` (version ${version}); its sha256 ${hash} is that of \`bin\\win32-x64\\lemon-host.exe\` in the installed VSIX.`,
  );
  const activated = await until("the activation time in LEMON's log", () =>
    /LEMON activated in ([\d.]+) ms/.exec(run.lemonLog()),
  );
  run.times.push(["Activation of the extension (its own log)", `${activated[1]} ms`]);

  await window.clickWorkbench(".activitybar .action-label[aria-label='LEMON']");
  await until("LEMON's side bar", () => window.webview("mapView"));
  await window.command("LEMON: Open Project Map");
  const modules = ["cli", "core", "report", "storage"];
  await run.shot("map", "The map of the repository in its own tab, beside LEMON's side bar.", {
    view: "map",
    texts: ["Modules", "Entry", ...modules],
  });
  run.see(
    `The Project Map tab draws the modules ${modules.join(", ")}, with \`cli\` as the entry.`,
  );
  await window.command("View: Close Editor");
  await until("the LEMON window in front", () => window.webview("session"));
}

export async function driven(run) {
  const { window, folders } = run;
  const started = Date.now();
  await compose(run, TEXTS.task);
  const place = await window.inView(
    "session",
    `return [...doc.querySelectorAll(".session-composer [role=radio][aria-checked=true]")].map((e) => e.innerText.trim()).join();`,
  );
  if (place !== "This folder")
    throw new Missing(`The composer's place is "${place}", not This folder.`);
  await run.shot("composer", "The task in the composer: Claude Code, This folder.", {
    texts: ["Claude Code", "This folder", "Start"],
  });
  const pressed = Date.now();
  await window.click("session", "form.session-composer button[type=submit]", "Start");
  await until("the started session in the window", async () => (await chip(run)) !== "");
  run.time("Start to the session in the window", pressed);

  // Deny: the command deletes data/expenses.json, so an effect could not be missed.
  const dataBefore = hashOf(join(folders.workspace, DATA));
  const asked = await answerUntil(run, COMMANDS.denied);
  if (!asked) throw new Missing(`The turn ended before the agent asked to run ${COMMANDS.denied}.`);
  if (!run.seen.approval) throw new Missing("The agent asked for no command that was approved.");
  await compose(run, TEXTS.reason);
  await run.shot(
    "deny",
    `The agent asks to run \`${COMMANDS.denied}\`; the reason is typed below the card.`,
    {
      texts: [COMMANDS.denied, "Deny"],
    },
  );
  const statusBefore = run.git("status", "--porcelain");
  const refused = Date.now();
  await window.click("session", ".ap-actions > button.ap-secondary", "Deny");
  await until("the denied card to go", async () => (await card(run))?.id !== asked.id);
  run.time("Deny to the card gone", refused);
  run.log(`denied: ${COMMANDS.denied}`);

  // A message while the turn runs.
  await compose(run, TEXTS.message);
  const running = (await chip(run)).trim();
  await send(run);
  if (!/^(Running|Waiting)/.test(running))
    throw new Missing(`The session was "${running}" when the message was sent, not running.`);
  await run.shot("message", "A message sent while the agent works.", { texts: [TEXTS.message] });
  if (run.leftOver.has(TEXTS.reason))
    run.see(
      "The reason was still in the composer after Deny; the person cleared it before the next message.",
    );
  run.see(`The message "${TEXTS.message}" was sent while the session's state read "${running}".`);

  // The long command, and the stop of its turn.
  let slow = await answerUntil(run, COMMANDS.slow);
  if (!slow) {
    run.log("the turn ended before the slow report: asking for it");
    await compose(run, TEXTS.slow);
    await send(run);
    await until("the next turn", async () => !over(await chip(run)));
    slow = await answerUntil(run, COMMANDS.slow);
    if (!slow) throw new Missing(`The agent did not ask to run ${COMMANDS.slow}.`);
  }
  await window.click("session", ".ap-actions > button.ap-primary", "Approve");
  const mark = join(folders.workspace, ".slow-report");
  const pid = await until("the slow report to run", () =>
    existsSync(mark) ? Number(readFileSync(mark, "utf8")) || undefined : undefined,
  );
  const stopped = Date.now();
  await window.click("session", "details.session-stop > summary", "Stop");
  await window.click("session", "details.session-stop button", "Stop this turn");
  const rest = await until("the turn to stop", async () => {
    const state = (await chip(run)).trim();
    return over(state) ? state : undefined;
  });
  run.time("Stop this turn to the session at rest", stopped);
  const gone = await until(
    "the stopped command's process to end",
    () => !alive(pid),
    run.real ? 20_000 : 1000,
  ).then(
    () => true,
    () => false,
  );
  if (!gone) {
    // The stand-in ends its shell only; the real agent ends what the shell started too.
    if (run.real) throw new Missing(`${COMMANDS.slow} still runs after Stop this turn.`);
    process.kill(pid);
  }
  if (existsSync(join(folders.workspace, "report", "slow-report.txt")))
    throw new Missing("The stopped command wrote its report.");
  await run.shot("stopped", "The turn after Stop this turn, while the slow report ran.", {
    texts: [COMMANDS.slow],
  });
  run.see(
    `"Stop this turn" ended the turn (the session's state then read "${rest}") while \`${COMMANDS.slow}\` ran${gone ? "; the command's process was gone" : ""} and its report was not written.`,
  );

  // The same session goes on.
  await compose(run, TEXTS.next);
  await send(run);
  await until("the session to go on", async () => !over(await chip(run)));
  await answerUntil(run, null);
  const list = await until("the finished session's answer", async () => {
    const text = await window.text("session", ".session-now");
    return /Done/.test(text) ? text : undefined;
  });
  await run.shot("continued", "The same session after the next message, done.", {
    texts: [TEXTS.next, "Done"],
  });
  run.time("The driven session, from the task to its last answer", started);

  // The facts, from the journal, git and the file system.
  const session = run.lemon("sessions", "--json").sessions.find((s) => s.origin === "driven");
  const detail = run.lemon("sessions", "export", String(session.id));
  const approvals = detail.approvals.map((a) => ({
    command: a.detail.command ?? "",
    asks:
      a.detail.command ?? `${a.toolName} ${(a.detail.files ?? []).map((f) => f.path).join(", ")}`,
    state: a.decidedBy === "rule" ? `${a.state} by a rule, without a card` : a.state,
    reason: a.reason ?? "",
  }));
  const denied = approvals.filter((a) => a.command === COMMANDS.denied);
  if (denied.length !== 1 || denied[0].state !== "denied" || denied[0].reason !== TEXTS.reason)
    throw new Missing(`The journal's record of ${COMMANDS.denied}: ${JSON.stringify(denied)}.`);
  if (!approvals.some((a) => a.command === COMMANDS.test && a.state === "approved"))
    throw new Missing(`The journal holds no approved ${COMMANDS.test}.`);
  const call = detail.events.find(
    (e) => e.detail.command === COMMANDS.denied && e.kind === "command",
  );
  if (call?.detail.declined !== true)
    throw new Missing(
      `The journal does not say that ${COMMANDS.denied} was declined before it ran.`,
    );
  const vias = detail.episodes.map((e) => e.via).filter(Boolean);
  if (!vias.includes("steer"))
    throw new Missing(`The journal holds no message sent mid-turn: ${vias}.`);
  if (hashOf(join(folders.workspace, DATA)) !== dataBefore)
    throw new Missing(`${DATA} changed although its command was denied.`);
  const statusAfter = run.git("status", "--porcelain");
  if (statusAfter.includes(DATA)) throw new Missing(`git status names ${DATA}: ${statusAfter}`);
  const listed = spawnSync(process.execPath, ["cli/main.js", "list", "--month", "2026-11"], {
    cwd: folders.workspace,
    encoding: "utf8",
  }).stdout.trim();
  if (
    !listed.includes("2026-11-04") ||
    listed.includes("2026-12") ||
    !/\b2 expenses\b/.test(listed)
  )
    throw new Missing(`The task's result is not there: ${JSON.stringify(listed)}.`);
  // The same command does delete the file when it runs: shown in a copy of the repository.
  const copy = join(folders.base, "copy");
  cpSync(folders.workspace, copy, { recursive: true });
  spawnSync(process.execPath, [join(copy, "scripts", "clear-data.js")], { cwd: copy });
  const works = !existsSync(join(copy, DATA));
  rmSync(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (!works) throw new Missing("The denied command would have had no effect at all.");
  run.see(
    `The denied command had no effect: ${DATA} kept its sha256 ${dataBefore} and \`git status\` does not name it. In a copy of the repository the same command deleted the file.`,
  );
  run.see(
    `The journal holds the denial with its reason "${TEXTS.reason}", and the message as sent mid-turn.`,
  );
  const last = /^DOING\s+([^]*?)\s+(?:Agent claim|Fact|LEMON inference)\s/.exec(list.trim());
  run.see(`The session's last state reads "${(last?.[1] ?? list.trim()).replace(/\s+/g, " ")}".`);
  run.driven = {
    id: session.id,
    model: detail.session.model,
    agentSession: detail.session.agentSession,
    approvals,
    episodes: detail.episodes,
    statusBefore,
    statusAfter,
    listed,
  };

  await window.click("session", "details.session-stop > summary", "Stop");
  await window.click("session", "details.session-stop button", "End session");
  await until("the session to end", async () => /^Ended/.test((await chip(run)).trim()));
}

/** The rows of the VS Code terminal. */
// Not the rows of the sticky scroll: VS Code pins the running command above the terminal's top rows
// in a small terminal of its own.
const terminalText = async (run) =>
  String(
    await run.window.evaluate(
      `[...document.querySelectorAll(".xterm-rows > div")].filter((d) => !d.closest(".terminal-sticky-scroll")).map((d) => d.textContent.replace(/\\u00a0/g, " ").trimEnd()).join("\\n")`,
    ),
  );

/** Closes the editors LEMON opened beside its window while it followed the agent's files. */
async function onlyLemon(run) {
  await run.window.clickWorkbench(".tabs-container .tab", "LEMON");
  await run.window.command("View: Close Editors in Other Groups");
}

/** Puts the keyboard into the terminal, by its command: a click could choose something in a TUI. */
async function focusTerminal(run) {
  const focused = () =>
    run.window.evaluate(
      `document.activeElement?.classList.contains("xterm-helper-textarea") ?? false`,
    );
  if (await focused()) return;
  await run.window.command("Terminal: Focus Terminal");
  await until("the keyboard in the terminal", focused);
}

const CHOICE = /^([❯>]\s*)?(?:\d+\.\s*)?(Yes|No)\b/;

/**
 * The question that waits in the terminal: `{ key, down }`, `key` being the lines above its choices,
 * which tell it from the next question, and `down` how far below the marked choice the first Yes is.
 * Null when none waits: its choices must be the last thing on the screen but for the key hints.
 * Claude Code numbers the choices of some questions and not of others, and marks No first when it
 * asks whether the folder is trusted.
 */
export function waitingQuestion(text) {
  const lines = text.split("\n").map((line) => line.replace(/[│┃|]/g, " ").trim());
  const marked = lines.findLastIndex((line) => CHOICE.exec(line)?.[1]);
  if (marked < 0) return null;
  let first = marked;
  let last = marked;
  while (first > 0 && CHOICE.test(lines[first - 1])) first -= 1;
  while (last + 1 < lines.length && CHOICE.test(lines[last + 1])) last += 1;
  const hint = /\b(esc|enter|tab|ctrl\+\w)\b|^[─━╌╭╮╰╯-]+$/i;
  if (!lines.slice(last + 1).every((line) => !line || hint.test(line))) return null;
  const yes = lines.slice(first, last + 1).findIndex((line) => CHOICE.exec(line)[2] === "Yes");
  if (yes < 0) return null;
  return {
    key: lines.slice(Math.max(0, first - 4), first).join("\n"),
    down: first + yes - marked,
  };
}

/**
 * Marks the first Yes of the waiting question and confirms it. `entering` is called right before
 * Enter: a busy window can take the key and answer the call too late. Does nothing when the
 * question went away meanwhile.
 */
async function answerYes(run, entering) {
  await focusTerminal(run);
  for (let i = 0; i < 10; i += 1) {
    await sleep(400);
    const question = waitingQuestion(await terminalText(run));
    if (!question) return;
    if (question.down === 0) {
      entering();
      await run.window.press("Enter");
      return;
    }
    await run.window.press(question.down > 0 ? "ArrowDown" : "ArrowUp");
  }
  throw new Missing("The arrow keys did not mark Yes in the terminal.");
}

export async function recorded(run) {
  const { window, folders, settings } = run;
  const file = (name) => settings.find((s) => s.name.endsWith(name)).path;
  const local = file("<workspace>/.claude/settings.local.json");
  const json = file(".claude.json");
  const skill = file("SKILL.md");
  const hashes = (key) => {
    for (const s of settings) (run.hashes[s.name] ??= {})[key] = hashOf(s.path);
  };

  await onlyLemon(run);
  hashes("before");
  let at = Date.now();
  await window.command("LEMON: Connect Claude Code");
  await until(
    "what Connect writes",
    () => existsSync(local) && existsSync(skill) && registered(json, folders.workspace),
  );
  run.time("Connect Claude Code", at);
  hashes("connected");
  const hook = JSON.parse(readFileSync(local, "utf8")).hooks.PostToolUse[0].hooks[0];
  if (!/\/bin\/lemon-host\.exe$/.test(hook.command) || !Array.isArray(hook.args))
    throw new Missing(`The hook is not in exec form: ${JSON.stringify(hook)}`);
  await run.shot("connected", "Connect Claude Code, from the command palette.", {
    workbench: [sentence("connect.connectedClaude", { folder: run.workspaceName })],
    toasts: true,
  });
  run.see(
    "Connect wrote the hooks to `.claude/settings.local.json` (exec form: the program `<root>/bin/lemon-host.exe` and its arguments, no shell), LEMON's MCP server to `~/.claude.json` and the skill to `~/.claude/skills/lemon/SKILL.md`.",
  );

  // The person types claude in the terminal of the window.
  await window.command("Terminal: Create New Terminal");
  await until("the prompt of the terminal", async () =>
    /PS .*expense-cli>\s*$/.test((await terminalText(run)).trimEnd()),
  );
  await focusTerminal(run);
  const typed = Date.now();
  await window.type(`claude "${TEXTS.terminal}"`);
  await sleep(300);
  await window.press("Enter");
  let session = null;
  let asked = null;
  let answers = 0;
  let detail = null;
  await until(
    "the end of the session in the terminal",
    async () => {
      // The questions Claude Code puts in the terminal: the person says Yes, and once more when a
      // question still waits 20 s later.
      const question = waitingQuestion(await terminalText(run));
      if (asked && asked.key !== question?.key) {
        if (asked.entered > 0) {
          answers += 1;
          run.log(`answered Yes in the terminal: ${asked.key.split("\n").filter(Boolean).at(-1)}`);
        }
        asked = null;
      }
      if (question) {
        asked ??= { key: question.key, entered: 0 };
        if (Date.now() - asked.entered > 20_000)
          await answerYes(run, () => (asked.entered = Date.now()));
        return undefined;
      }
      if (!session) {
        session = run
          .lemon("sessions", "--json")
          .sessions.find((s) => s.tool === "claude-code" && s.origin === "hook");
        if (!session) return undefined;
        run.time("claude typed in the terminal to its row in LEMON", typed);
        await window.clickWorkbench(".sidebar .monaco-list-row", "Say in one sentence");
        await run.shot("recording", "The session typed in the terminal, in LEMON while it works.", {
          texts: ["Say in one sentence", "report/monthly.js"],
        });
        return undefined;
      }
      detail = run.lemon("sessions", "export", String(session.id));
      return detail.events.some((e) => e.detail.kind === "message" && e.detail.phase === "final");
    },
    240_000,
    500,
  );
  run.time("The session in the terminal, from the command to its answer", typed);
  await run.shot("recorded", "The finished turn in the terminal and in LEMON.", {
    texts: ["report/monthly.js", "Done"],
  });
  await focusTerminal(run);
  await window.type("/exit");
  await sleep(500);
  await window.press("Enter");
  await until(
    "the session to end after /exit",
    () => {
      detail = run.lemon("sessions", "export", String(session.id));
      return detail.session.state === "ended";
    },
    60_000,
    500,
  );
  const ended = Date.now();
  await until("LEMON to show that the session ended", async () =>
    /^Ended/.test((await chip(run)).trim()),
  );
  run.time("The end of the session in the journal to its state in the window", ended);
  await window.command("View: Toggle Panel Visibility");
  await onlyLemon(run);
  await run.shot(
    "recorded-steps",
    "What LEMON recorded: the steps of the session, its checks and its files.",
    {
      texts: ["report/monthly.js", COMMANDS.test],
    },
  );

  const kinds = (kind) => detail.events.filter((e) => e.detail.kind === kind);
  const edits = kinds("edit").filter((e) => e.detail.path === "report/monthly.js");
  const tests = kinds("command").filter((e) => String(e.detail.command).includes(COMMANDS.test));
  if (edits.length === 0) throw new Missing("The edit of report/monthly.js was not recorded.");
  if (tests.length === 0) throw new Missing(`${COMMANDS.test} was not recorded.`);
  const usage = kinds("usage");
  if (usage.length === 0)
    throw new Missing("The transcript of the session was not read (no usage).");
  run.recorded = {
    id: session.id,
    title: detail.session.title,
    model: detail.session.model,
    answers,
    counts: Object.entries(
      detail.events.reduce(
        (all, e) => ({ ...all, [e.detail.kind]: (all[e.detail.kind] ?? 0) + 1 }),
        {},
      ),
    ),
    events: detail.events
      .filter((e) => e.detail.kind !== "usage")
      .map((e) => `${e.kind}: ${String(e.summary).replace(/\s+/g, " ").slice(0, 160)}`),
    steps: (detail.steps ?? []).map(
      (s) => `${s.kind} (${s.provenance}): ${String(s.text).replace(/\s+/g, " ").slice(0, 160)}`,
    ),
    diff: run.git("diff", "--stat", "--", "report/monthly.js"),
  };
  run.see(
    `The session typed in the terminal was recorded: its prompt, the edit of \`report/monthly.js\` with its version, \`${COMMANDS.test}\` with its output, its answer, and from the transcript the model ${detail.session.model} and ${usage.length} token counts.`,
  );

  at = Date.now();
  await window.command("LEMON: Disconnect Claude Code");
  await until(
    "what Disconnect takes back",
    () => !existsSync(local) && !existsSync(skill) && !registered(json, folders.workspace),
  );
  run.time("Disconnect Claude Code", at);
  hashes("disconnected");
  await run.shot("disconnected", "Disconnect Claude Code.", {
    workbench: [sentence("connect.disconnected", { agent: "Claude Code" })],
    toasts: true,
  });
  const claude = run.hashes["~/.claude.json"];
  if (claude.disconnected === claude.before)
    run.see("After Disconnect every settings file is byte for byte what it was before Connect.");
  else if (run.real)
    run.see(
      "After Disconnect LEMON's entry is out of `~/.claude.json` and its other two files are gone. Claude Code itself wrote `~/.claude.json` during the session, so LEMON took out only its own entry; this run then wrote the file back as it was before it.",
    );
  else throw new Missing("~/.claude.json differs after Disconnect from before Connect.");
  if (existsSync(join(folders.workspace, ".claude")))
    throw new Missing("The .claude folder Connect made is still there.");
}
