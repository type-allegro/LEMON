// Runs in the real window with the real host: dispatch, overlap, pause, cancel, stale and recheck,
// a killed host and an assignee swap. A person's keyboard and pointer drive the window, found by
// role and accessible name. The host is read through window.lemon.call only to assert. A few
// tests make a bridge write on purpose, and say so where they do.
//
// Safety: every app start sets LEMON_EXTERNAL_PROVIDERS=off and proves it in the Electron main
// process before anything is dispatched (tests/e2e/runs/ui.mjs). The stand-in workers hold for
// LEMON_STAND_IN_HOLD_MS, so a run stays alive long enough to act on it.
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  activeRecord,
  alive,
  assertNothingLeft,
  attemptRows,
  bothRunning,
  bottomTab,
  budget,
  call,
  createProject,
  dispatchDialog,
  drag,
  exported,
  fold,
  frozenPacket,
  gone,
  hostOfApp,
  hostPreview,
  hostProcesses,
  inspector,
  nodeOfKind,
  openDispatch,
  openProject,
  packetNow,
  panelState,
  panelStateIs,
  previewCorrection,
  reasonOf,
  result,
  rightTab,
  runButton,
  runEvents,
  runList,
  select,
  selectedRun,
  setField,
  settledView,
  sha256,
  shown,
  showRun,
  showSessions,
  standInsOf,
  state,
  until,
  waitFor,
  withRuns,
  workers,
} from "./runs/ui.mjs";

const timeout = 90000;
const cap = (word) => word[0].toUpperCase() + word.slice(1);
const providerOf = { "Local stand-in": "local", "Claude Code": "claude", Codex: "codex" };

/** Everything about the project but its revision and records, so nodes and cables can be compared. */
const meaning = (record) => ({
  id: record.id,
  node: record.node,
  field: record.field,
  kind: record.kind,
  origin: record.origin,
  value: record.value,
  reason: record.reason,
  supersedes: record.supersedes,
});
/** A time as the Sessions panel prints it, "2026-12-16 08:41:45", read back as milliseconds. */
const clock = (text) => new Date(text.replace(" ", "T")).getTime();

/** The host's proposal for an open project, previewed in the Impact panel. */
async function previewIn(s, project) {
  const { page } = s;
  const start = await state(page, project);
  const focus = nodeOfKind(start.blueprint, "resolver")[0].id;
  const proposal = (await result(page, "project.propose", { project, focus })).proposal;
  const shownValue = await previewCorrection(page);
  assert.equal(shownValue.value, proposal.value, "the Impact panel shows the host's proposal");
  return { start, focus, proposal, before: await exported(page, project) };
}

/** A new project from the sample, with the host's proposal previewed in the Impact panel. */
async function prepare(s) {
  const project = await createProject(s.page, { template: "Frame lab sample" });
  return { project, ...(await previewIn(s, project)) };
}

/** The project is exactly as it was when the test prepared it. */
async function assertUntouched(s, ctx, why) {
  const now = await state(s.page, ctx.project);
  assert.equal(now.blueprint.revision, ctx.start.blueprint.revision, why + ": revision");
  assert.equal(now.fingerprint, ctx.start.fingerprint, why + ": fingerprint");
  assert.equal(await exported(s.page, ctx.project), ctx.before, why + ": export");
}

/**
 * docs/remote.md section 4: a run or a task goes out only after the person confirmed where it goes.
 * The first one of a project asks, the same destination again does not, and another one asks again.
 * Presses Confirm when the dialog must ask, and proves that nothing was sent before that.
 */
async function confirmDestination(s, ctx, dialog, providers, nothingSent) {
  const want = [...new Set(providers)].sort();
  const group = dialog.getByRole("group", { name: "Confirm destination" });
  if (JSON.stringify(ctx.destination ?? null) === JSON.stringify(want)) {
    await dialog.waitFor({ state: "detached" });
    return false;
  }
  // When the dialog does not ask, say what it shows instead: a refusal, a stale packet or nothing.
  await group.waitFor().catch(async (error) => {
    const open = await dialog.isVisible().catch(() => false);
    const shown = open
      ? (await dialog.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 900)
      : "";
    const go = open
      ? await dialog
          .getByRole("button", { name: /^(Dispatch|Assign|Retry|Recheck)$/ })
          .first()
          .evaluate((b) => b.getAttribute("aria-description") ?? "on")
          .catch(() => "no such button")
      : "";
    throw new Error(
      "The dialog did not ask to confirm the destination. " +
        (open ? "Its button: " + go + ". It shows: " + shown : "It is closed.") +
        " (" +
        String(error.message).split("\n")[0] +
        ")",
    );
  });
  const local = (await result(s.page, "hosts.list")).hosts.find((h) => h.local);
  const rows = await group
    .getByRole("list", { name: "Destination" })
    .getByRole("listitem")
    .allInnerTexts();
  assert.match(
    rows[0],
    /^Host [0-9A-F]{4}(-[0-9A-F]{4}){3}/,
    "the host is named by its fingerprint",
  );
  assert.ok(rows[0].startsWith("Host " + local.fingerprint), "it is this computer's host");
  assert.deepEqual(
    rows.slice(1).map((row) => row.split(/[/\s]/)[0]),
    want,
    "the assignees the command carries",
  );
  assert.match(
    await group.innerText(),
    ctx.destination
      ? /Last confirmed for this project: /
      : /No destination was confirmed for this project before\./,
  );
  await nothingSent();
  await group.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "detached" });
  ctx.destination = want;
  return true;
}

/**
 * Run > Dispatch Run, read the packets the dialog shows, hold them against context.preview with the
 * same options, and press Start. Returns the new run's ID. Never runs before the safety proof.
 */
