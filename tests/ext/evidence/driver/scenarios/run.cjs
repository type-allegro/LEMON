"use strict";
// The run scenario (docs/extension.md section 0):
// - B05/run.md: a Run of one Claude Code and one Codex agent in parallel worktrees (section 14),
//   observed, merged (a conflict, when one occurs, resolved in the Run tab), verified, refused while
//   a file of the folder differs from the Run's base, approved twice and applied once, with the
//   frames run-running, run-base-moved and run-apply; then a second Run whose agents start with a
//   change that leaves the check failing, and change the same line: run-retrying and run-conflict;
// - B12/changes-run.png: the Changes tab in the Run's scope, opened by Approve and apply, and
//   changes-run-part.png and changes-run-part.md: the Run applied with one file left out;
// - B14/revert.md: one edit, one file, one episode, one session and the Run reverted (section
//   13.5), each started where a person starts it (CodeLens, Changes, the Run tab, the window), a
//   line somebody else wrote between two of the edits kept, and one revert refused for a conflict
//   with its ways forward.
// Two direct sessions before the Run give the reverts their edits, episodes and sessions.
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");
const F = require("../flow.cjs");
const { bareKeys } = require("../keys.cjs");
const { Missing, sleep } = require("../lib.cjs");

const ms = (n) => `${(n / 1000).toFixed(1)} s`;
const short = (h) => (h && h !== "absent" ? h.slice(0, 12) : String(h));

exports.files = (d) => [
  "B05/run.md",
  "B05/run-running.png",
  ...(d.runConflict ? ["B05/run-1-conflict.png"] : []),
  "B05/run-base-moved.png",
  "B05/run-apply.png",
  "B05/run-retrying.png",
  "B05/run-conflict.png",
  "B05/run-failures.md",
  "B08/codex-reasoning.md",
  "B08/codex-reasoning.jsonl",
  "B12/changes-run.png",
  "B12/changes-run-part.png",
  "B12/changes-run-part.md",
  "B14/revert.md",
  "B14/revert-preview.png",
  "B14/revert-between.png",
  "B14/revert-refused.png",
  "B14/revert-codelens.png",
  "B14/revert-changes.png",
  "B14/revert-window.png",
];

/** The line the person adds to src/cli.js between the two edits of session B. */
const KEPT_LINE = "// Kept: a person wrote this line between the two edits.\n";

function texts(d) {
  const cli = F.text(d, "src/cli.js");
  const cliA = cli.replace(
    "\n",
    "\n// Requires src/ledger.js, src/report.js and src/storage.js.\n",
  );
  const storage = F.text(d, "src/storage.js");
  const storageA = storage.replace(
    "// Reads and writes data/expenses.json.",
    "// Stores the expenses as JSON in data/expenses.json.",
  );
  const ledger = F.text(d, "src/ledger.js");
  return {
    CLI_A: cliA,
    CLI_B:
      cliA.replace(
        "function main(argv) {",
        "// Returns the text to print.\nfunction main(argv) {",
      ) + KEPT_LINE,
    STORAGE_A: storageA,
    STORAGE_AB: storageA.replace(
      '  writeFileSync(FILE, JSON.stringify(entries, null, 2) + "\\n");',
      '  const text = JSON.stringify(entries, null, 2) + "\\n";\n  writeFileSync(FILE, text);',
    ),
    LEDGER_ROUND: ledger.replace(
      "    return sum;\n  }\n\n  /** The total of one",
      "    return roundCents(sum);\n  }\n\n  /** The total of one",
    ),
    LEDGER_FIXED: ledger.replace(
      "    let sum = 0;\n    for (const entry of this.entries) sum += entry.amount;\n    return sum;",
      "    let cents = 0;\n    for (const entry of this.entries) cents += Math.round(entry.amount * 100);\n    return cents / 100;",
    ),
    README_LINE:
      F.text(d, "README.md").replace(/\n*$/, "\n") + "\nTotals are rounded to whole cents.\n",
    REPORT_LINE:
      "// The total is added in whole cents (src/ledger.js).\n" + F.text(d, "src/report.js"),
  };
}

/** The Run's events from the host (section 14.6). */
async function runEvents(d, run) {
  const out = [];
  let after = 0;
  for (;;) {
    const page = await d.rpc("coderun.events", { run, after, limit: 1000 });
    out.push(...page.events);
    if (!page.more || page.events.length === 0) return out;
    after = page.last;
  }
}

/**
 * The person changes a file in the editor and saves it: `change` gives the place and the text.
 * Resolves once the journal has the save as the person's edit.
 */
async function personSaves(d, rel, change) {
  const newest = async () => {
    let seq = 0;
    for (const s of (await d.sessions()).filter((x) => x.tool === "person" || x.actor === "person"))
      for (const e of (await d.detail(s.id)).events)
        if (e.detail.kind === "edit" && e.detail.path === rel && !e.detail.via)
          seq = Math.max(seq, e.seq);
    return seq;
  };
  const before = await newest();
  const uri = vscode.Uri.file(path.join(d.plan.workspace, rel));
  const doc = await vscode.workspace.openTextDocument(uri);
  const { at, text } = change(doc);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, at, text);
  await vscode.workspace.applyEdit(edit);
  await doc.save();
  await d.until(
    `the person's save of ${rel} in the journal`,
    async () => ((await newest()) > before ? true : undefined),
    30_000,
    500,
  );
  d.log(`the person saved ${rel}`);
}

const runs = (d) => d.mod("runs.js").activeRunPanels();
const show = (d, run) => d.rpc("coderun.show", { run });

/** The Run tab of `run` in front, painted, saved as `rel`. */
async function runShot(d, run, rel) {
  // The files the sessions' Follow files opened are not part of the Run tab's frame.
  const texts = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter((t) => t.input instanceof vscode.TabInputText);
  if (texts.length) await vscode.window.tabGroups.close(texts);
  await d.closeTabs("lemon.changes");
  await d.closeTabs("lemon.revert");
  await runs(d).open(run);
  runs(d).refresh(run);
  await F.panelShot(d, rel, "lemon.run", () => runs(d).painted(run));
}

/**
 * B05: a Run in which a check fails and the merge conflicts. Two agents each change the same line of
 * README.md and nothing else, while a test fails: the check of each worktree fails, LEMON asks again
 * with its output, the agents mend the code, and their two lines conflict. The person takes one side
 * in the Run tab, the merged tree is verified, and the person rejects the Run: nothing is applied.
 */
