// Items 6 to 9: handoff, two workers at once, the moment of approval, recovery.
// Every app here runs with LEMON_EXTERNAL_PROVIDERS=off and the stand-in held a few seconds
// (LEMON_STAND_IN_HOLD_MS, the host's documented test setting) so that a run can be watched.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  Item,
  boxProcesses,
  call,
  delay,
  filesUnder,
  hostServes,
  killOne,
  launch,
  processTable,
  quit,
  result,
  standIns,
  waitConnected,
  waitFor,
} from "./lib.mjs";
import { changeId, edit, profileOf } from "./item4.mjs";
import { bottomTab, card, menu, newProject, rightTab, selectCard, whyOff } from "./ui.mjs";

const HOLD = "6000";

async function start(box, name, hold = HOLD) {
  const profile = profileOf(box, name);
  const run = await launch(profile, { env: { LEMON_STAND_IN_HOLD_MS: hold } });
  return { profile, run, page: run.page };
}

/** A Frame lab project with its suggested correction previewed, as Dispatch Run needs. */
async function previewed(page, name) {
  await newProject(page, { template: "Frame lab sample", name });
  const project = (await result(page, "project.list")).projects.find((p) => p.name === name).id;
  const impact = await bottomTab(page, "Impact");
  await impact.getByRole("button", { name: "Suggest a correction" }).click();
  await impact.getByRole("button", { name: "Preview", exact: true }).click();
  await impact.getByText("Preview. Nothing has changed.").waitFor({ timeout: 10000 });
  return project;
}

/**
 * Press the dialog's main button. The first dispatch of a project to a destination asks to
 * confirm the destination (host and assignees) before anything is sent: confirm it.
 */
export const destinations = [];
async function send(dialog, go) {
  const button = dialog.getByRole("button", { name: go, exact: true });
  await waitFor(go + " to be on", async () => !(await whyOff(button)).disabled, 20000);
  await button.click();
  const confirm = dialog.getByRole("group", { name: "Confirm destination" });
  const outcome = await Promise.race([
    dialog.waitFor({ state: "detached", timeout: 20000 }).then(() => "closed"),
    confirm.waitFor({ timeout: 20000 }).then(() => "confirm"),
  ]);
  if (outcome === "confirm") {
    destinations.push((await confirm.innerText()).replace(/\s+/g, " ").slice(0, 200));
    await confirm.getByRole("button", { name: "Confirm", exact: true }).click();
    await dialog.waitFor({ state: "detached", timeout: 20000 });
  }
}

/** Run, Dispatch Run; choose assignees; read the packets the dialog shows; Start. */
async function dispatch(
  page,
  { implementation = "Local stand-in", regression = "Local stand-in" } = {},
) {
  await menu(page, "Run", "Dispatch Run");
  const dialog = page.getByRole("dialog", { name: "Dispatch Run" });
  await dialog.waitFor({ timeout: 10000 });
  await dialog
    .getByRole("group", { name: "Implementation" })
    .getByLabel("Assignee")
    .selectOption({ label: implementation });
  await dialog
    .getByRole("group", { name: "Regression" })
    .getByLabel("Assignee")
    .selectOption({ label: regression });
  const body = (role) => dialog.getByRole("region", { name: role + " packet" }).locator("pre");
  await body("Implementation").waitFor({ timeout: 15000 });
  await body("Regression").waitFor({ timeout: 15000 });
  await delay(500);
  const shown = {
    implementation: await body("Implementation").evaluate((el) => el.textContent),
    regression: await body("Regression").evaluate((el) => el.textContent),
    implementationSha: await dialog
      .getByRole("region", { name: "Implementation packet" })
      .locator("output[aria-label='Packet SHA-256']")
      .innerText(),
  };
  await send(dialog, "Start");
  return shown;
}

const runsOf = async (page, project) => (await result(page, "run.list", { project })).runs;
const view = (page, project, run) => result(page, "run.show", { project, run });
async function events(page, project, run) {
  const all = [];
  let after = 0;
  for (;;) {
    const r = await result(page, "run.events", { project, run, after, limit: 1000 });
    all.push(...r.events);
    if (!r.more) return all;
    after = r.events.at(-1).seq;
  }
}
const waitState = (page, project, run, states, ms = 60000) =>
  waitFor(
    "run state " + states.join("/"),
    async () => {
      const v = await view(page, project, run);
      return states.includes(v.run.state) ? v : null;
    },
    ms,
    250,
  );