async function dispatch(s, ctx, { providers = {} } = {}) {
  assert.equal(s.safe, true, "external providers are proven off before a run is dispatched");
  const { page } = s;
  const known = new Set((await runList(page, ctx.project)).map((r) => r.id));
  const dialog = await openDispatch(page);
  for (const [role, label] of Object.entries(providers))
    await dialog
      .getByRole("group", { name: cap(role) })
      .getByLabel("Assignee")
      .selectOption({ label });
  const named = Object.fromEntries(
    Object.entries(providers).map(([role, label]) => [role, providerOf[label]]),
  );
  const host = await hostPreview(page, ctx.project, ctx.focus, ctx.proposal, named);
  for (const role of ["implementation", "regression"]) {
    await waitFor(
      async () => (await packetNow(dialog, cap(role)))?.sha === host[role].sha256,
      "the dialog to show the " + role + " packet of the host",
    );
    const packet = await packetNow(dialog, cap(role));
    assert.equal(packet.body, host[role].body, role + " packet body equals context.preview");
    assert.equal(packet.bytes, host[role].bytes);
    assert.equal(
      sha256(packet.body),
      packet.sha,
      role + " digest is the SHA-256 of the body shown",
    );
  }
  await dialog.getByRole("button", { name: "Start" }).click();
  await confirmDestination(
    s,
    ctx,
    dialog,
    ["implementation", "regression"].map((role) => named[role] ?? "local"),
    async () =>
      assert.deepEqual(
        (await runList(page, ctx.project)).filter((r) => !known.has(r.id)),
        [],
        "no run exists before the destination is confirmed",
      ),
  );
  await showSessions(page);
  const run = (await runList(page, ctx.project)).find((r) => !known.has(r.id));
  assert.ok(run, "the host lists the new run");
  return { run: run.id, host };
}

/** The rows of the Runs list, newest first. */
const runRows = (page) => page.getByRole("list", { name: "Runs" }).getByRole("button");

// ---------------------------------------------------------------------------------------------

test(
  "1. dispatch: the dialog shows the exact packets, two worker processes overlap, join and verification, nothing applied",
  { timeout },
  async () => {
    await withRuns(
      async (s, { box }) => {
        const { page } = s;
        const project = await createProject(page, { template: "Frame lab sample" });

        // Before a preview the command is disabled and says why.
        await page.getByRole("menuitem", { name: "Run", exact: true }).click();
        const item = page.getByRole("menuitem", { name: "Dispatch Run", exact: true });
        assert.equal(await item.getAttribute("aria-disabled"), "true");
        assert.match((await reasonOf(item)) ?? "", /Preview a proposal first\./);
        await item.click({ force: true });
        assert.equal(await dispatchDialog(page).count(), 0, "a disabled command opens nothing");
        await page.keyboard.press("Escape");

        const ctx = { project, ...(await previewIn(s, project)) };
        const { run } = await dispatch(s, ctx);

        // The panel shows the run with two workers that run at the same time.
        assert.equal(await runRows(page).count(), 1);
        const hostPid = hostProcesses(box, "serve")[0].pid;
        let rows;
        await waitFor(async () => {
          rows = await attemptRows(page);
          return rows.filter((r) => /^\d+$/.test(r.pid ?? "")).length >= 2;
        }, "two worker attempts with process IDs in the panel");
        const [implementation, regression] = rows;
        assert.deepEqual(
          [implementation.title, regression.title],
          ["Implementation", "Regression"],
        );
        assert.notEqual(implementation.pid, regression.pid, "different process IDs");
        for (const row of [implementation, regression]) {
          assert.notEqual(Number(row.pid), hostPid, "a worker is not the host process");
          assert.notEqual(Number(row.pid), s.app.process().pid, "a worker is not the app");
        }
        await panelStateIs(page, "Verified");
        rows = await attemptRows(page);
        const [a, b, verification] = rows;
        assert.equal(Number(verification.pid), hostPid, "verification runs inside the host");
        // The panel prints seconds. The intervals of the two workers share time.
        assert.ok(clock(a.started) <= clock(b.ended) && clock(b.started) <= clock(a.ended));
        assert.ok(a.ended && b.ended, "both workers show when they ended");

        // The host says it to the millisecond.
        const view = await showRun(page, project, run);
        const [wa, wb] = workers(view);
        assert.deepEqual(
          [Number(a.pid), Number(b.pid)],
          [wa.pid, wb.pid],
          "the panel shows the host's pids",
        );
        assert.ok(
          Math.max(wa.startedAt, wb.startedAt) < Math.min(wa.endedAt, wb.endedAt),
          "overlap",
        );
        await gone([wa.pid, wb.pid], "the workers");

        // Join accepted, verification passed with every case.
        const area = selectedRun(page);
        await area.getByRole("heading", { name: "Join: accepted" }).waitFor();
        await area.getByRole("heading", { name: "Verification: passed" }).waitFor();
        const checks = area.getByRole("region", { name: "Verification" }).getByRole("listitem");
        const cases = ctx.start.blueprint.cases.map((c) => c.title);
        assert.equal(await checks.count(), cases.length, "every case is listed");
        for (const [i, title] of cases.entries()) {
          const text = (await checks.nth(i).innerText()).trim();
          assert.match(text, /^Passed/, title);
          assert.ok(text.includes(title), title);
        }
        assert.equal(view.verification.checks.length, cases.length);
        assert.ok(view.verification.checks.every((c) => c.passed));

        // Verified is not applied: same revision, same export.
        await assertUntouched(s, ctx, "while the panel says Verified");
        assert.equal(view.run.state, "verified");
        const kinds = (await runEvents(page, project, run)).map((e) => e.event.kind);
        assert.equal(kinds.filter((k) => k === "result.stored").length, 2);
        assert.ok(kinds.indexOf("join.recorded") < kinds.indexOf("verification.recorded"));
      },
      { hold: 1500 },
    );
  },
);