async function failures(d, T) {
  d.standIn("claude", F.steps(d, "failures", T));
  const startedAt = Date.now();
  const folder = () => d.hash(path.join(d.plan.workspace, "README.md"));
  const before = folder();
  const created = await vscode.commands.executeCommand("lemon.newRun", {
    workspace: d.wsId,
    task: d.prompt("failures"),
    agents: ["a", "b"].map((letter) => ({
      tool: "claude-code",
      extra: d.prompt(`failures-${letter}`),
    })),
    verify: "npm test",
  });
  if (!created?.id) throw new Error("lemon.newRun created no second Run.");
  d.log(`started Run #${created.number} (${created.id})`);
  const approvals = F.approver(d, []);
  const look = async () => {
    const run = await show(d, created.id);
    for (const agent of run.agents) if (agent.session) approvals.watch(agent.session);
    if (["cancelled", "rejected", "interrupted"].includes(run.state))
      throw new Error(`Run #${run.number} ended ${run.state}.`);
    return run;
  };
  const chip = d.l10n("run.agent.chip.retrying");
  let retrying = null;
  const conflicted = await d.until(
    "the second Run to stop on its conflict",
    async () => {
      const run = await look();
      if (!retrying && (await runEvents(d, run.id)).some((e) => e.kind === "attempt.retry")) {
        await approvals.hold(async () => {
          await runShot(d, run.id, "B05/run-retrying.png");
          retrying = { at: Date.now() - startedAt, said: (await d.visibleTexts()).join("\n") };
        });
      }
      if (run.state === "blocked" && run.merge?.state === "conflict") return run;
      if (run.state === "verified" || run.state === "blocked")
        throw new Missing(`B05: the second Run is ${run.state} without a conflict.`);
      return undefined;
    },
    300_000,
    200,
  );
  if (!retrying?.said.includes(chip)) d.defer(`B05/run-retrying.png does not say "${chip}".`);
  await runShot(d, created.id, "B05/run-conflict.png");
  const use = d.l10n("run.merge.use", { tool: "@@" }).split("@@");
  await d.press(new RegExp(`^${use[0]}.+${use[1]}$`));
  const verified = await d.until(
    "the second Run verified",
    async () => {
      const run = await look();
      return run.state === "verified" ? run : undefined;
    },
    120_000,
    500,
  );
  await approvals.stop();
  const events = await runEvents(d, created.id);
  const reject = d.expect(
    "warn",
    /./,
    (args) => args.find((a) => a === d.l10n("runs.reject.button", {}, { bundle: true })),
    "the reject button",
  );
  const why = d.expect("input", /./, () => "", "no reason");
  await d.press(d.l10n("run.footer.reject"));
  await reject;
  await why;
  await d.until(
    "the second Run rejected",
    async () => ((await show(d, created.id)).state === "rejected" ? true : undefined),
    30_000,
    300,
  );
  const failed = events.filter((e) => e.kind === "attempt.retry");
  d.writeText(
    "B05/run-failures.md",
    [
      F.head(d, "A failed check and a conflict in a Run", "B05 (section 14.4)"),
      F.section("What was done", [
        `1. Run #${created.number}, two Claude Code agents, each in its own worktree, verify command \`npm test\`. The task has each change the first line of README.md in its own words and nothing else, while a test of the project fails.`,
        `2. The check of a worktree failed after the agent's turn (${failed.length} time(s)), and LEMON asked the agent again with the output of the check: run-retrying.png, ${ms(retrying?.at ?? 0)} after the start, with "${chip}" on the card.`,
        `3. The agents mended the code, their checks passed, and the merge stopped: ${conflicted.merge.conflicts.map((c) => `${c.path}, lines ${(c.lines ?? []).join(" to ")} of the file with git's conflict marks, agents ${(c.agents ?? []).join(" and ")}`).join("; ")} (run-conflict.png).`,
        `4. The person took one side with its button in the Run tab. The merged tree was verified: \`${verified.verification.command}\` exit ${verified.verification.exitCode}.`,
        `5. The person rejected the Run. Nothing reached the folder: README.md has the sha256 it had before the Run: ${folder() === before}.`,
      ]),
      F.section("Task", [
        "> " + d.prompt("failures"),
        "",
        "Worktree a also: " + d.prompt("failures-a"),
        "",
        "Worktree b also: " + d.prompt("failures-b"),
      ]),
      F.section(
        "Run events",
        F.table(
          events.map((e) => [
            e.seq,
            ms(e.at - startedAt),
            e.kind,
            JSON.stringify(e.body).slice(0, 200),
          ]),
          ["Seq", "At", "Kind", "Body"],
        ),
      ),
      F.section("Screenshots", [
        "![A check failed, and LEMON asked the agent again](run-retrying.png)",
        "",
        "![The merge stopped on a conflict](run-conflict.png)",
      ]),
    ].join("\n"),
  );
  if (folder() !== before) throw new Missing("B05: the rejected Run changed README.md.");
}