/** Select a run in Sessions (the newest when no ID is given) and return the detail article. */
async function selectRun(page, index = 0) {
  const sessions = await rightTab(page, "Sessions");
  const rows = sessions.getByRole("list", { name: "Runs" }).getByRole("button");
  await rows.first().waitFor({ timeout: 15000 });
  await rows.nth(index).click();
  const detail = sessions.getByRole("article", { name: "Selected run" });
  await detail.waitFor({ timeout: 15000 });
  return detail;
}
const runAction = (detail, name) =>
  detail.getByRole("group", { name: "Run actions" }).getByRole("button", { name, exact: true });

function overlap(evts) {
  const started = evts.filter((e) => e.event.kind === "attempt.started");
  const ended = evts.filter((e) => e.event.kind === "attempt.ended");
  const workers = started.filter((e) => e.event.task !== "verification");
  const pairs = workers.map((s) => ({
    task: s.event.task,
    pid: s.event.pid,
    start: s.event.startedAt,
    end: ended.find((e) => e.event.attempt === s.event.attempt)?.event.endedAt ?? null,
  }));
  return pairs;
}

// ---------------------------------------------------------------------------------------------
export async function item6(ctx) {
  const it = new Item(6, "Handoff");
  const { profile, run, page } = await start(ctx.box, "6");
  try {
    const project = await previewed(page, "Handoff lab");
    const before = await result(page, "project.open", { project });
    const shown = await dispatch(page);
    const [r1] = await runsOf(page, project);
    const done = await waitState(page, project, r1.id, ["verified", "blocked"], 90000);
    const impl = done.attempts.find((a) => a.role === "implementation");
    const frozen = await result(page, "run.packet", {
      project,
      run: r1.id,
      task: "implementation",
      attempt: impl.id,
    });
    // The packet the attempt received, as Memory shows it.
    const detail = await selectRun(page);
    await detail
      .getByRole("listitem", { name: /^Implementation attempt 1,/ })
      .getByRole("button", { name: "Show packet" })
      .click();
    const memory = await bottomTab(page, "Memory");
    await memory.getByText("Frozen: this is the exact packet").waitFor({ timeout: 10000 });
    const memoryBody = await memory
      .locator("pre[aria-label='Packet body']")
      .evaluate((el) => el.textContent);
    it.check(
      "the packet the dialog showed before the dispatch, the frozen packet and Memory are the same bytes",
      shown.implementation === frozen.packet.body &&
        memoryBody === frozen.packet.body &&
        frozen.frozen === true,
      "three identical bodies",
      {
        dialogVsFrozen: shown.implementation === frozen.packet.body,
        memoryVsFrozen: memoryBody === frozen.packet.body,
        sha: frozen.packet.sha256,
        dialogSha: shown.implementationSha,
        bytes: frozen.packet.bytes,
      },
    );
    // What the packet carries.
    const body = JSON.parse(frozen.packet.body);
    const text = frozen.packet.body;
    const keys = Object.keys(body);
    const goal = text.includes(before.blueprint.goal);
    const records = before.blueprint.records;
    const guard = records.find((r) => r.kind === "guard");
    const decision = records.find((r) => r.kind === "decision");
    const assumption = records.find((r) => r.kind === "assumption");
    const has = (id) => text.includes('"' + id + '"');
    const kindsVisible =
      /"kind":"assumption"/.test(text) && /"kind":"decision"|decisions/.test(text);
    it.check(
      "the packet carries the goal, the guards, the current values and the cases",
      goal &&
        has(guard.id) &&
        has(decision.id) &&
        has(assumption.id) &&
        before.blueprint.cases.every((c) => has(c.id)),
      "goal, guard, decision, assumption and every case ID",
      {
        keys,
        goal,
        guard: has(guard.id),
        decision: has(decision.id),
        assumption: has(assumption.id),
      },
    );
    it.check(
      "the packet carries no conversation and tells an assumption from a decision",
      !/conversation|transcript|chat/i.test(keys.join(" ")) && kindsVisible,
      "no conversation key; kinds named",
      { keys, kindsVisible, current: Object.keys(body.current ?? {}) },
    );
    it.note(
      "Packet top-level keys: " +
        keys.join(", ") +
        ". current: " +
        Object.keys(body.current ?? {}).join(", ") +
        ". observations: " +
        Object.keys(body.observations ?? {}).join(", "),
    );

    // Claude Code for one task, with providers off: fails at once, nothing is called.
    const t0 = Date.now();
    const seenNames = new Set();
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        // Every process the app's processes start, other than the host's own stand-in.
        const table = processTable();
        const mine = new Set(boxProcesses(ctx.box, table).map((p) => p.pid));
        for (const p of table) {
          if (!mine.has(p.ppid) || p.created < t0 - 1000) continue;
          if (/lemon-host\.exe"?\s+stand-in/i.test(p.line)) continue;
          if (/lemon-host\.exe/i.test(p.exe) && /\bserve\b/.test(p.line)) continue;
          seenNames.add(p.pid + " " + (p.exe || p.line).split("\\").pop());
        }
        await delay(300);
      }
    })();
    // A fresh preview: the first run's proposal is still the suggestion.
    const impact = await bottomTab(page, "Impact");
    await impact
      .getByRole("button", { name: "Preview", exact: true })
      .click()
      .catch(() => {});
    await delay(500);
    await dispatch(page, { implementation: "Claude Code", regression: "Local stand-in" });
    const r2 = (await runsOf(page, project))[0];
    const blocked = await waitState(page, project, r2.id, ["blocked", "verified"], 60000);
    watching = false;
    await watcher;
    const claudeAttempt = blocked.attempts.find((a) => a.role === "implementation");
    const failedIn =
      claudeAttempt.endedAt !== null && claudeAttempt.queuedAt !== null
        ? claudeAttempt.endedAt - claudeAttempt.queuedAt
        : null;
    it.check(
      "a task for Claude Code with providers off fails at once and starts nothing",
      claudeAttempt.state === "failed" &&
        /External providers are turned off on this host/.test(
          claudeAttempt.failure?.message ?? "",
        ) &&
        claudeAttempt.pid === null &&
        ![...seenNames].some((n) =>
          /claude|codex|node|npx|cmd.exe|powershell|pwsh|bash|sh.exe/i.test(n),
        ),
      'failed, "External providers are turned off on this host.", no pid, no claude process',
      {
        state: claudeAttempt.state,
        failure: claudeAttempt.failure,
        pid: claudeAttempt.pid,
        msFromQueueToEnd: failedIn,
        processes: [...seenNames],
        run: blocked.run.state + " " + (blocked.run.block ?? ""),
      },
    );
    // Assign the stand-in again: the packet names that failure and the same decisions.
    const first = await result(page, "run.packet", {
      project,
      run: r2.id,
      task: "implementation",
      attempt: claudeAttempt.id,
    });
    const detail2 = await selectRun(page);
    await detail2
      .getByRole("group", { name: "Implementation actions" })
      .getByRole("button", { name: "Assign…" })
      .click();
    const assign = page.getByRole("dialog", { name: "Assign Task" });
    await assign.waitFor({ timeout: 10000 });
    await assign.getByLabel("Assignee").selectOption({ label: "Local stand-in" });
    const packetBody = assign.getByRole("region", { name: "Implementation packet" }).locator("pre");
    await packetBody.waitFor({ timeout: 15000 });
    await delay(600);
    const assignShown = await packetBody.evaluate((el) => el.textContent);
    await send(assign, "Assign");
    const again = await waitState(page, project, r2.id, ["verified", "blocked"], 90000);
    const second = again.attempts.filter((a) => a.role === "implementation").at(-1);
    const secondPacket = await result(page, "run.packet", {
      project,
      run: r2.id,
      task: "implementation",
      attempt: second.id,
    });
    const p1 = JSON.parse(first.packet.body);
    const p2 = JSON.parse(secondPacket.packet.body);
    const ids = (p, k) => JSON.stringify((p.current?.[k] ?? []).map((r) => r.id));
    const namesFailure =
      /claude/i.test(secondPacket.packet.body) &&
      /spawnFailed|failed/i.test(JSON.stringify(p2.observations ?? {}));
    it.check(
      "assigning the stand-in again: its packet names the Claude failure and the same decisions, assumptions and guards",
      namesFailure &&
        ids(p1, "decisions") === ids(p2, "decisions") &&
        ids(p1, "assumptions") === ids(p2, "assumptions") &&
        ids(p1, "guards") === ids(p2, "guards") &&
        assignShown === secondPacket.packet.body &&
        second.provider === "local",
      "failure observation present, same record IDs, dialog body = frozen body",
      {
        namesFailure,
        observations: JSON.stringify(p2.observations ?? {}).slice(0, 300),
        sameDecisions: ids(p1, "decisions") === ids(p2, "decisions"),
        dialogEqualsFrozen: assignShown === secondPacket.packet.body,
        state: again.run.state,
      },
    );
    for (const d of destinations.splice(0))
      it.note("Destination confirmation asked before sending: " + d);
    void profile;
  } finally {
    await quit(run);
  }
  return it.settle();
}