test(
  "2. approve applies once: revision plus one, checks follow, one new decision, a second approve changes nothing",
  { timeout },
  async () => {
    await withRuns(
      async (s) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        await panelStateIs(page, "Verified");
        const start = ctx.start;
        assert.ok(
          start.evaluation.checks.some((c) => !c.passed),
          "a check fails before the run",
        );
        const failing = await shown(page);
        assert.equal(failing.failed, start.evaluation.checks.filter((c) => !c.passed).length);

        // The Decisions panel before: each record as a line.
        await rightTab(page, "Decisions");
        const lines = async () => {
          const out = new Map();
          for (const li of await page
            .getByRole("list", { name: "Active records" })
            .getByRole("listitem")
            .all())
            out.set((await li.getAttribute("aria-label")).split(" ")[0], await li.innerText());
          return out;
        };
        const was = await lines();
        await showSessions(page);

        await runButton(page, "Approve").click();
        await panelStateIs(page, "Approved");
        const after = await state(page, project);
        assert.equal(after.blueprint.revision, start.blueprint.revision + 1, "revision plus one");

        // Checks in the status bar and the Tests panel follow the host's evaluation.
        const passed = after.evaluation.checks.filter((c) => c.passed).length;
        assert.equal(
          passed,
          after.evaluation.checks.length,
          "every check passes after the approval",
        );
        await waitFor(async () => {
          const now = await shown(page);
          return (
            now.passed === passed &&
            now.passedStatus === passed &&
            now.failed === 0 &&
            now.total === passed
          );
        }, "the status bar and the Tests tab to show the new checks");
        await bottomTab(page, "Tests");
        const list = page.getByRole("list", { name: "Checks" }).getByRole("listitem");
        assert.equal(await list.count(), passed);
        for (const item of await list.all()) assert.match(await item.innerText(), /Passed/);

        // Records: one decision appended, every other record as it was.
        const old = new Map(start.blueprint.records.map((r) => [r.id, meaning(r)]));
        const added = after.blueprint.records.filter((r) => !old.has(r.id));
        for (const r of after.blueprint.records)
          if (old.has(r.id)) assert.deepEqual(meaning(r), old.get(r.id), r.id);
        assert.equal(added.length, 1);
        assert.deepEqual(
          [added[0].node, added[0].field, added[0].value, added[0].kind, added[0].origin],
          [ctx.proposal.node, ctx.proposal.field, ctx.proposal.value, "decision", "confirmed"],
        );
        assert.equal(
          activeRecord(after.blueprint, ctx.proposal.node, ctx.proposal.field).id,
          added[0].id,
        );
        await rightTab(page, "Decisions");
        const now = await lines();
        const replaced = added[0].supersedes;
        assert.ok(!now.has(replaced), "the replaced assumption is no longer active");
        for (const [id, text] of was)
          if (id !== replaced) assert.equal(now.get(id), text, "record " + id + " as it was");
        const fresh = now.get(added[0].id);
        assert.ok(fresh, "the approved value is listed");
        assert.match(fresh, /Decision/);
        assert.match(fresh, /Confirmed/);
        assert.ok(fresh.includes(ctx.proposal.value));
        await showSessions(page);

        // Approve is disabled and says why.
        const approve = runButton(page, "Approve");
        assert.equal(await approve.isDisabled(), true);
        assert.match(
          (await reasonOf(approve)) ?? "",
          /Only a verified run can be approved\. This run is approved\./,
        );

        // A second approve with a new command ID (a write through the bridge, on purpose) returns the first result.
        const view = await showRun(page, project, run);
        const events = await runEvents(page, project, run);
        const exportAfter = await exported(page, project);
        const changes = (await result(page, "project.history", { project, limit: 50 })).changes;
        assert.equal(changes.length, 1);
        const again = await result(page, "run.approve", {
          project,
          run,
          command: "again-" + Date.now(),
        });
        assert.equal(again.run.state, "approved");
        assert.equal(again.change.id, changes[0].id, "the first result");
        const third = await result(page, "run.approve", {
          project,
          run,
          command: "third-" + Date.now(),
        });
        assert.deepEqual(third, again);
        assert.equal(await exported(page, project), exportAfter, "nothing changed");
        assert.equal((await state(page, project)).blueprint.revision, after.blueprint.revision);
        assert.equal(
          (await result(page, "project.history", { project, limit: 50 })).changes.length,
          1,
        );
        assert.equal((await runEvents(page, project, run)).length, events.length, "no new event");
        assert.deepEqual((await showRun(page, project, run)).approval, view.approval);
      },
      { hold: 800 },
    );
  },
);

test("3a. pause lets the workers finish, verification waits for Resume", { timeout }, async () => {
  await withRuns(
    async (s) => {
      const { page } = s;
      const ctx = await prepare(s);
      const { project } = ctx;
      const { run } = await dispatch(s, ctx);
      await until(page, project, run, bothRunning, "both workers running");
      await runButton(page, "Pause").click();
      await panelStateIs(page, "Pausing");
      assert.equal(await runButton(page, "Resume").isEnabled(), true);
      // Pause never stops a process: both finish.
      const view = await until(
        page,
        project,
        run,
        (v) => v.run.state === "paused",
        "the run to be paused",
      );
      assert.deepEqual(
        workers(view).map((a) => a.state),
        ["succeeded", "succeeded"],
      );
      assert.equal(view.join.accepted, true);
      await panelStateIs(page, "Paused");

      // Verification is queued and does not start while the run is held.
      await delay(1500);
      const held = await showRun(page, project, run);
      const verification = held.attempts.find((a) => a.role === "verification");
      assert.equal(verification.state, "queued");
      assert.equal(verification.startedAt, null);
      assert.equal(held.verification, null);
      assert.equal(
        await selectedRun(page).getByRole("region", { name: "Verification" }).count(),
        0,
      );
      await selectedRun(page).getByRole("heading", { name: "Join: accepted" }).waitFor();
      await assertUntouched(s, ctx, "while paused");

      await runButton(page, "Resume").click();
      await panelStateIs(page, "Verified");
      await selectedRun(page).getByRole("heading", { name: "Verification: passed" }).waitFor();
      const events = (await runEvents(page, project, run)).map((e) => e.event);
      const resumed = events.findIndex((e) => e.kind === "run.hold" && e.hold === false);
      const began = events.findIndex(
        (e) => e.kind === "attempt.started" && e.task === "verification",
      );
      assert.ok(resumed > 0 && began > resumed, "verification began after the resume");
      await assertUntouched(s, ctx, "after resume");
    },
    { hold: 3000 },
  );
});