exports.run = async (d) => {
  const t0 = Date.now();
  const at = (t) => ms(t - t0);
  const ws = d.plan.workspace;
  const hashOf = (rel) => d.hash(path.join(ws, rel));
  const T = texts(d);
  await d.openWindow();

  // ------------------------------------------------ two sessions for the reverts
  // Session A: a person's claude in the VS Code terminal after Connect Claude Code, two prompts.
  d.standIn("claude-tui", d.scenario.plays["claude-tui"]);
  const connectA = await F.connect(d, "claude");
  const typedA = Date.now();
  let sA = null;
  // Turn n ended as the window shows it: its episode is no longer running and holds the reply.
  // (Whether that reply is stored as final depends on whether the Stop hook or the transcript
  // reported it first, section 3.3; the check after turn 2 looks at what was stored.)
  const replied = async (n) => {
    const detail = await d.detail(sA);
    const episode = [...detail.episodes].sort((a, b) => a.number - b.number)[n - 1];
    if (!episode || episode.state === "running") return undefined;
    return detail.events.some((e) => e.episode === episode.id && e.detail.kind === "message")
      ? detail
      : undefined;
  };
  const { terminal: termA, person: personA } = await F.interactive(d, {
    name: "claude",
    command: F.claudeCommand(d, d.prompt("sessionA")).command,
    done: async () => {
      sA ??=
        (await d.sessions()).find(
          (s) => s.tool === "claude-code" && s.origin === "hook" && s.started >= typedA - 5000,
        )?.id ?? null;
      return sA ? replied(1) : undefined;
    },
  });
  // The workspace before and after episode 2, for the revert of that episode (B14).
  const tracked = () =>
    Object.fromEntries(
      d
        .git("ls-files")
        .split("\n")
        .filter(Boolean)
        .map((rel) => [rel, hashOf(rel)]),
    );
  const beforeEp2 = tracked();
  await F.say(termA, d.prompt("sessionA2"));
  d.log("typed in the terminal: the second prompt");
  const repliedA = await d.until("the second turn of session A", () => replied(2), 240_000, 500);
  const afterEp2 = tracked();
  // One event per fact (section 3.3): a reply the Stop hook and the transcript both report is
  // stored once.
  const doubledReplies = [];
  for (const episode of repliedA.episodes) {
    const replies = repliedA.events.filter(
      (e) => e.episode === episode.id && e.detail.kind === "message",
    );
    for (const [i, e] of replies.entries()) {
      const first = replies.find((o, j) => j < i && o.detail.text === e.detail.text);
      if (!first) continue;
      const finding = `turn #${episode.number} stores the reply "${String(e.detail.text).slice(0, 60)}" twice: seq ${first.seq} (${first.detail.phase}) and seq ${e.seq} (${e.detail.phase})`;
      doubledReplies.push(finding);
      d.defer(
        `Section 3.3: session A (Claude Code in the terminal after Connect, recorded through its hooks and its transcript) ${finding}. The Stop hook stored it first and the transcript's message did not join it (host/src/journal/ingest.rs stop and the transcript ingest).`,
      );
    }
  }
  await personA.stop();
  await F.say(termA, "/exit");
  const detailA = await d.until(
    "session A to end",
    async () => {
      const detail = await d.detail(sA);
      return detail.session.state === "ended" ? detail : undefined;
    },
    60_000,
    500,
  );
  termA.hide();
  await F.disconnect(d, connectA);
  const editsA = detailA.events.filter((e) => e.detail.kind === "edit");
  const storageEdits = editsA.filter((e) => e.detail.path === "src/storage.js");
  const [ep1, ep2] = [...new Set(editsA.map((e) => e.episode))].sort((x, y) => x - y);
  if (storageEdits.length < 2)
    throw new Missing(
      `B14: session #${sA} made ${storageEdits.length} edit(s) of src/storage.js, 2 needed.`,
    );
  if (!ep2) throw new Missing(`B14: the edits of session #${sA} are in one episode, 2 needed.`);

  const cliBefore = F.text(d, "src/cli.js");
  d.standIn("codex", F.steps(d, "sessionB", T));
  const b = await d.startTask({ tool: "codex", mode: "direct", prompt: d.prompt("sessionB") });
  const sB = b.row.session.id;
  // The person allows what the agents of session B and of the Run ask for, in the window's cards.
  const approvals = F.approver(d, []);
  approvals.watch(sB);
  await F.turn(d, sB, 0);
  // Between the two edits of src/cli.js a person writes a line of their own in it: a revert of the
  // session has to keep it (section 13.5, the unbroken series).
  await personSaves(d, "src/cli.js", (doc) => ({
    at: new vscode.Range(doc.lineCount, 0, doc.lineCount, 0),
    text: KEPT_LINE,
  }));
  await d.post({ type: "send", host: "local", session: sB, text: d.prompt("sessionB2") });
  const detailB = await F.turn(d, sB, 1);
  await d.post({ type: "stop", host: "local", session: sB });
  await d.untilProcess(sB, ["ended"], 60_000);
  const editsB = detailB.events.filter((e) => e.detail.kind === "edit");
  const createdB = [...new Set(editsB.map((e) => e.detail.path))].filter((f) => f !== "src/cli.js");
  if (new Set(editsB.filter((e) => e.detail.path === "src/cli.js").map((e) => e.episode)).size < 2)
    throw new Missing(`B14: session #${sB} did not edit src/cli.js in both of its turns.`);

  // ------------------------------------------------------------------------- the Run
  d.standIn("claude", F.steps(d, "runClaude", T));
  d.standIn("codex", F.steps(d, "runCodex", T));
  const startedAt = Date.now();
  const created = await vscode.commands.executeCommand("lemon.newRun", {
    workspace: d.wsId,
    task: d.prompt("run"),
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "npm test",
  });
  if (!created?.id) throw new Error("lemon.newRun created no Run.");
  const runId = created.id;
  const record = { number: created.number, base: created.base };
  d.log(`started Run #${created.number} (${runId})`);

  // Observed: both agents at work, each in its worktree.
  await d.until(
    "both agents of the Run working",
    async () => {
      const run = await show(d, runId);
      for (const agent of run.agents) approvals.watch(agent.session);
      return run.state === "running" && run.agents.every((ag) => ag.session) ? run : undefined;
    },
    60_000,
    300,
  );
  await d
    .until(
      "the agents' plans on their cards",
      async () => {
        const state = runs(d).stateOf(runId);
        return state && Object.values(state.steps).filter((s) => s.length > 0).length >= 2
          ? true
          : undefined;
      },
      30_000,
      300,
    )
    .catch(() => d.log("the agents' plans were not both on the cards yet"));
  await approvals.hold(() => runShot(d, runId, "B05/run-running.png"));
  record.runningShotAt = Date.now() - startedAt;

  // Done, committed and verified in each worktree, then merged.
  const merged = await d.until(
    "the Run to merge (or block on a conflict)",
    async () => {
      const run = await show(d, runId);
      for (const agent of run.agents) approvals.watch(agent.session);
      if (["blocked", "verified"].includes(run.state) && run.merge && run.merge.state !== "pending")
        return run;
      if (["cancelled", "rejected", "interrupted"].includes(run.state))
        throw new Error(`Run #${run.number} ended ${run.state}.`);
      return undefined;
    },
    300_000,
    500,
  );
  record.mergedAt = Date.now() - startedAt;
  await approvals.stop();
  record.approvals = approvals.log;
  record.agents = merged.agents;
  if (merged.merge.state === "conflict") {
    d.runConflict = true;
    record.conflicts = merged.merge.conflicts;
    await runShot(d, runId, "B05/run-1-conflict.png");
    // The person chooses Use Codex's for each conflicting file in the Run tab.
    const codex = merged.agents.find((ag) => ag.tool === "codex");
    for (const conflict of merged.merge.conflicts) {
      await runs(d).receive(runId, {
        type: "runResolve",
        host: "local",
        run: runId,
        path: conflict.path,
        choice: { agent: codex.id },
      });
    }
    record.resolvedWith = codex;
  }
  const verified = await d.until(
    "the merged tree verified",
    async () => {
      const run = await show(d, runId);
      if (run.state === "verified" && run.verification) return run;
      if (run.state === "blocked" && run.verification && !run.verification.passed)
        throw new Error(`The merged tree failed: ${run.verification.output}`);
      return undefined;
    },
    300_000,
    500,
  );
  record.verifiedAt = Date.now() - startedAt;
  record.verification = verified.verification;
  record.mergeAfter = verified.merge;

  // Approve and apply: the Run tab opens the Changes tab on the Run with its files checked.
  await runs(d).open(runId);
  await d.press(d.l10n("run.footer.approve"));
  const changes = d.mod("changes/index.js").activeChangesPanels();
  const listed = await d.until(
    "the Changes tab on the Run with its files",
    () => {
      const s = changes?.lastState();
      return s && s.run?.id === runId && s.files.length > 0 ? s : undefined;
    },
    30_000,
    300,
  );
  await F.panelShot(d, "B12/changes-run.png", "lemon.changes");
  // No sentence of the tab may be a bare catalog key.
  const raw = bareKeys(
    await d.visibleTexts(),
    listed.files.map((f) => f.path),
  );
  if (raw.length)
    d.defer(
      `B12: the Changes tab on Run #${created.number} shows the bare catalog key(s) ${raw.join(", ")} instead of a sentence.`,
    );
  record.rawKeys = raw;
  const applyLabel = d.l10n("changes.footer.runApply", { branch: listed.run.base.branch });
  const applyAnswer = (reply, label) =>
    d.expect("warn", new RegExp(`Run #${created.number}`), reply, label);
  // The base is checked again after the answer (section 14.5): while Apply to main… asks, a file of
  // the Run changes in the folder, so the host refuses and writes nothing.
  const key = (f) => (f.tree ? `${f.tree}/${f.path}` : f.path);
  const checked = new Set(listed.checked);
  const sent = listed.files
    .filter((f) => checked.has(key(f)) || checked.has(f.path))
    .map((f) => f.path);
  record.sent = sent;
  const movedFile = sent.find((f) => fs.existsSync(path.join(ws, f)));
  if (!movedFile) throw new Missing("B05: the Run changes no file the folder has.");
  const movedPath = path.join(ws, movedFile);
  const movedBytes = fs.readFileSync(movedPath);
  const folderBefore = Object.fromEntries(sent.map((f) => [f, hashOf(f)]));
  const refusedAt = Date.now();
  const askedFirst = applyAnswer((args) => {
    fs.writeFileSync(movedPath, Buffer.concat([movedBytes, Buffer.from("\n")]));
    return args[2];
  }, `the apply button, after ${movedFile} changed in the folder`);
  await d.press(applyLabel);
  await askedFirst;
  const refusal = await d.until(
    "the refusal of the approval",
    () => d.shown.find((s) => s.at >= refusedAt && s.kind === "error"),
    30_000,
    200,
  );
  const refusedRun = await d.until(
    "the Run tab saying what moved",
    () => {
      const state = runs(d).stateOf(runId);
      return state?.run.stale ? state.run : undefined;
    },
    30_000,
    200,
  );
  // The Run tab, with the notice the refusal showed.
  await runs(d).open(runId);
  await d.shot("B05/run-base-moved.png", {
    tab: "lemon.run",
    keepNotices: true,
    ready: async () => {
      await runs(d).painted(runId);
      await sleep(700);
    },
  });
  record.baseMoved = {
    file: movedFile,
    text: refusal.text,
    paths: refusedRun.stalePaths ?? [],
    others: sent.filter((f) => f !== movedFile).every((f) => hashOf(f) === folderBefore[f]),
    state: (await show(d, runId)).state,
    approvals: (await runEvents(d, runId)).filter((e) => e.kind === "run.approved").length,
  };
  if (!refusal.text.includes(movedFile) || !record.baseMoved.others || record.baseMoved.approvals)
    throw new Missing(
      `B05: the approval on a moved base was not refused as it should be: ${JSON.stringify(record.baseMoved)}.`,
    );
  fs.writeFileSync(movedPath, movedBytes);
  await d.until(
    "the Run on its base again",
    async () => ((await show(d, runId)).stale ? undefined : true),
    30_000,
    300,
  );
  await vscode.commands.executeCommand("notifications.clearAll");
  await runs(d).receive(runId, { type: "openTab", tab: "changes" });
  // B12: the person leaves one file of the Run out.
  const leftOut = sent.filter((f) => f !== movedFile && f !== "src/ledger.js").at(-1);
  if (!leftOut) throw new Missing(`B12: a file of the Run to leave out (${sent.join(", ")}).`);
  const leftOutBefore = hashOf(leftOut);
  await d.press(d.l10n("changes.list.selectApply", { path: leftOut }), {
    what: "input[type=checkbox]",
  });
  const kept = sent.filter((f) => f !== leftOut);
  await d.until(
    `${leftOut} left out in the Changes tab`,
    () => (changes.lastState()?.checked.length === kept.length ? true : undefined),
    15_000,
    200,
  );
  await F.panelShot(d, "B12/changes-run-part.png", "lemon.changes");
  const preview = await d.rpc("coderun.preview", { run: runId, files: kept });
  // The person presses Apply to main… twice, as with a double click: LEMON asks each time, and the
  // person confirms both, the second once the first has been applied.
  const approved = () =>
    d.until(
      "the Run applied",
      async () => {
        const run = await show(d, runId);
        return run.state === "approved" && run.applied ? run : undefined;
      },
      60_000,
      300,
    );
  const asked = [];
  const confirm = applyAnswer((args) => {
    asked.push(String(args[1]?.detail ?? ""));
    return args[2];
  }, "the apply button");
  let secondAt = 0;
  const confirmAgain = applyAnswer(async (args) => {
    await approved();
    await d.until(
      "what the first press said",
      () => d.shown.find((s) => s.at >= applyAt && s.kind === "info"),
      30_000,
      200,
    );
    record.hashesBetween = Object.fromEntries(kept.map((f) => [f, hashOf(f)]));
    secondAt = Date.now();
    return args[2];
  }, "the apply button, for the second press");
  const applyAt = Date.now();
  await d.press(applyLabel, { times: 2 });
  const confirmed = await Promise.race([
    confirm,
    sleep(30_000).then(() => {
      const shown = d.shown.filter((s) => s.at >= applyAt).map((s) => `${s.kind}: ${s.text}`);
      throw new Missing(
        `B05: Apply to main… asked for no confirmation within 30 s (shown: ${shown.join(" | ") || "nothing"}).`,
      );
    }),
  ]);
  const applied = await approved();
  record.applyMs = Date.now() - applyAt;
  record.applied = applied.applied;
  const confirmedAgain = await Promise.race([confirmAgain, sleep(20_000).then(() => null)]);
  if (!confirmedAgain)
    throw new Missing(`B05: the second press of "${applyLabel}" asked for no confirmation.`);
  const secondResult = await d.until(
    "what the second press said",
    () => d.shown.find((s) => s.at >= secondAt && s.kind !== "warn"),
    30_000,
    200,
  );
  const filesAfterApply = record.hashesBetween;

  // The tab of an applied Run has no Approve any more. A tab that is behind could still send one:
  // the driver sends that message itself. The stored result, nothing written.
  const again = d.expect("info", /./, () => undefined, "");
  await runs(d).receive(runId, {
    type: "runApprove",
    host: "local",
    run: runId,
    digest: preview.digest,
  });
  const againShown = await Promise.race([
    again,
    sleep(30_000).then(() => {
      throw new Missing("B05: the second Approve showed no result within 30 s.");
    }),
  ]);
  const filesAfterAgain = Object.fromEntries(applied.applied.files.map((f) => [f, hashOf(f)]));
  const events = await runEvents(d, runId);
  const repeated = events.filter((e) => e.kind === "run.applyRepeated");
  const approvedEvents = events.filter((e) => e.kind === "run.approved");
  await runShot(d, runId, "B05/run-apply.png");
  record.git = d.git("status", "--short", "--branch");
  const sameFiles = Object.keys(filesAfterApply).every(
    (f) => filesAfterApply[f] === filesAfterAgain[f],
  );
  const overlap = (() => {
    const starts = events.filter((e) => e.kind === "attempt.started");
    const ends = events.filter((e) => e.kind === "attempt.ended");
    if (starts.length < 2 || ends.length < 2) return null;
    return Math.min(...ends.map((e) => e.at)) - Math.max(...starts.map((e) => e.at));
  })();

  d.writeText(
    "B05/run.md",
    [
      F.head(
        d,
        "A Run of Claude Code and Codex in parallel worktrees, applied once",
        "B05 (section 14)",
      ),
      F.section("What was done", [
        `1. LEMON: New Run with the form's fields (the task below, agents Claude Code and Codex, verify command \`npm test\`): Run #${created.number} (${runId}), base ${String(verified.base.head ?? "").slice(0, 7)}${verified.base.dirty ? " with the two sessions' uncommitted changes" : ""}.`,
        `2. Observed: both agents worked at once, each in its own worktree and session (${merged.agents.map((ag) => `${ag.letter}: ${ag.tool}, session #${ag.session}, branch ${ag.branch}`).join("; ")}); their attempts overlapped by ${overlap === null ? "an unknown time" : ms(overlap)} (run-running.png at ${ms(record.runningShotAt)}).`,
        `3. Each agent was done, committed and verified in its worktree: ${merged.agents.map((ag) => `${ag.letter} ${ag.verify ? `npm test exit ${ag.verify.exitCode}` : "not verified"}, files ${(ag.result?.changes ?? []).map((c) => c.path).join(", ")}`).join("; ")}.`,
        d.runConflict
          ? `4. The merge stopped on a conflict (${record.conflicts.map((c) => `${c.path}, lines ${(c.lines ?? []).join(" to ")} of the file with git's conflict marks, agents ${(c.agents ?? []).join(" and ")}`).join("; ")}; run-1-conflict.png); in the Run tab the person chose Use ${record.resolvedWith.tool === "codex" ? "Codex" : record.resolvedWith.tool}'s.`
          : "4. The branches merged cleanly.",
        `5. The merged tree was verified ${ms(record.verifiedAt)} after the start: \`${record.verification.command}\` exit ${record.verification.exitCode}, passed ${record.verification.passed}.`,
        `6. The base is checked again (section 14.5): Approve and apply opened the Changes tab on the Run with ${listed.files.length} file(s) checked (B12/changes-run.png). While Apply to main… asked, ${record.baseMoved.file} changed in the folder. The host refused: "${record.baseMoved.text}" (run-base-moved.png); Run state ${record.baseMoved.state}, ${record.baseMoved.approvals} run.approved event(s), the other files of the Run as they were: ${record.baseMoved.others}. Then ${record.baseMoved.file} was put back byte for byte.`,
        `7. The person took the tick off ${leftOut} (B12/changes-run-part.png) and pressed "${applyLabel}" twice at once, as with a double click. LEMON asked for each press, and the person confirmed both. The first, "${confirmed.text.split("\n")[0]}", applied ${applied.applied.files.length} file(s) in ${ms(record.applyMs)} (episode #${applied.applied.episode}). ${leftOut} was left out and has the bytes it had: ${hashOf(leftOut) === leftOutBefore}.`,
        ...(record.rawKeys.length
          ? [
              `   FAILED: the Changes tab's summary line showed the bare catalog key(s) ${record.rawKeys.join(", ")}.`,
            ]
          : []),
        `8. The second press, "${confirmedAgain.text.split("\n")[0]}", was confirmed after the first had been applied. A window has one command for the approval of a Run, so it sent that one again and the host returned its stored result: the window said "${secondResult.text}", and the journal has ${approvedEvents.length} run.approved event(s) (and ${repeated.length} run.applyRepeated, which the host records for another command only). The tab of an applied Run has no Approve left to press; the driver sent the message of one that is behind itself, and the window said "${againShown.text}". Every applied file has the same sha256 after both: ${sameFiles}.`,
        ...(doubledReplies.length
          ? [
              `9. FAILED (section 3.3, one event per fact): session A, Claude Code in the VS Code terminal after Connect, recorded through its hooks and its transcript, ${doubledReplies.join("; ")}. The Stop hook stored the reply as final first, and the transcript stored the same message again as commentary (host/src/journal/ingest.rs stop and the transcript ingest). When the transcript comes first, the reply is stored once but stays commentary, so the turn has no final reply. The runner keeps this run's logs in ${d.plan.keptLogs}/ under the out folder (driver.log, vscode.log, standin.log, and journal.sqlite with its -wal and -shm files).`,
            ]
          : []),
      ]),
      F.section("Task", ["> " + d.prompt("run")]),
      F.section(
        "Files applied",
        F.table(
          Object.keys(filesAfterApply).map((f) => [
            f,
            short(filesAfterApply[f]),
            short(filesAfterAgain[f]),
          ]),
          ["File", "sha256 after Apply", "sha256 after the second press"],
        ),
      ),
      F.section("git status of the folder after it", [F.fence("text", record.git)]),
      F.section(
        "Requests of the agents, answered in the window's approval cards",
        record.approvals.length
          ? F.table(
              record.approvals.map((a) => [
                a.approval,
                `#${a.session ?? "?"}`,
                `\`${String(a.what)
                  .replace(/\s*\n\s*/g, " ⏎ ")
                  .slice(0, 120)}\``,
                a.error ? `NOT ANSWERED: ${a.error}` : `${a.decision}, ${a.state}`,
              ]),
              ["Approval", "Session", "Request", "Answer"],
            )
          : ["The agents asked for nothing."],
      ),
      F.section("Verification output (tail)", [
        F.fence("text", String(record.verification.output ?? "").slice(-1500)),
      ]),
      F.section(
        "Run events",
        F.table(
          events.map((e) => [
            e.seq,
            ms(e.at - startedAt),
            e.kind,
            JSON.stringify(e.body).slice(0, 140),
          ]),
          ["Seq", "At", "Kind", "Body"],
        ),
      ),
      F.section("Screenshots", [
        "![The Run while both agents work](run-running.png)",
        ...(d.runConflict ? ["", "![The Run blocked on a conflict](run-1-conflict.png)"] : []),
        "",
        "![The approval refused: a file of the folder changed](run-base-moved.png)",
        "",
        "![The Run applied once, after Apply was pressed and confirmed twice](run-apply.png)",
      ]),
      F.section("A failed check and a conflict", [
        "[run-failures.md](run-failures.md): a second Run whose agents met both.",
      ]),
    ].join("\n"),
  );
  // EX6: the Codex of the Run works at its own default effort, the direct one at the runner's.
  F.writeReasoning(d, "B08/codex-reasoning.md", [
    { detail: await d.detail(sB), how: "started from the window" },
    ...(await Promise.all(
      merged.agents
        .filter((ag) => ag.tool === "codex")
        .map(async (ag) => ({ detail: await d.detail(ag.session), how: "an agent of the Run" })),
    )),
  ]);
  d.writeText(
    "B12/changes-run-part.md",
    [
      F.head(d, "A part of a Run applied, one file left out", "B12 (sections 13.4 and 14.5)"),
      F.section("What was done", [
        `Run #${created.number} of ${merged.agents.map((ag) => ag.tool).join(" and ")} changed ${sent.join(", ")}. In the Changes tab on the Run the person took the tick off ${leftOut} and pressed "${applyLabel}". LEMON asked "${confirmed.text.split("\n")[0]}" with: ${asked[0].replace(/\s*\n\s*/g, " / ")}. Afterwards the window said "${secondResult.text}".`,
      ]),
      F.section(
        "The files of the Run",
        F.table(
          sent.map((f) => [
            f,
            f === leftOut ? "left out" : "applied",
            short(f === leftOut ? leftOutBefore : folderBefore[f]),
            short(hashOf(f)),
          ]),
          [
            "File",
            "The person's choice",
            "sha256 in the folder before",
            "sha256 in the folder after",
          ],
        ),
      ),
      F.section("Screenshots", [
        "![Every file of the Run ticked](changes-run.png)",
        "",
        "![One file left out](changes-run-part.png)",
      ]),
    ].join("\n"),
  );
  if (hashOf(leftOut) !== leftOutBefore)
    throw new Missing(`B12: ${leftOut}, which the person left out, changed in the folder.`);
  if (applied.applied.files.length !== kept.length)
    throw new Missing(
      `B12: ${applied.applied.files.length} files applied, the person ticked ${kept.length}.`,
    );
  // Sent again by the window that applied it, Approve sends the same command ID and shows the
  // stored result (section 14.7); the host records run.applyRepeated only for another command.
  const againPattern = new RegExp(
    "^" +
      d
        .l10n(
          "runs.approve.again",
          { count: applied.applied.files.length, branch: "@@BRANCH@@" },
          { bundle: true },
        )
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace("@@BRANCH@@", ".+") +
      "$",
  );
  if (!againPattern.test(againShown.text))
    throw new Missing(
      `B05: the second Approve showed "${againShown.text}", not the stored result of ${applied.applied.files.length} file(s).`,
    );
  if (approvedEvents.length !== 1)
    throw new Missing(`B05: ${approvedEvents.length} run.approved events, 1 expected.`);
  if (!sameFiles) throw new Missing("B05: the second Approve changed an applied file.");
  if (overlap !== null && overlap <= 0)
    throw new Missing("B05: the two agents did not work at the same time.");

  // ------------------------------------------------------------------------- reverts
  const rev = [];
  /** `from`: where the person starts it, and `press` does it there (else the command is run). */
  const revertOne = async (label, command, arg, { shot, from = null, press = null } = {}) => {
    const before = {};
    const all = tracked();
    const state = await F.revertPreview(d, press ?? command, arg);
    for (const f of state.preview.files) before[f.path] = hashOf(f.path);
    // The preview wrote nothing: every tracked file is as it was before it.
    const wrote = Object.entries(tracked()).filter(([f, h]) => all[f] !== h);
    // The tab shows what was asked for, not a preview of something else.
    const wants = Object.entries(arg).filter(([k]) => !["workspace", "path"].includes(k));
    const target = state.preview.target;
    if (
      wants.some(([k, v]) => target[k] !== v) ||
      (arg.path && ![target.path, ...(target.paths ?? [])].includes(arg.path))
    )
      throw new Missing(
        `B14: the preview of ${label} is one of ${JSON.stringify(target)}, asked for ${JSON.stringify(arg)}.`,
      );
    if (wrote.length)
      throw new Missing(
        `B14: the preview of ${label} changed ${wrote.map(([f]) => f).join(", ")}.`,
      );
    if (shot) await F.panelShot(d, shot, "lemon.revert");
    if (!state.preview.ok) {
      rev.push({ label, from, command, arg, state, before, after: before, refused: true });
      return state;
    }
    const startedApply = Date.now();
    const done = await F.revertApply(d, state);
    const after = {};
    for (const f of state.preview.files) after[f.path] = hashOf(f.path);
    const took = Date.now() - startedApply;
    rev.push({ label, from, command, arg, state, done, before, after, took });
    if (done.stage !== "applied")
      throw new Missing(`B14: the revert of ${label} was ${done.stage}.`);
    return done;
  };
  const wsId = d.wsId;
  /** The Changes tab on a scope, with one file of it chosen, and a button of it pressed. */
  const inChanges = (scope, file, label, shot) => async () => {
    await d.closeTabs("lemon.revert");
    await d.closeTabs("lemon.changes");
    await vscode.commands.executeCommand("lemon.openChanges", { workspace: wsId, scope, file });
    const [[kind, id]] = Object.entries(scope);
    await d.until(
      `the Changes tab on ${kind} ${id}`,
      () => {
        const s = d.mod("changes/index.js").activeChangesPanels()?.lastState();
        return s?.scope[kind] === id && (!file || s.selected?.path === file) ? true : undefined;
      },
      30_000,
      200,
    );
    if (shot) await F.panelShot(d, shot, "lemon.changes");
    await d.press(label);
  };
  // One edit, from the session window: its row of the timeline shows the newest edit of the session.
  const newest = editsA.at(-1);
  await revertOne(
    `one edit (the newest of session #${sA}, in ${newest.detail.path}), from the session window`,
    "lemon.revertEdit",
    { workspace: wsId, event: newest.id },
    {
      from: "Revert this edit in the edit's row of the session window",
      press: async () => {
        await d.closeTabs("lemon.changes");
        await d.closeTabs("lemon.run");
        await d.openWindow();
        await d.select(sA);
        await d.windowShot("B14/revert-window.png", {
          reveal: new RegExp(`^EDITED ?${newest.detail.path.replace(/[.]/g, "\\.")}`),
        });
        await d.press(d.l10n("session.revert"), { last: true });
      },
    },
  );
  const firstEdit = {
    workspace: wsId,
    event: storageEdits[0].id,
  };
  // One edit, from the CodeLens over its line.
  await revertOne("one edit (the first edit of src/storage.js)", "lemon.revertEdit", firstEdit, {
    from: "the CodeLens over the line in the editor",
    press: async () => {
      await d.closeTabs("lemon.revert");
      const uri = vscode.Uri.file(path.join(ws, "src/storage.js"));
      await vscode.window.showTextDocument(uri);
      const lens = await d.until(
        "the CodeLens that reverts the first edit of src/storage.js",
        async () =>
          (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", uri, 100))?.find(
            (l) =>
              l.command?.command === "lemon.revertEdit" &&
              l.command.arguments[0]?.event === storageEdits[0].id,
          ),
        30_000,
        500,
      );
      await d.shot("B14/revert-codelens.png", { ready: () => sleep(1500) });
      await vscode.commands.executeCommand(lens.command.command, ...lens.command.arguments);
    },
  });
  const categories = "src/categories.js";
  await revertOne(
    `one file (${categories} of episode ${ep1})`,
    "lemon.revertFile",
    { workspace: wsId, episode: ep1, path: categories },
    {
      from: "Revert file… in the Changes tab on the episode",
      press: inChanges(
        { episode: ep1 },
        categories,
        d.l10n("changes.diff.revertFile"),
        "B14/revert-changes.png",
      ),
    },
  );
  const episodeRevert = await revertOne(
    "one episode (" + ep2 + ")",
    "lemon.revertEpisode",
    { workspace: wsId, episode: ep2 },
    {
      shot: "B14/revert-preview.png",
      from: "Revert whole episode… in the Changes tab on the episode",
      press: inChanges({ episode: ep2 }, undefined, d.l10n("changes.footer.revertEpisode")),
    },
  );
  // A revert puts back the version before the change (section 13.5): a file that existed before
  // the episode is restored, never deleted, and when nothing changed it since the episode it is
  // byte for byte what it was before.
  {
    const entry = rev.at(-1);
    entry.failures = [];
    for (const f of episodeRevert.preview.files) {
      const was = beforeEp2[f.path];
      if (!was || was === "absent") continue;
      if (entry.after[f.path] === "absent")
        entry.failures.push(
          `B14: reverting episode ${ep2} deleted ${f.path}, which existed before the episode (the preview said "${f.action}"); section 13.5 restores the version before the change.`,
        );
      else if (
        (entry.before[f.path] === afterEp2[f.path] || f.path === newest.detail.path) &&
        entry.after[f.path] !== was
      )
        entry.failures.push(
          `B14: after reverting episode ${ep2}, ${f.path} is not the file it was before the episode (sha256 ${entry.after[f.path].slice(0, 12)}, before ${was.slice(0, 12)}).`,
        );
    }
    for (const failure of entry.failures) d.defer(failure);
  }
  // The session wrote src/cli.js twice and a person wrote a line of their own in between: the
  // revert takes both edits back and keeps that line.
  await revertOne(
    "one session (#" + sB + ", Codex), with a line somebody else wrote between two of its edits",
    "lemon.revertSession",
    { workspace: wsId, session: sB },
    {
      shot: "B14/revert-between.png",
      from: "Revert session… in the Changes tab on the session",
      press: inChanges({ session: sB }, "src/cli.js", d.l10n("changes.footer.revertSession")),
    },
  );
  const cliAfter = F.text(d, "src/cli.js");
  const keptBetween = cliAfter === cliBefore + KEPT_LINE;
  if (!keptBetween)
    rev.at(-1).failures = [
      `B14: after reverting session #${sB}, src/cli.js is not the file before the session with the person's line kept.`,
    ];
  for (const failure of rev.at(-1).failures ?? []) d.defer(failure);
  // The Run: Revert Run #n… in the Run tab.
  await d.closeTabs("lemon.revert");
  const beforeRun = d.mod("revert.js").activeRevertPanels()?.lastState()?.preview?.id ?? null;
  await runs(d).open(runId);
  await d.press(d.l10n("run.result.revert", { number: created.number }));
  const runPreview = await d.until(
    "the preview of Revert Run",
    () => {
      const s = d.mod("revert.js").activeRevertPanels()?.lastState();
      return s && s.preview.id !== beforeRun && s.preview.target.kind === "run" ? s : undefined;
    },
    30_000,
    200,
  );
  {
    const before = {};
    for (const f of runPreview.preview.files) before[f.path] = hashOf(f.path);
    const startedApply = Date.now();
    const done = await F.revertApply(d, runPreview);
    const after = {};
    for (const f of runPreview.preview.files) after[f.path] = hashOf(f.path);
    rev.push({
      label: `the Run (#${created.number}, from the Run tab)`,
      from: "Revert Run in the Run tab",
      command: "lemon.revertRun",
      arg: { run: runId },
      state: runPreview,
      done,
      before,
      after,
      took: Date.now() - startedApply,
    });
    if (done.stage !== "applied")
      throw new Missing(`B14: the revert of Run #${created.number} was ${done.stage}.`);
  }

  // Refused: the person changes the lines of save() that the session changed, then reverts the file.
  await personSaves(d, "src/storage.js", (doc) => {
    const line = doc
      .getText()
      .split("\n")
      .findIndex((l) => l.includes("const text = JSON.stringify"));
    if (line < 0) throw new Missing("B14: save() of src/storage.js is not the session's version.");
    return {
      at: new vscode.Range(line, 0, line, doc.lineAt(line).text.length),
      text: '  const text = JSON.stringify(entries, null, 2).trimEnd() + "\\n";',
    };
  });
  const savedHash = hashOf("src/storage.js");
  await d.closeTabs("lemon.revert");
  const refused = await revertOne(
    "one file refused (src/storage.js of episode " + ep1 + ", after the person's save)",
    "lemon.revertFile",
    { workspace: wsId, episode: ep1, path: "src/storage.js" },
    {
      shot: "B14/revert-refused.png",
      from: "Revert file… in the Changes tab on the episode",
      press: inChanges({ episode: ep1 }, "src/storage.js", d.l10n("changes.diff.revertFile")),
    },
  );
  const unchanged = hashOf("src/storage.js") === savedHash;

  const say = (c) => (c && typeof c === "object" ? (c.text ?? c.code) : String(c ?? ""));
  d.writeText(
    "B14/revert.md",
    [
      F.head(
        d,
        "Reverting an edit, a file, an episode, a session and a Run, and a refused revert",
        "B14 (section 13.5)",
      ),
      F.section("Where the changes came from", [
        `- Session #${sA} (a person's claude in the VS Code terminal after Connect Claude Code, recorded through its hooks): episode #${ep1} edited src/storage.js twice (event IDs ${storageEdits[0].id} and ${storageEdits[1].id}) and src/categories.js; episode #${ep2} edited ${[...new Set(editsA.filter((e) => e.episode === ep2).map((e) => e.detail.path))].join(" and ")}.`,
        `- Session #${sB} (Codex, direct) created ${createdB.join(" and ")} and wrote one line in src/cli.js in each of its two turns. Between the turns a person added this line of their own at the end of src/cli.js: \`${KEPT_LINE.trim()}\``,
        `- Run #${created.number} applied ${applied.applied.files.join(", ")} (B05/run.md).`,
      ]),
      ...rev.map((r, i) =>
        F.section(`${i + 1}. ${r.label}`, [
          `- Started from ${r.from ?? "the command"} (\`${r.command}\` ${JSON.stringify(r.arg)}); the Revert tab showed "${say(r.state.preview.title)}". The preview changed no tracked file.`,
          ...r.state.preview.files.map(
            (f) =>
              `- ${f.action} ${f.path}: ${say(f.why)}${f.conflict ? ` (conflict: ${say(f.conflict.reason)})` : ""}`,
          ),
          r.refused
            ? `- Refused: "${say(r.state.preview.refusal)}" Ways forward: ${r.state.preview.ways.map((w) => `"${say(w.label)}" (${say(w.effect)})`).join("; ")}. Nothing was written: src/storage.js has the same sha256 as after the person's save: ${unchanged}.`
            : `- Applied once in ${ms(r.took)}: ${(r.done.result?.files ?? []).join(", ")} (episode #${r.done.result?.episode}).`,
          ...(r.failures?.length
            ? [
                `- FAILED (section 13.5): ${r.failures.join(" ")} The runner keeps this run's logs in ${d.plan.keptLogs}/ under the out folder (driver.log, vscode.log, standin.log, and journal.sqlite with its -wal and -shm files).`,
              ]
            : []),
          "",
          F.table(
            Object.keys(r.before).map((f) => [f, short(r.before[f]), short(r.after[f])]),
            ["File", "sha256 before", "sha256 after"],
          ),
        ]),
      ),
      F.section("A line somebody else wrote between two edits of the session", [
        `After the revert of session #${sB}, src/cli.js is the file before the session with the person's line kept: ${keptBetween}. Its last lines:`,
        "",
        F.fence("js", cliAfter.split("\n").slice(-4).join("\n")),
      ]),
      F.section("Screenshots", [
        "![Where the revert of one edit starts: the CodeLens over its line](revert-codelens.png)",
        "",
        "![Where the revert of one file starts: the Changes tab](revert-changes.png)",
        "",
        "![Where the revert of one edit starts in the session window: its row in the timeline](revert-window.png)",
        "",
        "![The preview of the episode revert](revert-preview.png)",
        "",
        `![The preview of the revert of session #${sB}, before it was applied](revert-between.png)`,
        "",
        "![The refused revert with its ways forward](revert-refused.png)",
      ]),
    ].join("\n"),
  );
  if (refused.preview.ok)
    throw new Missing("B14: the revert of src/storage.js after the person's save was not refused.");
  if (!unchanged) throw new Missing("B14: the refused revert changed src/storage.js.");
  if (!refused.preview.ways.length)
    throw new Missing("B14: the refused revert offered no way forward.");
  await failures(d, T);
};
