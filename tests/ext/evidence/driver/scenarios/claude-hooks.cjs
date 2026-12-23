"use strict";
// The claude-hooks scenario (docs/extension.md section 0: B10/claude-code.md): a person's
// interactive claude in the VS Code terminal after Connect Claude Code, recorded through the hooks
// of section 4.2 and the transcript of section 11.2. Its first turn asks a subagent; then the person
// leaves it and resumes the same conversation with another model (--resume and --model, so that the
// person's own default model stays as it is). A message typed in the window while the turn
// runs waits for the turn's end (`Continue in LEMON when this turn ends`) and then continues the
// session in LEMON as a driven session (section 4.13, EX8). The evidence lists what the hooks
// carried and what only the transcript has. The turn's last command commits by a script of the
// workspace (npm run save) and goes on: its words do not say git commit, and the commit must still
// stand in the agent's session and episode (sections 4.3 and 4.10, B21/relink.md). The same steps
// run with the real agent (--real).
const vscode = require("vscode");
const F = require("../flow.cjs");
const { Missing, sleep } = require("../lib.cjs");

// The two models of the conversation, the cheap one first.
const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-6"];

const ms = (n) => `${(n / 1000).toFixed(1)} s`;
const quote = (e, n = 120) => `"${String(e.detail.text ?? e.summary).slice(0, n)}"`;

exports.files = () => [
  "B10/claude-code.md",
  "B10/claude-code.png",
  "B10/claude-code-waiting.png",
  "B21/relink.md",
  "B21/relink.png",
];