test(
  "3b. cancel while the workers run: Cancelled, the processes are gone, nothing applied",
  { timeout },
  async () => {
    await withRuns(
      async (s, { box }) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        const running = await until(page, project, run, bothRunning, "both workers running");
        const pids = workers(running).map((a) => a.pid);
        assert.ok(pids.every(alive), "the workers are alive");
        assert.equal(standInsOf(hostProcesses(box, "serve")[0].pid).length, 2);
        await runButton(page, "Cancel").click();
        await panelStateIs(page, "Cancelled");
        await gone(pids, "the worker processes");
        const view = await showRun(page, project, run);
        assert.equal(view.run.state, "cancelled");
        assert.ok(
          view.cancel.confirmedAt !== null,
          "cancel is confirmed after the processes ended",
        );
        const approve = runButton(page, "Approve");
        assert.equal(await approve.isDisabled(), true);
        assert.match(
          (await reasonOf(approve)) ?? "",
          /Only a verified run can be approved\. This run is cancelled\./,
        );
        assert.equal(view.verification, null);
        const kinds = (await runEvents(page, project, run)).map((e) => e.event.kind);
        assert.ok(!kinds.includes("result.stored"), "no result was accepted after the cancel");
        await assertUntouched(s, ctx, "after cancel");
      },
      { hold: 30000 },
    );
  },
);

test(
  "4a. a change of meaning while the run runs: Verified and Stale, approval blocked, Recheck builds a successor that can be approved",
  { timeout },
  async () => {
    await withRuns(
      async (s) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        await until(page, project, run, bothRunning, "both workers running");

        // The resolver's preview preference, changed in the Inspector while the workers run.
        await select(page, "PairResolver");
        await setField(page, "preview", "RAW", "Prefer the raw file.");
        const changed = await state(page, project);
        assert.equal(changed.blueprint.revision, ctx.start.blueprint.revision + 1);
        assert.notEqual(changed.fingerprint, ctx.start.fingerprint, "the meaning changed");
        await showSessions(page);

        await panelStateIs(page, "Verified");
        const view = await showRun(page, project, run);
        assert.equal(view.run.stale, true);
        assert.equal(view.run.passed, true);
        assert.match(await runRows(page).first().getAttribute("title"), /./);
        assert.match(await runRows(page).first().innerText(), /Stale/);
        const note = selectedRun(page).getByRole("note");
        assert.match(await note.innerText(), /Stale\.[\s\S]*Approving is blocked/);
        const approve = runButton(page, "Approve");
        assert.equal(await approve.isDisabled(), true);
        assert.match(
          (await reasonOf(approve)) ?? "",
          /meaning changed after dispatch\. Recheck first\./,
        );
        // The host agrees (a refused write through the bridge, on purpose): it changes nothing.
        const refused = await call(page, "run.approve", {
          project,
          run,
          command: "stale-" + Date.now(),
        });
        assert.equal(refused.ok, false);
        assert.equal(refused.error.kind, "stale");
        assert.equal((await state(page, project)).blueprint.revision, changed.blueprint.revision);

        // Recheck: the dialog shows the packets of the project as it is now.
        await runButton(page, "Recheck").click();
        const dialog = page.getByRole("dialog", { name: "Recheck Run" });
        await dialog.waitFor();
        const host = await hostPreview(page, project, ctx.focus, ctx.proposal);
        for (const role of ["implementation", "regression"]) {
          await waitFor(
            async () => (await packetNow(dialog, cap(role)))?.sha === host[role].sha256,
            "the " + role + " packet of the project as it is now",
          );
          assert.equal((await packetNow(dialog, cap(role))).body, host[role].body);
        }
        await dialog.getByRole("button", { name: "Recheck", exact: true }).click();
        await dialog.waitFor({ state: "detached" });
        const runs = await runList(page, project);
        assert.equal(runs.length, 2);
        const successor = runs.find((r) => r.id !== run);
        assert.equal(successor.rechecks, run);
        assert.equal((await showRun(page, project, run)).run.state, "superseded");
        assert.equal((await showRun(page, project, run)).run.supersededBy, successor.id);
        await until(
          page,
          project,
          successor.id,
          (v) => v.run.state === "verified",
          "the successor to verify",
        );
        await panelStateIs(page, "Verified");
        assert.equal((await showRun(page, project, successor.id)).run.stale, false);
        await runButton(page, "Approve").click();
        await panelStateIs(page, "Approved");
        const done = await state(page, project);
        assert.equal(done.blueprint.revision, changed.blueprint.revision + 1);
        assert.equal(
          activeRecord(done.blueprint, ctx.proposal.node, ctx.proposal.field).value,
          ctx.proposal.value,
        );
        assert.equal(
          activeRecord(done.blueprint, ctx.proposal.node, "preview").value,
          "RAW",
          "the new preference stays",
        );
      },
      { hold: 5000 },
    );
  },
);