// ---------------------------------------------------------------------------------------------
export async function item7(ctx) {
  const it = new Item(7, "Two workers at once");
  const { profile, run, page } = await start(ctx.box, "7");
  try {
    const project = await previewed(page, "Parallel lab");
    const rev0 = (await result(page, "project.open", { project })).blueprint.revision;
    await dispatch(page);
    const [r1] = await runsOf(page, project);
    // Watch the process list and the work folders while the run runs.
    const together = [];
    const folders = new Set();
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const workers = standIns(ctx.box);
      if (workers.length >= 2)
        together.push(workers.map((w) => ({ pid: w.pid, created: w.created })));
      const runDir = join(profile.host, "runs", r1.id);
      if (existsSync(runDir)) for (const d of readdirSync(runDir)) folders.add(d);
      const v = await view(page, project, r1.id);
      if (
        !["running"].includes(v.run.state) ||
        (together.length &&
          folders.size >= 2 &&
          v.attempts.every((a) => a.role === "verification" || a.state !== "running"))
      )
        break;
      await delay(250);
    }
    const done = await waitState(page, project, r1.id, ["verified", "blocked"], 60000);
    const evts = await events(page, project, r1.id);
    const pairs = overlap(evts);
    const hostPid = hostServes(ctx.box)[0]?.pid;
    const overlapOk =
      pairs.length === 2 &&
      pairs[0].pid !== pairs[1].pid &&
      !pairs.some((p) => p.pid === hostPid) &&
      Math.max(pairs[0].start, pairs[1].start) < Math.min(pairs[0].end, pairs[1].end);
    it.check(
      "both worker processes exist at the same time, each in its own work folder",
      together.length > 0 && overlapOk && folders.size >= 2,
      "two stand-in processes in one sample, overlapping event times, two attempt folders",
      {
        samplesWithBoth: together.length,
        pids: together[0],
        events: pairs,
        folders: [...folders].length,
      },
    );
    const seqOf = (kind, pred = () => true) =>
      evts.filter((e) => e.event.kind === kind && pred(e)).map((e) => e.seq);
    const stored = seqOf("result.stored");
    const verifyStart = seqOf("attempt.started", (e) => e.event.task === "verification")[0];
    const join_ = seqOf("join.recorded")[0];
    it.check(
      "verification starts only after both results and the join",
      stored.length === 2 &&
        verifyStart > Math.max(...stored) &&
        verifyStart > join_ &&
        done.run.state === "verified",
      "verification attempt.started after both result.stored and join.recorded",
      {
        resultStored: stored,
        join: join_,
        verificationStarted: verifyStart,
        state: done.run.state,
      },
    );
    // Reject in the window.
    const detail = await selectRun(page);
    await runAction(detail, "Reject…").click();
    await detail
      .getByRole("textbox", { name: "Reason for rejecting" })
      .fill("Audit: not this time.");
    await detail.getByRole("button", { name: "Reject", exact: true }).click();
    const rejected = await waitState(page, project, r1.id, ["rejected"], 15000).catch(() => null);
    const rev1 = (await result(page, "project.open", { project })).blueprint.revision;
    const approveAfter = await call(page, "run.approve", {
      project,
      run: r1.id,
      command: changeId("approve"),
    });
    it.check(
      "Reject ends the run and applies nothing; a later approve is refused",
      !!rejected && rev1 === rev0 && !approveAfter.ok,
      { state: "rejected", revision: rev0, approve: "refused" },
      {
        state: rejected?.run.state,
        revision: rev1,
        approve: approveAfter.ok ? "applied" : approveAfter.error.kind,
      },
    );
    // Cancel while both run.
    await dispatch(page);
    const r2 = (await runsOf(page, project))[0];
    await waitFor("both workers to run", async () => standIns(ctx.box).length >= 2, 15000);
    const pids = standIns(ctx.box).map((p) => p.pid);
    const detail2 = await selectRun(page);
    await runAction(detail2, "Cancel").click();
    const cancelled = await waitState(page, project, r2.id, ["cancelled"], 30000).catch(() => null);
    await delay(500);
    const alive = processTable().filter((p) => pids.includes(p.pid));
    const rev2 = (await result(page, "project.open", { project })).blueprint.revision;
    it.check(
      "Cancel while both run: the processes end, the cancel is confirmed and nothing is applied",
      !!cancelled && alive.length === 0 && cancelled.cancel?.confirmedAt !== null && rev2 === rev0,
      { state: "cancelled", processes: 0, confirmed: true, revision: rev0 },
      {
        state: cancelled?.run.state,
        processes: alive.length,
        confirmedAt: cancelled?.cancel?.confirmedAt ?? null,
        revision: rev2,
      },
    );
  } finally {
    await quit(run);
  }
  return it.settle();
}