exports.run = async (d) => {
  const record = {};
  // The stand-in's sub-agent works in the form that was asked for (--subagent).
  d.standIn("claude-tui", {
    plays: d.scenario.plays["claude-tui"].plays.filter(
      (p) => !p.subagent || p.subagent === d.plan.subagent,
    ),
  });
  d.standIn("claude", F.steps(d, "continued"));
  await d.openWindow();
  const connect = await F.connect(d, "claude");
  let session = null;
  // The first turn, on the first model: a subagent does the work. Then /exit. Claude Code can run a
  // subagent in the background although the prompt asks it not to: its turn then ends with a reply
  // that has no answer, the answer comes in a turn of its own, and an /exit before it asks what to do
  // with the running agent. So the person waits for the reply that names a file of the answer.
  const askedAt = Date.now();
  const first = F.claudeCommand(d, d.prompt("subagent"), { model: MODELS[0] });
  const before = await F.interactive(d, {
    name: "claude",
    command: first.command,
    exit: "/exit",
    done: async () => {
      session ??= (await d.sessions()).find(
        (s) => s.tool === "claude-code" && s.origin === "hook" && s.started >= askedAt - 5000,
      );
      if (!session) return undefined;
      const detail = await d.detail(session.id);
      return detail.events.some(
        (e) =>
          e.detail.kind === "message" &&
          e.detail.phase === "final" &&
          String(e.detail.text ?? "").includes("ledger"),
      )
        ? detail
        : undefined;
    },
  });
  record.seenMs = session.started - askedAt;
  await d.until(
    "the first turn's session to end after /exit",
    async () => ((await d.detail(session.id)).session.state === "ended" ? true : undefined),
    60_000,
    500,
  );
  before.terminal.dispose();

  // The same conversation goes on with the second model.
  const typedAt = Date.now();
  const typed = F.claudeCommand(d, d.prompt("hooks"), {
    model: MODELS[1],
    resume: session.agentSession,
  });
  await d.select(session.id);
  const { terminal, person } = await F.interactive(d, {
    name: "claude",
    command: typed.command,
    done: async () => {
      const detail = await d.detail(session.id);
      return detail.session.state === "running" &&
        detail.events.some((e) => e.detail.kind === "read" && e.at >= typedAt)
        ? detail
        : undefined;
    },
  });

  // While the agent works in the terminal the person types a message in the window: it waits.
  await d.post({ type: "send", host: "local", session: session.id, text: d.prompt("message") });
  record.sentAt = Date.now();
  const waitingText = d.l10n("session.continueWhenDone");
  await d.seeText(`the composer button "${waitingText}"`, [waitingText], 15_000);
  terminal.show(true);
  await d.windowShot("B10/claude-code-waiting.png");
  record.stillRunning = (await d.detail(session.id)).session.state === "running";

  // The last command of the turn commits, and goes on after it.
  record.commit = await F.commitOf(d, session.id, /report\.js exports/, 90_000);

  // The turn ends in the terminal; LEMON then continues the session with the message. The answer is a
  // final message that came after it (its `id`): the `seq` is that of an event's newest change, and
  // the last reply of the terminal's turn learns only later that it was the final one. The turn is
  // over before anything is looked at, so the window and the agent's own record have the same tokens.
  const continued = await d.until(
    "the message to continue the session in LEMON after the turn",
    async () => {
      const detail = await d.detail(session.id);
      const prompt = detail.events.find(
        (e) =>
          e.detail.kind === "prompt" && String(e.detail.text ?? "").includes(d.prompt("message")),
      );
      if (!prompt) return undefined;
      const reply = detail.events.find(
        (e) =>
          e.id > prompt.id &&
          e.at >= prompt.at &&
          e.detail.kind === "message" &&
          e.detail.phase === "final",
      );
      return reply && !["running", "waiting"].includes(detail.session.state)
        ? { detail, prompt, reply }
        : undefined;
    },
    300_000,
    500,
  );
  record.continuedMs = Date.now() - record.sentAt;
  const turnEnd = continued.detail.events
    .filter(
      (e) =>
        e.at < continued.prompt.at && e.detail.kind === "message" && e.detail.phase === "final",
    )
    .pop();

  await person.stop();
  await F.say(terminal, "/exit");
  d.log("typed in the terminal: /exit");
  await sleep(2000);
  const last = await d.detail(session.id);
  await d.select(session.id);
  terminal.show(true);
  await d.windowShot("B10/claude-code.png");
  terminal.hide();
  await d.windowShot("B21/relink.png", {
    reveal: /Commit made while .+ ran: Name what report\.js exports/,
  });
  await F.disconnect(d, connect);

  relinkFile(d, last, record.commit);

  const hooked = last.events.filter((e) => e.at < continued.prompt.at);
  const kinds = {};
  for (const e of hooked) kinds[e.detail.kind] = (kinds[e.detail.kind] ?? 0) + 1;
  const { commentary, usage, models, helpers, byHelper, rows } = F.unhooked(
    hooked,
    last.steps.filter((s) => s.at < continued.prompt.at),
  );
  d.writeText(
    "B10/claude-code.md",
    [
      F.head(
        d,
        "A person's interactive Claude Code, recorded through the hooks and the transcript",
        "B10 (sections 4.2, 4.13 and 11.2)",
      ),
      F.section("What was done", [
        `1. LEMON: Connect Claude Code from the palette, then in the VS Code terminal the person typed \`${first.shown}\` (a subagent's task). LEMON recorded session #${session.id} (origin ${session.origin}, observed) from ${ms(record.seenMs)} after the command. The person typed /exit and went on with \`${typed.shown.replace(session.agentSession, "<session>")}\`: the same session in LEMON, on another model.`,
        `2. While the agent worked, the person typed "${d.prompt("message")}" in the window. Claude Code takes no message through a hook (EX8), so the composer held it and its button read "${waitingText}" (checked in the webview's text${record.stillRunning ? ", the session still running" : ""}; claude-code-waiting.png).`,
        `3. The turn ended in the terminal (${turnEnd ? `event #${turnEnd.id}: ${quote(turnEnd, 80)}` : "no final message"}); LEMON then continued the session in LEMON with the message: event #${continued.prompt.id} (${continued.prompt.summary}), control ${continued.detail.session.control ?? "none"}, reply event #${continued.reply.id} ${quote(continued.reply, 100)}, ${ms(record.continuedMs)} after the message was typed.`,
        "4. The person typed /exit in the terminal.",
      ]),
      F.section("What the hooks carried", [
        "SessionStart, UserPromptSubmit (the prompt), PreToolUse and PostToolUse (the Read, the Bash command with its output and exit code, the Edit with its file), Stop (the turn's end) and SessionEnd. Connect wrote these hooks to .claude/settings.local.json (table below).",
      ]),
      F.section("What no hook carries: from the transcript (channel `transcript`)", [
        "The events below hold what the payloads of the hooks above do not have.",
        "",
        F.table(rows, F.UNHOOKED),
        "",
        `The model changed within the session: ${models.join(", then ") || "NONE"}.`,
      ]),
      F.section("Screenshots", [
        "![The message waiting for the turn to end](claude-code-waiting.png)",
        "",
        "![The session after it continued in LEMON, with the terminal](claude-code.png)",
      ]),
      F.section(
        "Events by kind, before the session continued in LEMON",
        F.table(Object.entries(kinds), ["Kind", "Events"]),
      ),
      F.section("Connect and Disconnect", [F.hashTable(d, connect)]),
      F.section("Timeline", F.eventLines(last, 60)),
    ].join("\n"),
  );
  if (commentary.length === 0)
    throw new Missing("B10: no agent text between tool calls came from the transcript.");
  if (usage.length === 0) throw new Missing("B10: no token usage came from the transcript.");
  if (models.length < 2)
    d.defer(`B10: the session ran on two models, the journal has ${models.join(", ") || "none"}.`);
  for (const phase of ["start", "end"])
    if (!helpers.some((e) => e.detail.phase === phase))
      d.defer(`B10: the ${phase} of the first turn's subagent is not in the journal.`);
  if (byHelper.length === 0) d.defer("B10: nothing the subagent did is in the journal.");
  // Claude Code tells of a background subagent's end with a prompt that it writes itself.
  if (
    hooked.some((e) => e.detail.kind === "prompt" && /^\s*<task-notification>/.test(e.detail.text))
  )
    d.defer("B10: Claude Code's own notice of the subagent's end stands as the person's prompt.");
  F.needTokens(d, last.session, "B10");
  if (!record.stillRunning)
    throw new Missing(
      "B10: the turn had ended before the message was typed, so the waiting composer was not shown.",
    );
};