test(
  "4b. moving a card and folding one while the run runs keeps it approvable, and approving keeps the new positions",
  { timeout },
  async () => {
    await withRuns(
      async (s) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        await until(page, project, run, bothRunning, "both workers running");
        await drag(page, "CardReader A", "source", 60, 70);
        await waitFor(
          async () =>
            (await state(page, project)).blueprint.revision === ctx.start.blueprint.revision + 1,
          "the move to be one accepted write",
        );
        await fold(page, "CardReader B", "source");
        await waitFor(
          async () =>
            (await state(page, project)).blueprint.nodes.find((n) => n.title === "CardReader B")
              .folded,
          "the fold",
        );
        const moved = await state(page, project);
        assert.equal(
          moved.fingerprint,
          ctx.start.fingerprint,
          "moving and folding keep the meaning",
        );
        await showSessions(page);
        await panelStateIs(page, "Verified");
        assert.equal((await showRun(page, project, run)).run.stale, false);
        assert.equal(await runButton(page, "Approve").isEnabled(), true);
        await runButton(page, "Approve").click();
        await panelStateIs(page, "Approved");
        const done = await state(page, project);
        assert.equal(done.blueprint.revision, moved.blueprint.revision + 1);
        const place = (n) => [n.id, n.x, n.y, n.folded];
        assert.deepEqual(
          done.blueprint.nodes.map(place),
          moved.blueprint.nodes.map(place),
          "positions and folding kept",
        );
        const a = ctx.start.blueprint.nodes.find((n) => n.title === "CardReader A");
        const b = done.blueprint.nodes.find((n) => n.title === "CardReader A");
        assert.ok(a.x !== b.x || a.y !== b.y, "the moved card stayed where it was dropped");
        assert.equal(done.blueprint.nodes.find((n) => n.title === "CardReader B").folded, true);
      },
      { hold: 6000 },
    );
  },
);

test(
  "5. a verified run is rejected with a reason: the reason is shown and nothing is applied",
  { timeout },
  async () => {
    await withRuns(
      async (s) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        await panelStateIs(page, "Verified");
        await runButton(page, "Reject…").click();
        const reason = selectedRun(page).getByRole("textbox", { name: "Reason for rejecting" });
        const send = selectedRun(page).getByRole("button", { name: "Reject", exact: true });
        assert.equal(await send.isDisabled(), true, "a reason is required");
        assert.match((await reasonOf(send)) ?? "", /A reason is required\./);
        await reason.fill("The bucket and key rule is wrong for this shoot.");
        await page.keyboard.press("Tab");
        assert.equal(await send.evaluate((e) => e === document.activeElement), true);
        await page.keyboard.press("Enter");
        await panelStateIs(page, "Rejected");
        const view = await showRun(page, project, run);
        assert.equal(view.run.state, "rejected");
        assert.equal(view.rejection.reason, "The bucket and key rule is wrong for this shoot.");
        await selectedRun(page)
          .getByText("The bucket and key rule is wrong for this shoot.")
          .first()
          .waitFor();
        const approve = runButton(page, "Approve");
        assert.equal(await approve.isDisabled(), true);
        assert.match((await reasonOf(approve)) ?? "", /This run is rejected\./);
        await assertUntouched(s, ctx, "after reject");
        assert.deepEqual(
          (await result(page, "project.history", { project, limit: 10 })).changes,
          [],
        );
      },
      { hold: 800 },
    );
  },
);

/** End the host of the app with SIGKILL, as a crash would. Returns the worker processes it had. */
async function killHost(s, box, ctx, run) {
  const running = await until(s.page, ctx.project, run, bothRunning, "both workers running");
  const pids = workers(running).map((a) => a.pid);
  const host = hostOfApp(box, s.app.process().pid);
  assert.ok(
    standInsOf(host).every((pid) => pids.includes(pid)),
    "the workers are children of the host",
  );
  process.kill(host, "SIGKILL");
  await waitFor(() => !alive(host), "the host process to end");
  return { host, pids };
}

test("6a. a killed host: the app says that the host is not connected", { timeout }, async () => {
  await withRuns(
    async (s, { box }) => {
      const { page } = s;
      const ctx = await prepare(s);
      const { run } = await dispatch(s, ctx);
      await killHost(s, box, ctx, run);
      await waitFor(
        async () => !/\bConnected\b/.test(await page.getByRole("contentinfo").innerText()),
        "the status bar to stop saying Connected",
        10000,
      );
    },
    { hold: 6000 },
  );
});

test(
  "6b. a killed host: the app connects again by itself or on the next action",
  { timeout },
  async () => {
    await withRuns(
      async (s, { box }) => {
        const ctx = await prepare(s);
        const { run } = await dispatch(s, ctx);
        await killHost(s, box, ctx, run);
        // Each call is "the next action". Give the app ten seconds to be connected again.
        await waitFor(
          async () => (await call(s.page, "hello")).ok,
          "the app to reach a host again",
          10000,
        );
        hostOfApp(box, s.app.process().pid);
      },
      { hold: 6000 },
    );
  },
);