// ---------------------------------------------------------------------------------------------
export async function item8(ctx) {
  const it = new Item(8, "The moment of approval");
  const { run, page } = await start(ctx.box, "8");
  try {
    // A change of meaning while the run runs.
    const project = await previewed(page, "Approval lab");
    await dispatch(page);
    const [r1] = await runsOf(page, project);
    const state = await result(page, "project.open", { project });
    const resolver = state.blueprint.nodes.find((n) => n.kind === "resolver");
    // The preview preference, through the Inspector as a person sets it.
    await selectCard(page, resolver.title, "resolver");
    const inspector = await rightTab(page, "Inspector");
    const row = inspector.getByRole("listitem", { name: "Field preview" });
    await row.getByRole("button", { name: "Set value" }).click();
    const form = inspector.getByRole("form", { name: "Set value of preview" });
    await form.getByLabel("Value").fill("RAW");
    await form.getByLabel("Reason").fill("Audit: prefer RAW while the run runs.");
    await form.getByRole("button", { name: "Save" }).click();
    const verified = await waitState(page, project, r1.id, ["verified", "blocked"], 60000);
    const detail = await selectRun(page);
    const approve = runAction(detail, "Approve");
    await delay(800);
    const off = await whyOff(approve);
    const direct = await call(page, "run.approve", {
      project,
      run: r1.id,
      command: changeId("approve-stale"),
    });
    it.check(
      "a value changed during the run: Verified and Stale, Approve off with a reason, approve refused",
      verified.run.state === "verified" &&
        verified.run.stale === true &&
        off.disabled &&
        !!off.description &&
        !direct.ok &&
        direct.error.kind === "stale",
      { state: "verified", stale: true, approve: "off with a reason", direct: "stale" },
      {
        state: verified.run.state,
        stale: verified.run.stale,
        approve: off,
        direct: direct.ok ? "applied" : direct.error.kind,
      },
    );
    // Recheck builds a successor that can be approved.
    await runAction(detail, "Recheck").click();
    const dialog = page.getByRole("dialog", { name: "Recheck Run" });
    await dialog.waitFor({ timeout: 10000 });
    await send(dialog, "Recheck");
    const old = await waitState(page, project, r1.id, ["superseded"], 15000).catch(() => null);
    const successor = old?.run.supersededBy;
    const next = successor
      ? await waitState(page, project, successor, ["verified", "blocked"], 90000)
      : null;
    let approved = null;
    if (next?.run.state === "verified" && next.verification?.passed) {
      const d2 = await selectRun(page);
      await runAction(d2, "Approve").click();
      approved = await waitState(page, project, successor, ["approved"], 20000).catch(() => null);
    }
    it.check(
      "Recheck supersedes the stale run with a successor that verifies and can be approved",
      !!old && !!next && next.run.stale === false && approved?.run.state === "approved",
      { old: "superseded", successor: "verified, not stale, approved" },
      {
        old: old?.run.state,
        successor: next
          ? `${next.run.state} stale=${next.run.stale} passed=${next.verification?.passed}`
          : null,
        approved: approved?.run.state ?? null,
      },
    );

    // Moving or folding a card alone keeps the run approvable.
    const project2 = await previewed(page, "Move lab");
    await dispatch(page);
    const [m1] = await runsOf(page, project2);
    const st2 = await result(page, "project.open", { project: project2 });
    const someCard = st2.blueprint.nodes.find((n) => n.kind === "source");
    const handle = card(page, someCard.title, someCard.kind).locator(".bc-heading strong");
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + 10, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + 45, { steps: 8 });
    await page.mouse.up();
    const other =
      st2.blueprint.nodes.find((n) => n.kind === "gallery") ?? st2.blueprint.nodes.at(-1);
    await card(page, other.title, other.kind)
      .getByRole("button", { name: "Fold " + other.title })
      .click();
    const moved = await waitState(page, project2, m1.id, ["verified", "blocked"], 60000);
    const after = await result(page, "project.open", { project: project2 });
    const movedNode = after.blueprint.nodes.find((n) => n.id === someCard.id);
    const d3 = await selectRun(page);
    const offMove = await whyOff(runAction(d3, "Approve"));
    await runAction(d3, "Approve").click();
    const ok = await waitState(page, project2, m1.id, ["approved"], 20000).catch(() => null);
    it.check(
      "a move and a fold during the run keep it approvable",
      after.blueprint.revision > st2.blueprint.revision &&
        (movedNode.x !== someCard.x || movedNode.y !== someCard.y) &&
        after.blueprint.nodes.find((n) => n.id === other.id).folded === true &&
        moved.run.stale === false &&
        !offMove.disabled &&
        ok?.run.state === "approved",
      { stale: false, approve: "on", state: "approved" },
      {
        revisions: after.blueprint.revision - st2.blueprint.revision,
        stale: moved.run.stale,
        approve: offMove,
        state: ok?.run.state ?? moved.run.state,
      },
    );

    // Approve twice: a double click and the same command again.
    const project3 = await previewed(page, "Twice lab");
    await dispatch(page);
    const [a1] = await runsOf(page, project3);
    await waitState(page, project3, a1.id, ["verified"], 60000);
    const rev0 = (await result(page, "project.open", { project: project3 })).blueprint.revision;
    const d4 = await selectRun(page);
    await runAction(d4, "Approve").dblclick();
    await waitState(page, project3, a1.id, ["approved"], 20000).catch(() => null);
    const cmd = changeId("approve-again");
    const x1 = await call(page, "run.approve", { project: project3, run: a1.id, command: cmd });
    const x2 = await call(page, "run.approve", { project: project3, run: a1.id, command: cmd });
    const x3 = await call(page, "run.approve", {
      project: project3,
      run: a1.id,
      command: changeId("approve-other"),
    });
    const final = await result(page, "project.open", { project: project3 });
    const history = (await result(page, "project.history", { project: project3, limit: 50 }))
      .changes;
    const shownRun = await view(page, project3, a1.id);
    const approvals = history.filter(
      (c) => c.id === shownRun.approval?.change || c.revision > rev0,
    );
    it.check(
      "approving twice (double click, the same command again, another command) applies once",
      final.blueprint.revision === rev0 + 1 &&
        approvals.length === 1 &&
        [x1, x2, x3].every((x) => x.ok && x.result.change.id === approvals[0]?.id),
      { revision: rev0 + 1, approvals: 1, replies: "same change" },
      {
        revision: final.blueprint.revision - rev0,
        approvals: approvals.length,
        replies: [x1, x2, x3].map((x) => (x.ok ? x.result.change.id : x.error.kind)),
      },
    );
  } finally {
    await quit(run);
  }
  return it.settle();
}