/** B21: the commit made inside the agent's longer command, and how it came to the agent's session. */
function relinkFile(d, detail, { commit, first, at }) {
  const time = (t) => `${new Date(t).toISOString().slice(11, 19)} UTC`;
  const command = detail.events.find(
    (e) => e.detail.kind === "command" && /npm run save/.test(e.detail.command),
  );
  const episode = detail.episodes.find((e) => e.id === commit.episode);
  const own = commit.session === detail.session.id;
  const moved = commit.detail.relinked === true;
  const step = detail.steps.find((s) => s.events.includes(commit.id));
  const place = `session #${commit.session}, episode ${episode?.number ?? commit.episode} ("${episode?.title ?? ""}"), seq ${commit.seq}`;
  d.writeText(
    "B21/relink.md",
    [
      F.head(
        d,
        "A commit made inside an agent's longer command, in the agent's session",
        "B21 (sections 4.3 and 4.10)",
      ),
      F.section("What happened", [
        `In the interactive Claude Code of session #${detail.session.id}, typed in a terminal, the agent ran one Bash call: \`${command?.detail.command ?? "(missing)"}\`. It waited 8 s, committed \`${commit.detail.sha.slice(0, 12)}\` "${commit.detail.subject}" on ${commit.detail.branch ?? "a detached head"} by a script of package.json (\`"save": "git commit -qam"\`) and went on for 15 s. Nothing in the command's words says git commit. This was the one agent command that ran in this folder when the commit was made, so LEMON puts the commit there and says no more than it knows: the row is ${step ? `"${step.text}", provenance ${step.provenance}` : "MISSING"}.`,
        "",
        `1. ${time(command?.at ?? 0)}: the command, as session #${detail.session.id} has it.`,
        `2. ${time(commit.at)}: the commit, at the time git gives it.`,
        first
          ? `3. ${time(first.at)}: LEMON had the commit in the day's git session #${first.event.session} (seq ${first.event.seq}), before it knew the command.`
          : "3. It never stood in the day's git session: LEMON knew the command when the commit was told.",
        own
          ? `4. ${time(at)}: the commit (event ID ${commit.id}) stood in the agent's ${place}. ${moved ? "It was moved there from the git session (`relinked` true)." : "It joined the session at once, so it has no `relinked` mark: only a commit that moved has one."}`
          : `4. ${time(at)}: the commit still stood in the git session #${commit.session}.`,
        "",
        "![The commit in the agent's session](relink.png)",
      ]),
      F.commitEvent(commit),
    ].join("\n"),
  );
  if (!own) d.defer("B21: the commit is not in the session of the agent whose command made it.");
  else if (!episode) d.defer("B21: the commit is in no episode of the agent's session.");
  else if (step?.provenance !== "inference")
    d.defer(`B21: no command says git commit, but its row is ${step?.provenance ?? "missing"}.`);
  if (command && commit.at < command.at)
    d.defer("B21: the commit is placed before the command that made it.");
}