test(
  "6c. a killed host: the run is Interrupted with both attempts lost, nothing starts again, retry both and approve",
  { timeout },
  async () => {
    await withRuns(
      async (s, { box, reopen }) => {
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        const { pids } = await killHost(s, box, ctx, run);
        await gone(pids, "the workers of the dead host");

        // The only way back in this build is a new start of the app on the same data folder.
        s = await reopen();
        const { page } = s;
        assert.equal(hostProcesses(box, "serve").length, 1, "a new host");
        await openProject(page);
        await showSessions(page);
        await runRows(page).first().click();
        await panelStateIs(page, "Interrupted");
        const view = await showRun(page, project, run);
        assert.equal(view.run.state, "interrupted");
        assert.deepEqual(
          workers(view).map((a) => a.state),
          ["lost", "lost"],
        );
        assert.deepEqual(
          view.tasks.filter((t) => t.role !== "verification").map((t) => t.state),
          ["lost", "lost"],
        );
        const rows = await attemptRows(page);
        assert.equal(
          rows.filter((r) => /Lost/.test(r.text)).length,
          2,
          "the panel shows both attempts lost",
        );
        const lost = (await runEvents(page, project, run))
          .map((e) => e.event)
          .find((e) => e.kind === "run.interrupted");
        assert.equal(lost.lost.length, 2);

        // Nothing starts again by itself.
        await delay(3000);
        const still = await showRun(page, project, run);
        assert.equal(still.attempts.length, 2, "no new attempt");
        assert.equal(still.run.state, "interrupted");
        assert.deepEqual(standInsOf(hostProcesses(box, "serve")[0].pid), [], "no worker process");
        assert.equal((await result(page, "host.status")).activeRuns, 0);
        await assertUntouched(s, ctx, "after the host was killed");

        // Retry both tasks from the panel.
        for (const role of ["Implementation", "Regression"]) {
          await selectedRun(page)
            .getByRole("group", { name: role + " actions" })
            .getByRole("button", { name: "Retry" })
            .click();
          const dialog = page.getByRole("dialog", { name: "Retry Task" });
          await dialog.waitFor();
          const next = (
            await result(page, "run.packet", { project, run, task: role.toLowerCase() })
          ).packet;
          await waitFor(
            async () => (await packetNow(dialog, role))?.sha === next.sha256,
            "the packet of the retry",
          );
          await dialog.getByRole("button", { name: "Retry", exact: true }).click();
          await dialog.waitFor({ state: "detached" });
        }
        await panelStateIs(page, "Verified");
        const done = await showRun(page, project, run);
        assert.deepEqual(
          done.attempts.map((a) => [a.role, a.number, a.state]),
          [
            ["implementation", 1, "lost"],
            ["regression", 1, "lost"],
            ["implementation", 2, "succeeded"],
            ["regression", 2, "succeeded"],
            ["verification", 1, "succeeded"],
          ],
        );
        await runButton(page, "Approve").click();
        await panelStateIs(page, "Approved");
        assert.equal(
          (await state(page, project)).blueprint.revision,
          ctx.start.blueprint.revision + 1,
        );
      },
      { hold: 4000 },
    );
  },
);

test(
  "7. swap the assignee: a Claude Code implementation fails at once, the stand-in gets the same decisions and the failure",
  { timeout },
  async () => {
    await withRuns(
      async (s) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx, { providers: { implementation: "Claude Code" } });

        // With providers off the attempt ends as a failure, without a process.
        await panelStateIs(page, "Blocked");
        const view = await until(
          page,
          project,
          run,
          (v) => v.run.state === "blocked" && settledView(v),
          "the blocked run",
        );
        const [first] = workers(view);
        assert.deepEqual([first.provider, first.state, first.pid], ["claude", "failed", null]);
        assert.equal(first.failure.kind, "spawnFailed");
        assert.equal(first.failure.message, "External providers are turned off on this host.");
        const row = (await attemptRows(page))[0];
        assert.match(row.failure, /spawnFailed: External providers are turned off on this host\./);
        assert.equal(row.pid, "none");
        await assertUntouched(s, ctx, "after the failed attempt");
        const old = await frozenPacket(page, project, run, "implementation", first.id);

        // Assign the stand-in from the panel.
        await selectedRun(page)
          .getByRole("group", { name: "Implementation actions" })
          .getByRole("button", { name: "Assign…" })
          .click();
        const dialog = page.getByRole("dialog", { name: "Assign Task" });
        await dialog.waitFor();
        await dialog
          .getByRole("group", { name: "Implementation" })
          .getByLabel("Assignee")
          .selectOption({ label: "Local stand-in" });
        const next = (
          await result(page, "run.packet", {
            project,
            run,
            task: "implementation",
            provider: "local",
          })
        ).packet;
        await waitFor(
          async () => (await packetNow(dialog, "Implementation"))?.sha === next.sha256,
          "the new packet",
        );
        const shownNew = await packetNow(dialog, "Implementation");
        assert.equal(shownNew.body, next.body, "the dialog shows the packet the host would freeze");

        // The same current decisions, assumptions and guards, and it names the failure.
        const was = JSON.parse(old.body);
        const now = JSON.parse(shownNew.body);
        assert.ok(
          now.current.decisions.length &&
            now.current.assumptions.length &&
            now.current.guards.length,
        );
        assert.deepEqual(now.current, was.current, "same decisions, assumptions and guards");
        assert.deepEqual(now.cases, was.cases);
        assert.deepEqual(now.proposal, was.proposal);
        assert.equal(was.provider, "claude");
        assert.equal(now.provider, "local");
        assert.notEqual(old.sha256, next.sha256);
        assert.ok(!old.body.includes("spawnFailed"), "the first packet knows no failure");
        assert.match(
          JSON.stringify(now.observations),
          /Implementation attempt 1 with claude failed: spawnFailed\./,
          "the new packet names the failure",
        );
        await dialog.getByRole("button", { name: "Assign", exact: true }).click();
        // Another assignee is another destination: the dialog asks again and sends nothing first.
        const asked = await confirmDestination(s, ctx, dialog, ["local"], async () =>
          assert.equal(
            (await showRun(page, project, run)).tasks.find((t) => t.role === "implementation")
              .assignment.provider,
            "claude",
            "the task keeps its assignee before the destination is confirmed",
          ),
        );
        assert.equal(asked, true, "a changed assignee is confirmed again");
        await panelStateIs(page, "Verified");
        const after = await showRun(page, project, run);
        assert.equal(
          after.tasks.find((t) => t.role === "implementation").assignment.provider,
          "local",
        );
        const frozen = await frozenPacket(
          page,
          project,
          run,
          "implementation",
          workers(after).find((a) => a.number === 2).id,
        );
        assert.equal(
          frozen.body,
          shownNew.body,
          "the second attempt received what the dialog showed",
        );
        await runButton(page, "Approve").click();
        await panelStateIs(page, "Approved");
        assert.equal(
          (await state(page, project)).blueprint.revision,
          ctx.start.blueprint.revision + 1,
        );
      },
      { hold: 800 },
    );
  },
);