// ---------------------------------------------------------------------------------------------
export async function item9(ctx) {
  const it = new Item(9, "Recovery");
  let { profile, run, page } = await start(ctx.box, "9");
  try {
    // Pause, Resume and Cancel in the window.
    const project = await previewed(page, "Recovery lab");
    await dispatch(page);
    const [r1] = await runsOf(page, project);
    const detail = await selectRun(page);
    await runAction(detail, "Pause").click();
    const pausing = await waitState(page, project, r1.id, ["pausing", "paused"], 10000).catch(
      () => null,
    );
    const runningWhilePausing = standIns(ctx.box).length;
    const paused = await waitState(page, project, r1.id, ["paused"], 30000).catch(() => null);
    const verifyStarted = paused?.attempts.some(
      (a) => a.role === "verification" && a.startedAt !== null,
    );
    await runAction(detail, "Resume").click();
    const resumed = await waitState(page, project, r1.id, ["verified"], 30000).catch(() => null);
    it.check(
      "Pause holds the next task while workers finish; Resume lets verification run",
      pausing?.run.state === "pausing" &&
        runningWhilePausing >= 1 &&
        !!paused &&
        verifyStarted === false &&
        resumed?.run.state === "verified",
      {
        first: "pausing (workers still running)",
        then: "paused, verification not started",
        resume: "verified",
      },
      {
        first: pausing?.run.state,
        workersWhilePausing: runningWhilePausing,
        paused: paused?.run.state,
        verificationStarted: verifyStarted,
        resumed: resumed?.run.state,
      },
    );
    const impact = await bottomTab(page, "Impact");
    await impact
      .getByRole("button", { name: "Preview", exact: true })
      .click()
      .catch(() => {});
    await dispatch(page);
    const r2 = (await runsOf(page, project))[0];
    const d2 = await selectRun(page);
    await runAction(d2, "Pause").click();
    await waitState(page, project, r2.id, ["paused"], 30000).catch(() => null);
    await runAction(d2, "Cancel").click();
    const cancelled = await waitState(page, project, r2.id, ["cancelled"], 15000).catch(() => null);
    it.check(
      "Cancel on a paused run ends it cancelled",
      !!cancelled,
      "cancelled",
      cancelled?.run.state ?? "not cancelled",
    );

    // Kill the host while both workers run.
    await impact
      .getByRole("button", { name: "Preview", exact: true })
      .click()
      .catch(() => {});
    await dispatch(page);
    const r3 = (await runsOf(page, project))[0];
    await waitFor("both workers to run", async () => standIns(ctx.box).length >= 2, 15000);
    const host = hostServes(ctx.box)[0];
    killOne(host.pid);
    await delay(1500);
    await waitConnected(page, 30000).catch(() => {});
    const interrupted = await waitFor(
      "the run after the host came back",
      async () => {
        const r = await call(page, "run.show", { project, run: r3.id });
        return r.ok ? r.result : null;
      },
      40000,
    ).catch(() => null);
    const newHost = hostServes(ctx.box)[0];
    // Known and not counted here: a stand-in can outlive a killed host. Wait for those to end.
    await waitFor("old stand-ins to end", async () => standIns(ctx.box).length === 0, 20000).catch(
      () => {},
    );
    await delay(4000);
    const later = await view(page, project, r3.id);
    const restarted = standIns(ctx.box).length;
    const workersLost = later.attempts
      .filter((a) => a.role !== "verification")
      .every((a) => a.state === "lost");
    it.check(
      "after the host is killed and back, the run is Interrupted with both attempts lost, and nothing starts by itself",
      !!newHost &&
        newHost.pid !== host.pid &&
        later.run.state === "interrupted" &&
        workersLost &&
        restarted === 0 &&
        later.attempts.filter((a) => a.role !== "verification").length === 2,
      { state: "interrupted", attempts: "both lost", started: 0 },
      {
        state: later.run.state,
        attempts: later.attempts.map((a) => `${a.role}#${a.number} ${a.state}`),
        standIns: restarted,
        hostRestarted: !!newHost && newHost.pid !== host?.pid,
        firstSeen: interrupted?.run.state,
      },
    );
    // Retry both tasks in the window.
    const d3 = await selectRun(page);
    for (const role of ["Implementation", "Regression"]) {
      await d3
        .getByRole("group", { name: role + " actions" })
        .getByRole("button", { name: "Retry", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Retry Task" });
      await dialog.waitFor({ timeout: 10000 });
      await send(dialog, "Retry");
    }
    const retried = await waitState(page, project, r3.id, ["verified", "blocked"], 90000).catch(
      () => null,
    );
    it.check(
      "Retry of both tasks runs them again to Verified",
      retried?.run.state === "verified",
      "verified",
      retried
        ? `${retried.run.state} ${retried.attempts.map((a) => `${a.role}#${a.number} ${a.state}`).join(", ")}`
        : "no state",
    );

    // Close the app during a run and start it again.
    await impact
      .getByRole("button", { name: "Preview", exact: true })
      .click()
      .catch(() => {});
    await dispatch(page);
    const r4 = (await runsOf(page, project))[0];
    await selectRun(page);
    const activity = await bottomTab(page, "Activity");
    await activity.getByRole("list", { name: "Run events" }).waitFor({ timeout: 15000 });
    await delay(1500);
    const seenBefore = (await activity.getByRole("listitem").allInnerTexts()).length;
    const left = await quit(run, { waitHostGone: false });
    const hostStays = hostServes(ctx.box).length === 1;
    await delay(9000);
    run = await launch(profile, { env: { LEMON_STAND_IN_HOLD_MS: HOLD } });
    page = run.page;
    await page
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: "Recovery lab", exact: true })
      .click();
    await selectRun(page);
    const activity2 = await bottomTab(page, "Activity");
    await activity2.getByRole("list", { name: "Run events" }).waitFor({ timeout: 15000 });
    await delay(1500);
    const labels = await activity2
      .getByRole("listitem")
      .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
    const seqs = labels.map((l) => Number(/^Event (\d+),/.exec(l)?.[1] ?? NaN));
    const gapless = seqs.length > 0 && seqs.every((s, i) => s === i + 1);
    const away = labels.filter((l) => l.endsWith("while you were away")).length;
    const all = await events(page, project, r4.id);
    it.check(
      "closing the app during a run: the host keeps it, and after a new start the events are in order without a gap and the unseen ones are marked",
      hostStays &&
        gapless &&
        seqs.length === all.length &&
        away > 0 &&
        away <= seqs.length - Math.max(1, seenBefore - 1),
      { hostKeepsRunning: true, gapless: true, markedAway: "the events after the close" },
      {
        hostKeepsRunning: hostStays,
        leftProcesses: left.length,
        shown: seqs.length,
        host: all.length,
        gapless,
        seenBeforeClose: seenBefore,
        markedAway: away,
        last: labels.at(-1),
      },
    );

    // A stored run that cannot be read (docs/runtime.md, run.list: "A run whose stored rows
    // cannot be read is not in runs: problems names it as { run, message }, the others are
    // listed, and nothing of it runs"). With the app and its host closed, the cancelled run's
    // proposal in the ledger becomes text that is not JSON; then start, open Sessions, and use
    // another run in the window.
    await waitFor(
      "the last run to end",
      async () => {
        const v = await view(page, project, r4.id);
        return !["running", "pausing"].includes(v.run.state);
      },
      60000,
    ).catch(() => {});
    const lastLeft = await quit(run);
    const ledger = filesUnder(profile.host).find((f) => /[\\/]ledger\.sqlite3$/i.test(f));
    let damagedRows = 0;
    if (ledger && !lastLeft.length && !hostServes(ctx.box).length) {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(ledger);
      try {
        damagedRows = Number(
          db.prepare("UPDATE runs SET proposal = ? WHERE id = ?").run("{not json", r2.id).changes,
        );
      } finally {
        db.close();
      }
    }
    run = await launch(profile, { env: { LEMON_STAND_IN_HOLD_MS: HOLD } });
    page = run.page;
    await page
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: "Recovery lab", exact: true })
      .click();
    const sessions = await rightTab(page, "Sessions");
    const unreadable = sessions.getByRole("list", { name: "Runs that cannot be read" });
    const named = await unreadable
      .waitFor({ timeout: 15000 })
      .then(() => unreadable.innerText())
      .then((t) => t.replace(/\s+/g, " ").trim())
      .catch(() => "");
    const listed = await result(page, "run.list", { project });
    const shownRows = await sessions
      .getByRole("list", { name: "Runs" })
      .getByRole("button")
      .count()
      .catch(() => 0);
    const showDamaged = await call(page, "run.show", { project, run: r2.id });
    // The others stay usable: approve a verified one in the window.
    const usable = listed.runs.findIndex((r) => r.state === "verified" && !r.stale);
    let approvedOther = null;
    const revBefore = (await result(page, "project.open", { project })).blueprint.revision;
    if (usable >= 0) {
      const d5 = await selectRun(page, usable);
      await runAction(d5, "Approve").click();
      approvedOther = await waitState(page, project, listed.runs[usable].id, ["approved"], 20000)
        .then((v) => v.run.state)
        .catch(() => null);
    }
    const revAfter = (await result(page, "project.open", { project })).blueprint.revision;
    const problem = listed.problems?.find((p) => p.run === r2.id);
    // The window and the host name the run without a path of this computer (a drive path, a
    // share or the ledger's file).
    const pathLike = /[A-Za-z]:[\\/]|\\\\|ledger\.sqlite3/i;
    const unpathed = (text) => String(text ?? "").replace(/[A-Za-z]:[\\/][^"\s]*/g, "<path>");
    const pathFree = !pathLike.test(named) && !pathLike.test(problem?.message ?? "");
    const namedOk =
      damagedRows === 1 &&
      !!problem &&
      !listed.runs.some((r) => r.id === r2.id) &&
      named.includes(r2.id) &&
      named.includes("cannot be read and nothing of it runs") &&
      pathFree &&
      !showDamaged.ok;
    // The other three runs, by ID: each listed, each a row in Sessions, and one of them approved.
    const others = [r1.id, r3.id, r4.id];
    const othersListed = others.filter((id) => listed.runs.some((r) => r.id === id));
    const othersOk =
      othersListed.length === others.length &&
      shownRows === listed.runs.length &&
      usable >= 0 &&
      listed.runs[usable].id !== r2.id &&
      approvedOther === "approved" &&
      revAfter === revBefore + 1;
    it.check(
      "a stored run that cannot be read is named in Sessions and nothing of it runs, while the other runs stay listed and usable",
      namedOk && othersOk,
      {
        named: "Run <id> cannot be read and nothing of it runs. <the host's sentence>",
        problems: [r2.id],
        pathInMessage: false,
        listed: "the other three runs, by ID, each a row",
        another: "approved in the window, revision +1",
      },
      {
        damagedRows,
        named: unpathed(named).slice(0, 200),
        problems: (listed.problems ?? []).map((p) => p.run + ": " + unpathed(p.message)),
        pathInMessage: !pathFree,
        othersListed: othersListed.length,
        listed: listed.runs.map((r) => r.id.slice(0, 12) + " " + r.state),
        rowsShown: shownRows,
        showDamaged: showDamaged.ok ? "answered" : showDamaged.error.kind,
        another: approvedOther,
        revisions: revAfter - revBefore,
      },
    );
    if (!othersOk)
      it.finding("P1", "One stored run that cannot be read makes the other runs unusable", {
        repro:
          "Dispatch four runs in one project, close LEMON, set one run's proposal column in host\\store\\ledger.sqlite3 to '{not json', start LEMON, open Sessions and approve another verified run.",
        evidence: { listed: listed.runs.length, rowsShown: shownRows, approved: approvedOther },
        effect: "docs/runtime.md: the others are listed. A session that cannot be recovered is P1.",
      });
    else if (damagedRows !== 1)
      it.note(
        "The run row could not be damaged (ledger " +
          (ledger ? "found" : "not found") +
          ", processes left " +
          lastLeft.length +
          "), so the check above could not see the case.",
      );
    else if (!namedOk)
      it.finding("P2", "Sessions does not name a stored run that cannot be read", {
        repro:
          "Close LEMON, set one run's proposal column in host\\store\\ledger.sqlite3 to '{not json', start LEMON, open the project and Sessions.",
        evidence: {
          named: unpathed(named).slice(0, 200),
          problems: (listed.problems ?? []).map((p) => p.run + ": " + unpathed(p.message)),
        },
        effect:
          "docs/runtime.md: run.list names it in problems; the panel should say which run is gone.",
      });
  } finally {
    await quit(run);
  }
  return it.settle();
}