test(
  "8a. Activity lists the events in order without a gap, Memory shows the packet an attempt received",
  { timeout },
  async () => {
    await withRuns(
      async (s) => {
        const { page } = s;
        const ctx = await prepare(s);
        const { project } = ctx;
        const { run } = await dispatch(s, ctx);
        await panelStateIs(page, "Verified");
        await bottomTab(page, "Activity");
        const events = await runEvents(page, project, run);
        const items = page.getByRole("list", { name: "Run events" }).getByRole("listitem");
        await waitFor(
          async () => (await items.count()) === events.length,
          "every event in the panel",
        );
        for (const [i, item] of (await items.all()).entries()) {
          const text = await item.innerText();
          const [seq] = text.split("\n");
          assert.equal(Number(seq), i + 1, "numbers run 1, 2, 3 without a gap");
          assert.ok(
            text.includes(events[i].event.kind),
            "event " + (i + 1) + " is " + events[i].event.kind,
          );
        }

        // Memory: the frozen packet of each worker attempt equals run.packet.
        const view = await showRun(page, project, run);
        for (const attempt of workers(view)) {
          const title = cap(attempt.role) + " #" + attempt.number;
          await selectedRun(page)
            .getByRole("region", { name: "Attempts" })
            .getByRole("listitem")
            .filter({ hasText: title })
            .getByRole("button", { name: "Show packet" })
            .click();
          const panel = page.getByRole("tabpanel", { name: "Memory" });
          await panel
            .getByText(
              "Frozen: this is the exact packet that " +
                cap(attempt.role) +
                " attempt " +
                attempt.number +
                " received.",
            )
            .waitFor();
          const stored = (
            await result(page, "run.packet", {
              project,
              run,
              task: attempt.role,
              attempt: attempt.id,
            })
          ).packet;
          assert.equal(stored.sha256, attempt.packetSha256);
          await waitFor(
            async () => (await panel.getByLabel("Packet body").textContent()) === stored.body,
            "the " + title + " packet body",
          );
          await panel.getByRole("definition").filter({ hasText: stored.sha256 }).waitFor();
          assert.equal(sha256(stored.body), stored.sha256);
        }
      },
      { hold: 800 },
    );
  },
);

/**
 * Dispatch, look at Activity, close the app, let the run go on without it, start the app again on
 * the same data folder and read Activity again. Returns what the second window shows.
 */
async function awayScenario(s, { box, reopen }) {
  const ctx = await prepare(s);
  const { project } = ctx;
  const { run } = await dispatch(s, ctx);
  await until(s.page, project, run, bothRunning, "both workers running");
  await bottomTab(s.page, "Activity");
  const seen = (await runEvents(s.page, project, run)).length;
  const items = (page) => page.getByRole("list", { name: "Run events" }).getByRole("listitem");
  await waitFor(
    async () => (await items(s.page).count()) === seen,
    "the events so far in the panel",
  );
  await delay(1000); // The panel reports what it showed.
  const hostBefore = hostProcesses(box, "serve").map((p) => p.pid);

  // The window goes away, the host keeps the run going.
  s = await reopen(6000);
  const { page } = s;
  assert.deepEqual(
    hostProcesses(box, "serve").map((p) => p.pid),
    hostBefore,
    "the same host kept running",
  );
  assert.equal(
    (await showRun(page, project, run)).run.state,
    "verified",
    "the run went on while the app was closed",
  );
  await openProject(page);
  await showSessions(page);
  await runRows(page).first().click();
  await panelStateIs(page, "Verified");
  await bottomTab(page, "Activity");
  const events = await runEvents(page, project, run);
  assert.ok(events.length > seen, "events happened meanwhile");
  await waitFor(
    async () => (await items(page).count()) === events.length,
    "every event in the panel",
  );
  const rows = [];
  for (const item of await items(page).all()) rows.push(await item.innerText());
  return { events, seen, rows };
}

test(
  "8b. the app is closed during a run and started again: Activity shows the events that happened meanwhile, in order",
  { timeout },
  async () => {
    await withRuns(
      async (s, helpers) => {
        const { events, rows } = await awayScenario(s, helpers);
        rows.forEach((text, i) => {
          assert.equal(Number(text.split("\n")[0]), i + 1, "no gap");
          assert.ok(text.includes(events[i].event.kind), "event " + (i + 1));
        });
      },
      { hold: 3500 },
    );
  },
);

test(
  "8c. the app is closed during a run and started again: Activity marks the events the user has not seen",
  { timeout },
  async () => {
    await withRuns(
      async (s, helpers) => {
        const { events, seen, rows } = await awayScenario(s, helpers);
        const marked = rows.flatMap((text, i) =>
          text.includes("While you were away") ? [i + 1] : [],
        );
        assert.deepEqual(
          marked,
          events.filter((e) => e.seq > seen).map((e) => e.seq),
          "the events after the last one the user saw are marked",
        );
      },
      { hold: 3500 },
    );
  },
);

test(
  "9. Dispatch Run, Notes to leave out: only the descriptions of nodes are offered, a choice can be undone, Start stays possible",
  { timeout },
  async () => {
    await withRuns(async (s) => {
      const { page } = s;
      const ctx = await prepare(s);
      const roles = ["Implementation", "Regression"];
      const dialog = await openDispatch(page);
      const list = dialog.getByRole("list", { name: "Notes to leave out" });
      await list.waitFor();
      const boxes = list.getByRole("checkbox");
      const names = () => boxes.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
      const start = dialog.getByRole("button", { name: "Start", exact: true });
      const startOn = async () => (await start.getAttribute("aria-disabled")) !== "true";
      const shown = async (role) => ({
        packet: await packetNow(dialog, role),
        left: await dialog
          .getByRole("region", { name: role + " packet" })
          .getByRole("list", { name: "Left out record IDs" })
          .locator("li .mono")
          .allInnerTexts(),
      });

      // What the host can withhold: the notes of its own packets, and nothing else.
      const hostWith = async (excluded) =>
        Object.fromEntries(
          await Promise.all(
            roles.map(async (role) => [
              role,
              await result(page, "context.preview", {
                project: ctx.project,
                focus: ctx.focus,
                role: role.toLowerCase(),
                provider: "local",
                proposal: ctx.proposal,
                excluded,
                budget,
              }),
            ]),
          ),
        );
      const plain = await hostWith([]);
      const notes = new Set(
        roles.flatMap((r) =>
          [...plain[r].included, ...Object.keys(plain[r].excluded)].filter((id) =>
            id.startsWith("note:"),
          ),
        ),
      );
      const everyId = new Set(roles.flatMap((r) => plain[r].included));
      assert.ok(notes.size > 0 && everyId.size > notes.size, "the packets hold more than notes");
      const before = await names();
      assert.ok(
        before.every((n) => /^Leave out note:[A-Za-z0-9_-]+$/.test(n)),
        before.join(),
      );
      assert.deepEqual(
        before.map((n) => n.slice("Leave out ".length)).sort(),
        [...notes].sort(),
        "a box for every note the host can withhold, and for nothing else",
      );
      for (const id of ["goal", "proposal", ...everyId]) {
        if (id.startsWith("note:")) continue;
        const refused = await call(page, "context.preview", {
          project: ctx.project,
          focus: ctx.focus,
          role: "implementation",
          provider: "local",
          proposal: ctx.proposal,
          excluded: [id],
          budget,
        });
        assert.equal(refused.ok, false, id + " cannot be left out");
        assert.equal(refused.error.kind, "invalid", id);
      }

      // Check one note that both packets include: both packets leave it out, Start stays possible.
      const both = [...notes].filter((id) => roles.every((r) => plain[r].included.includes(id)));
      assert.ok(both.length > 0, "a note that both roles receive");
      const id = both[0];
      const box = list.getByRole("checkbox", { name: "Leave out " + id, exact: true });
      assert.equal(await box.isChecked(), false);
      const first = Object.fromEntries(
        await Promise.all(roles.map(async (r) => [r, await shown(r)])),
      );
      await box.check();
      const withheld = await hostWith([id]);
      for (const role of roles) {
        await waitFor(
          async () => (await shown(role)).packet?.sha === withheld[role].sha256,
          "the " + role + " packet without " + id,
        );
        assert.deepEqual((await shown(role)).left.includes(id), true, role + " lists " + id);
        assert.notEqual((await shown(role)).packet.sha, first[role].packet.sha);
      }
      assert.equal(await box.isChecked(), true);
      assert.equal(await dialog.getByRole("alert").count(), 0, "nothing is refused");
      await waitFor(startOn, "Start to be possible with " + id + " left out");

      // Uncheck it: both packets are back as they were.
      await box.uncheck();
      for (const role of roles)
        await waitFor(
          async () => (await shown(role)).packet?.sha === first[role].packet.sha,
          "the " + role + " packet with " + id + " again",
        );
      assert.equal(await box.isChecked(), false);
      assert.deepEqual(await names(), before, "the same boxes");
      await waitFor(startOn, "Start to be possible again");

      // A choice survives Cancel and the next opening, where it can be undone as well.
      await box.check();
      await waitFor(
        async () => (await shown("Implementation")).left.includes(id),
        "the packet without " + id,
      );
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      const again = await openDispatch(page);
      const box2 = again
        .getByRole("list", { name: "Notes to leave out" })
        .getByRole("checkbox", { name: "Leave out " + id, exact: true });
      assert.equal(await box2.isChecked(), true);
      await box2.uncheck();
      for (const role of roles)
        await waitFor(
          async () => (await packetNow(again, role))?.sha === first[role].packet.sha,
          "the " + role + " packet with " + id + " again after reopening",
        );
      assert.equal(await box2.isChecked(), false);

      // With the note left out, Start sends it: the run keeps the choice.
      await box2.check();
      for (const role of roles)
        await waitFor(
          async () => (await packetNow(again, role))?.sha === withheld[role].sha256,
          "the " + role + " packet without " + id + " before Start",
        );
      const known = new Set((await runList(page, ctx.project)).map((r) => r.id));
      const go = again.getByRole("button", { name: "Start", exact: true });
      await waitFor(
        async () => (await go.getAttribute("aria-disabled")) !== "true",
        "Start to be possible",
      );
      await go.click();
      await confirmDestination(s, ctx, again, ["local", "local"], async () => {});
      const run = (await runList(page, ctx.project)).find((r) => !known.has(r.id));
      assert.ok(run, "the host lists the new run");
      assert.deepEqual((await showRun(page, ctx.project, run.id)).spec.excluded, [id]);
      await panelStateIs(page, "Verified");
    });
  },
);
