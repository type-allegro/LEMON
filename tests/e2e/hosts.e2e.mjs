// Remote hosts in the real window with real hosts: pair, connect, work and run on the other host,
// close the app and come back, lose the host, a changed key, and unpair. The other computer is a
// second lemon-host on this machine (its own root inside the box of the test, 127.0.0.1 only, ports
// the test picks free). A person's keyboard and pointer drive the window, found by role and
// accessible name. The truth of the other host is read from that host itself (a local client on its
// root, and `lemon-host status --root`), never from the window.
//
// Safety: every app start sets LEMON_EXTERNAL_PROVIDERS=off and proves it in the Electron main
// process before anything is dispatched (tests/e2e/hosts/ui.mjs). The other host runs with
// LEMON_EXTERNAL_PROVIDERS=off and LEMON_STAND_IN_HOLD_MS in its environment.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  attemptRows,
  openDispatch,
  openProject,
  panelStateIs,
  previewCorrection,
  runButton,
  selectedRun,
  showSessions,
} from "./runs/ui.mjs";
import { bottomTab, rename, rightTab } from "./product/ui.mjs";
import {
  LOOPBACK,
  alive,
  clientLine,
  commandField,
  createNamed,
  eventLines,
  fingerprintOf,
  fingerprintOfRoot,
  hostAction,
  hostEvents,
  hostItem,
  hostMenuRows,
  hostMessages,
  hostRun,
  hostView,
  hexKeysOnScreen,
  hostsList,
  identity,
  linkChildren,
  listedProjects,
  local,
  otherStatus,
  pair,
  pairAndConnect,
  pairFromWindow,
  pairJson,
  processTable,
  result,
  runLines,
  runRows,
  selectHost,
  standInsOf,
  statusWords,
  trace,
  waitFor,
  waitOtherRun,
  waitStatus,
  withHosts,
  words,
} from "./hosts/ui.mjs";
import { call } from "./app.mjs";

const timeout = 120000;
const FINGERPRINT = /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/;
const clock = /\d\d:\d\d:\d\d/;

/** A call to the other host from the page by the bridge: only to read, only for the state of the host. */
const view = (page, label) => hostView(page, label);

/** Preview a correction, open Dispatch Run, press Start and Confirm the destination of the other host. */
async function dispatchOnStudio(s, other, { project, label = "Studio" }) {
  const { page } = s;
  assert.equal(s.safe, true, "external providers are proven off before a run is dispatched");
  await previewCorrection(page);
  const dialog = await openDispatch(page);
  await dialog.getByRole("button", { name: "Start" }).click();
  const group = dialog.getByRole("group", { name: "Confirm destination" });
  await group.waitFor();
  const host = await view(page, label);
  const text = (await group.innerText()).replace(/\s+/g, " ").trim();
  // Nothing is sent before Confirm: the other host has no run, and neither has this computer's.
  assert.deepEqual((await other.rpc("run.list", { project })).runs, [], "no run before Confirm");
  return { dialog, group, host, text };
}
async function confirmDestination({ dialog, group }) {
  await group.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "detached" });
}

// ---------------------------------------------------------------------------------------------

test(
  "1. pair from the window: a code and this computer's fingerprint, the host's code pasted back, the fingerprints compared, then connecting and connected",
  { timeout },
  async () => {
    await withHosts(async (s, { other, box }) => {
      const { page } = s;
      assert.equal(other.env.LEMON_EXTERNAL_PROVIDERS, "off", "the other host cannot call a model");
      assert.match(other.env.LEMON_STAND_IN_HOLD_MS, /^\d+$/);

      // The window starts with this computer only, and the words of the status bar are the document's.
      assert.equal(await statusWords(page), local + " " + words.connected);
      assert.deepEqual(
        (await hostsList(page)).map((h) => h.ref),
        ["local"],
      );

      // File > Add Host: the dialog has no code before there is a name, and says why.
      const added = await pairFromWindow(s, other, {
        label: "Studio",
        done: false,
        rehearse: async ({ dialog, added: made }) => {
          // Wrong pastes store nothing and keep the typed code, each with the sentence of section 2.
          const field = dialog.getByRole("textbox", { name: "Host code" });
          const finish = dialog.getByRole("button", { name: "Finish" });
          assert.equal(await finish.isDisabled(), true, "Finish needs a code");
          const refusals = [
            [made.code.slice(0, -2), "The pairing code is incomplete. Copy all of it again."],
            [
              made.code.slice(0, -1) + (made.code.endsWith("0") ? "1" : "0"),
              "The pairing code has a typo. Copy it again.",
            ],
            ["lemonx1" + made.code.slice(7), "This is not a LEMON pairing code."],
          ];
          for (const [text, sentence] of refusals) {
            await field.fill(text);
            await finish.click();
            await dialog.getByRole("alert").filter({ hasText: sentence }).waitFor();
            assert.equal(await field.inputValue(), text, "the typed code stays");
          }
          assert.deepEqual(
            (await hostsList(page)).map((h) => h.ref),
            ["local"],
            "nothing paired",
          );
          assert.equal(pair(other.root, "list").out.includes("host "), false);
        },
      });
      const { dialog } = added;

      // The code and this computer's fingerprint: the other host printed the same fingerprint for it.
      assert.match(added.code, /^lemonc1[0-9a-f]{84}$/);
      assert.match(added.clientFingerprint, FINGERPRINT);
      assert.equal(
        added.added.fingerprint,
        added.clientFingerprint,
        "the host shows the same fingerprint",
      );
      assert.equal(
        fingerprintOf(identity(box.host)),
        added.clientFingerprint,
        "it is this computer's key",
      );
      assert.equal(added.added.role, "client");
      assert.equal(added.added.label, "Studio");

      // After Finish: the host's fingerprint in the window is the one of the other root.
      const text = (await added.result.innerText()).replace(/\s+/g, " ");
      assert.match(text, /^Studio is paired and connecting\. /);
      assert.match(
        text,
        /Compare this fingerprint with the one the host printed\. If they differ, choose Remove host\./,
      );
      const shown = /([0-9A-F]{4}(?:-[0-9A-F]{4}){3})/.exec(text)[1];
      const own = fingerprintOfRoot(other.root);
      assert.equal(shown, own, "the window shows the fingerprint of the other root");
      const list = pair(other.root, "list");
      assert.equal(list.code, 0);
      assert.equal(
        /^self (\S+)/m.exec(list.out)[1],
        shown,
        "pair list on the other host says the same",
      );
      assert.match(
        list.out,
        new RegExp("^client Studio c-[0-9a-f]{16} " + LOOPBACK + ":" + added.port + "$", "m"),
      );
      assert.equal(await dialog.getByRole("button", { name: "Remove host" }).isEnabled(), true);
      await dialog.getByRole("button", { name: "Done" }).click();
      await dialog.waitFor({ state: "detached" });

      // The host is listed: connecting first, then connected. Every state is a word of the document.
      const first = await view(page, "Studio");
      assert.ok(["connecting", "connected"].includes(first.state));
      assert.equal(first.local, false);
      assert.equal(first.fingerprint, own);
      assert.equal(first.ref, "h-" + own.replaceAll("-", "").toLowerCase());
      const rows = await hostMenuRows(page);
      assert.equal(rows.length, 3);
      assert.equal(rows[0], local + " Connected , current host");
      assert.match(rows[1], /^Studio (Connecting|Connected)$/);
      assert.equal(rows[2], "Add host…");
      const connected = await waitFor(
        async () => {
          const v = await view(page, "Studio");
          return v.state === "connected" ? v : null;
        },
        "Studio to be connected",
        40000,
      );
      assert.equal(connected.detail, "Connected.");
      assert.equal(connected.reason, null);
      assert.equal(connected.protocol, 1);
      assert.ok(connected.methods.includes("run.start") && !connected.methods.includes("shutdown"));
      await waitFor(
        async () => (await hostMenuRows(page))[1] === "Studio Connected",
        "the menu to say Studio Connected",
      );
      // The current host is still this computer: pairing does not switch hosts.
      assert.equal(await statusWords(page), local + " " + words.connected);

      // The other host sees this computer: one client, connected, with the fingerprint of the window.
      await waitFor(
        () => clientLine(otherStatus(other))?.state === "connected",
        "status: connected",
      );
      const line = clientLine(otherStatus(other));
      assert.equal(line.label, "Studio");
      const links = (await other.rpc("host.status")).links;
      assert.equal(links.length, 1);
      assert.equal(links[0].fingerprint, added.clientFingerprint);
      assert.equal(links[0].state, "connected");
      assert.equal(links[0].peer, line.ref);
    });
  },
);

test(
  "2. work on the other host: its projects are listed, a project made from a template exists there and not on this computer, an edit grows its revision there",
  { timeout },
  async () => {
    await withHosts(async (s, { other }) => {
      const { page } = s;
      // A project that only the other computer has, made on that computer itself.
      const seeded = (
        await other.rpc("project.create", { template: "frame-lab", name: "Studio seed", goal: "" })
      ).blueprint.id;
      // And one only this computer has, made in the window.
      const mine = await createNamed(page, { name: "Desk notes" });
      assert.deepEqual(await listedProjects(page), ["Desk notes"]);
      await pairAndConnect(s, other, { label: "Studio" });
      assert.deepEqual(
        await listedProjects(page),
        ["Desk notes"],
        "pairing does not change the list",
      );

      // Select the host: the project list is that host's.
      await selectHost(page, "Studio");
      await waitStatus(page, "Studio", "connected");
      await waitFor(
        async () => (await listedProjects(page)).join() === "Studio seed",
        "the list of Studio",
      );
      assert.equal((await view(page, "Studio")).ref, (await result(page, "hosts.list")).current);

      // Create from a template in the window: it exists on the other host and not on this one.
      const made = await createNamed(page, { name: "Studio notes" });
      assert.deepEqual((await listedProjects(page)).sort(), ["Studio notes", "Studio seed"]);
      const there = (await other.rpc("project.list")).projects;
      assert.deepEqual(there.map((p) => p.name).sort(), ["Studio notes", "Studio seed"]);
      assert.ok(there.some((p) => p.id === made) && there.some((p) => p.id === seeded));
      const here = (await result(page, "project.list", {}, { host: "local" })).projects;
      assert.deepEqual(
        here.map((p) => p.name),
        ["Desk notes"],
        "this computer's host has not got it",
      );
      assert.ok(here.every((p) => p.id !== made && p.id !== seeded));

      // The command field and the list say which host owns the project (docs/remote.md, section 5).
      assert.equal(
        (await commandField(page).innerText()).replace(/\s+/g, " ").trim(),
        "Studio notes / Studio",
      );
      const side = await page.getByRole("complementary", { name: "Project" }).innerText();
      assert.ok(
        side.includes("Studio\n") || /(^|\n)Studio(\n|$)/.test(side),
        "the list is grouped under Studio",
      );

      // Edit it with the Inspector: the revision grows on the other host, and only there.
      const before = (await other.rpc("project.open", { project: made })).blueprint.revision;
      const localBefore = (await result(page, "project.open", { project: mine }, { host: "local" }))
        .blueprint.revision;
      await rename(page, "PairResolver", "PairResolver on Studio");
      await waitFor(
        async () =>
          (await other.rpc("project.open", { project: made })).blueprint.revision === before + 1,
        "the revision to grow on the other host",
      );
      const after = await other.rpc("project.open", { project: made });
      assert.ok(after.blueprint.nodes.some((n) => n.title === "PairResolver on Studio"));
      const changes = (await other.rpc("project.history", { project: made, limit: 50 })).changes;
      assert.equal(changes.length, 1, "one change in the history of the other host");
      assert.equal(
        (await result(page, "project.open", { project: mine }, { host: "local" })).blueprint
          .revision,
        localBefore,
        "this computer's project is untouched",
      );

      // Back and forth: each host keeps its own list.
      await selectHost(page, local);
      await waitFor(
        async () => (await listedProjects(page)).join() === "Desk notes",
        "the list of this computer",
      );
      await selectHost(page, "Studio");
      await waitFor(
        async () => (await listedProjects(page)).sort().join() === "Studio notes,Studio seed",
        "the list of Studio again",
      );
    });
  },
);

test(
  "3. dispatch on the other host: the destination names it, nothing is sent before Confirm, the workers are children of the other host and nothing ran here",
  { timeout },
  async () => {
    await withHosts(
      async (s, { other, box }) => {
        const { page } = s;
        const pairing = await pairAndConnect(s, other, { label: "Studio" });
        await selectHost(page, "Studio");
        const project = await createNamed(page, { name: "Studio run" });
        const fingerprint = pairing.view.fingerprint;

        const step = await dispatchOnStudio(s, other, { project });
        const { dialog, group } = step;
        // The destination confirmation names the other host by its label and fingerprint.
        assert.match(
          step.text,
          new RegExp("^Send this run to Studio \\(" + fingerprint + "\\) using local\\?"),
        );
        assert.match(step.text, /No destination was confirmed for this project before\./);
        const rows = await group
          .getByRole("list", { name: "Destination" })
          .getByRole("listitem")
          .allInnerTexts();
        assert.equal(rows[0].replace(/\s+/g, " ").trim(), "Host " + fingerprint + " Changed");
        assert.equal(rows[1].replace(/\s+/g, " ").trim(), "local New");
        const packet = await dialog
          .getByRole("region", { name: "Implementation packet" })
          .innerText();
        assert.match(packet, new RegExp("Destination\\s+Studio \\(" + fingerprint + "\\)"));
        assert.deepEqual(await hexKeysOnScreen(page), [], "no 64-digit key is shown anywhere");
        assert.equal(
          (await result(page, "hosts.destination", { project })).confirmed,
          null,
          "nothing is stored before Confirm",
        );

        // Cancel sends nothing, and asks again.
        await group.getByRole("button", { name: "Cancel" }).click();
        assert.equal(await group.count(), 0);
        assert.deepEqual(
          (await other.rpc("run.list", { project })).runs,
          [],
          "Cancel sent nothing",
        );
        await dialog.getByRole("button", { name: "Start" }).click();
        await group.waitFor();
        assert.deepEqual(
          (await other.rpc("run.list", { project })).runs,
          [],
          "still nothing before Confirm",
        );

        await confirmDestination(step);
        await showSessions(page);
        const run = await waitFor(async () => {
          const { runs } = await other.rpc("run.list", { project });
          return runs[0]?.id;
        }, "the run on the other host");
        assert.deepEqual((await result(page, "hosts.destination", { project })).confirmed, {
          host: fingerprint,
          targets: ["local"],
        });

        // The worker processes are children of the other host's process, and nothing ran here.
        await panelStateIs(page, "Running");
        let view_ = await hostRun(other, project, run);
        const pids = await waitFor(async () => {
          view_ = await hostRun(other, project, run);
          const running = view_.attempts.filter((a) => a.role !== "verification" && a.pid);
          return running.length === 2 ? running.map((a) => a.pid) : null;
        }, "two workers with process IDs");
        const table = processTable();
        for (const pid of pids) {
          const found = table.find((p) => p.pid === pid);
          assert.ok(found, "worker " + pid + " runs");
          assert.equal(found.ppid, other.pid, "worker " + pid + " is a child of the other host");
          assert.ok(found.line.includes("stand-in"));
        }
        const app = table.filter(
          (p) =>
            p.line.toLowerCase().includes(box.host.toLowerCase()) && p.line.includes(" serve "),
        );
        assert.equal(app.length, 1, "this computer's host runs");
        assert.deepEqual(
          table.filter((p) => p.ppid === app[0].pid && p.line.includes("stand-in")),
          [],
          "this computer's host has no worker",
        );
        assert.equal((await result(page, "host.status", {}, { host: "local" })).activeRuns, 0);
        assert.deepEqual((await result(page, "project.list", {}, { host: "local" })).projects, []);
        assert.equal(
          (await result(page, "host.status")).activeRuns,
          1,
          "the other host has the active run",
        );

        // The panel shows what the other host says, and the run ends verified there.
        await panelStateIs(page, "Verified");
        assert.equal((await hostRun(other, project, run)).run.state, "verified");
        // Every Sessions row names its host by its label.
        assert.match(await selectedRun(page).innerText(), /Host\s*\nStudio\b/);
        const rowsOfAttempts = await attemptRows(page);
        assert.deepEqual(
          rowsOfAttempts
            .slice(0, 2)
            .map((r) => Number(r.pid))
            .sort(),
          [...pids].sort(),
        );
        assert.equal(runLines(otherStatus(other))[0].state, "verified");
        // Verified is not applied.
        assert.equal((await other.rpc("project.open", { project })).blueprint.revision, 1);
      },
      { hold: 9000 },
    );
  },
);

test(
  "4. close the app while the workers run and come back: the other host goes on, the app connects again by itself, shows every event once, marks the missed ones, and approve applies once",
  { timeout },
  async () => {
    await withHosts(
      async (s0, { other, box, reopen }) => {
        let s = s0;
        let { page } = s;
        const pairing = await pairAndConnect(s, other, { label: "Studio" });
        await selectHost(page, "Studio");
        const project = await createNamed(page, { name: "Studio away" });
        const startRevision = (await other.rpc("project.open", { project })).blueprint.revision;
        await confirmDestination(await dispatchOnStudio(s, other, { project }));
        await showSessions(page);
        const run = await waitFor(
          async () => (await other.rpc("run.list", { project })).runs[0]?.id,
          "the run",
        );

        // The person watches the Activity panel: the first events are on screen and counted as seen.
        await bottomTab(page, "Activity");
        await waitFor(
          async () => (await eventLines(page)).length >= 5,
          "the first five events on screen",
        );
        const hostRef = (await view(page, "Studio")).ref;
        const seen = await waitFor(async () => {
          const { seq } = await result(page, "hosts.seen", { host: hostRef, run });
          return seq >= 5 ? seq : 0;
        }, "the app to report the events as seen");
        assert.equal(seen, 5, "the user saw the five events before the workers ended");
        assert.equal((await hostRun(other, project, run)).run.state, "running");
        const workers = standInsOf(other.pid);
        assert.equal(workers.length, 2, "two workers run under the other host");

        // Close the app while the workers run. The other host goes on.
        await s.close();
        const away = await waitOtherRun(other, "running", 20000);
        assert.equal(
          clientLine(away).state,
          "away",
          "the other host sees the client away: " + away,
        );
        assert.ok(runLines(away)[0].seq >= 5);
        assert.deepEqual(
          standInsOf(other.pid)
            .map((p) => p.pid)
            .sort(),
          workers.map((p) => p.pid).sort(),
          "the workers still run, children of the other host",
        );
        assert.equal(linkChildren(box).length, 0, "the app left no child behind");
        const verified = await waitOtherRun(other, "verified", 40000);
        assert.equal(clientLine(verified).state, "away", "still away when the run is verified");

        // Start the app on the same data folder: it connects again by itself.
        s = await reopen({ ready: false });
        page = s.page;
        assert.equal(s.safe, true);
        const states = new Set();
        await waitFor(
          async () => {
            const text = await statusWords(page);
            states.add(text);
            return text === "Studio Connected";
          },
          "the app to connect to Studio again by itself",
          40000,
        );
        assert.ok(
          [...states].every((t) => t.startsWith("Studio ")),
          "the current host is still Studio",
        );
        await waitFor(
          () => clientLine(otherStatus(other))?.state === "connected",
          "status: connected again",
        );

        // The run is Verified, with every event once and in order, and the missed ones marked.
        await openProject(page, "Studio away");
        await showSessions(page);
        await runRows(page).first().click();
        await panelStateIs(page, "Verified");
        await bottomTab(page, "Activity");
        const truth = await hostEvents(other, project, run);
        await waitFor(
          async () => (await eventLines(page)).length === truth.length,
          "every event on screen",
        );
        const lines = await eventLines(page);
        assert.deepEqual(
          lines.map((l) => l.seq),
          truth.map((e) => e.seq),
          "every event once, in order, no gap",
        );
        assert.deepEqual(
          lines.map((l) => l.kind),
          truth.map((e) => e.event.kind),
        );
        assert.deepEqual(
          lines.map((l) => l.away),
          truth.map((e) => e.seq > seen),
          "the events after the last one the user saw are marked While you were away",
        );
        assert.equal(lines.filter((l) => l.away).length, truth.length - seen);
        await delay(5000);
        assert.deepEqual(
          (await eventLines(page)).map((l) => l.seq),
          truth.map((e) => e.seq),
          "polling adds nothing twice",
        );
        await waitFor(
          async () =>
            (await result(page, "hosts.seen", { host: hostRef, run })).seq === truth.length,
          "the app to report the new events as seen",
        );

        // Approve: the other host applies it exactly once.
        assert.equal(
          (await other.rpc("project.open", { project })).blueprint.revision,
          startRevision,
        );
        await showSessions(page);
        await runButton(page, "Approve").click();
        await panelStateIs(page, "Approved");
        const done = await other.rpc("project.open", { project });
        assert.equal(done.blueprint.revision, startRevision + 1, "revision plus one");
        const changes = (await other.rpc("project.history", { project, limit: 50 })).changes;
        assert.equal(changes.length, 1, "one change on the other host");
        const after = await hostEvents(other, project, run);
        assert.equal(
          after.filter((e) => e.event.kind === "run.state" && e.event.to === "approved").length,
          1,
          "approved once",
        );
        assert.equal((await hostRun(other, project, run)).run.state, "approved");
        assert.equal(pairing.view.local, false);
        await delay(2500);
        assert.equal(
          (await other.rpc("project.open", { project })).blueprint.revision,
          startRevision + 1,
          "still once",
        );
      },
      { hold: 14000 },
    );
  },
);

test(
  "5. lose the host while workers run: the window says lost and refuses calls as away, the host comes back, the run is Interrupted, nothing restarts until Retry, then Verified",
  { timeout },
  async () => {
    await withHosts(
      async (s, { other, box }) => {
        const { page } = s;
        await pairAndConnect(s, other, { label: "Studio" });
        await selectHost(page, "Studio");
        const project = await createNamed(page, { name: "Studio lost" });
        await confirmDestination(await dispatchOnStudio(s, other, { project }));
        await showSessions(page);
        const run = await waitFor(
          async () => (await other.rpc("run.list", { project })).runs[0]?.id,
          "the run",
        );
        const workers = await waitFor(() => {
          const found = standInsOf(other.pid);
          return found.length === 2 ? found.map((p) => p.pid) : null;
        }, "two workers under the other host");
        assert.equal((await hostRun(other, project, run)).run.state, "running");

        // Kill the other host's process while its workers run.
        await other.kill();
        await waitStatus(page, "Studio", "lost", 30000);
        const banner = hostMessages(page).getByRole("status");
        await banner.waitFor();
        assert.match(
          (await banner.innerText()).trim(),
          /^Studio is not connected\. Showing what was loaded at \d\d:\d\d:\d\d\. Changes are disabled\.$/,
        );
        assert.equal((await view(page, "Studio")).state, "lost");
        await waitFor(
          () => workers.every((pid) => !alive(pid)),
          "the workers to end with their host",
          15000,
        );

        // A call is refused as away, at once, and the window says so.
        const began = Date.now();
        const read = await call(page, "project.list", {});
        assert.ok(Date.now() - began < 2000, "refused at once");
        assert.equal(read.ok, false);
        assert.equal(read.error.kind, "away");
        assert.equal(read.error.data.state, "lost");
        assert.equal(read.error.data.host, (await view(page, "Studio")).ref);
        // The same refusal reaches the person: the Refresh button says the host is not connected.
        await page.getByRole("button", { name: "Refresh projects" }).click();
        await page.getByText("The host is not connected.").first().waitFor();
        // A write is refused the same way. Nothing is queued: it never reaches the host later.
        const write = await call(page, "project.create", {
          template: "frame-lab",
          name: "Queued while away",
          goal: "",
        });
        assert.equal(write.ok, false);
        assert.equal(write.error.kind, "away");
        await page.getByRole("menuitem", { name: "Run", exact: true }).click();
        const dispatch = page.getByRole("menuitem", { name: "Dispatch Run", exact: true });
        assert.equal(await dispatch.getAttribute("aria-disabled"), "true");
        assert.match(
          (await dispatch.getAttribute("title")) ?? "",
          /^Studio is not connected\. Showing what was loaded at \d\d:\d\d:\d\d\. Changes are disabled\.$/,
        );
        await page.keyboard.press("Escape");
        for (const name of ["Pause", "Cancel"]) {
          const button = runButton(page, name);
          assert.equal(
            await button.isDisabled(),
            true,
            name + " is disabled while the host is away",
          );
          assert.match((await button.getAttribute("title")) ?? "", /^Studio is not connected\./);
        }
        const button = page
          .getByRole("complementary", { name: "Project" })
          .getByRole("button", { name: "New Project" });
        assert.equal(await button.isDisabled(), true, "New Project is a write control");
        const reason = await button.getAttribute("title");
        assert.match(reason ?? "", /^Studio is not connected\./);
        assert.equal(await button.getAttribute("aria-description"), reason);
        // It stays a stop of the keyboard, with the same reason, and neither a click nor Ctrl+N opens it.
        await button.focus();
        assert.equal(await button.evaluate((el) => el === document.activeElement), true);
        await button.click({ force: true });
        await page.keyboard.press("Control+n");
        await delay(300);
        assert.equal(await page.getByRole("dialog", { name: "New Project" }).count(), 0);
        await page.getByRole("menuitem", { name: "File", exact: true }).click();
        const item = page.getByRole("menuitem", { name: /^New Project/ });
        assert.equal(await item.getAttribute("aria-disabled"), "true");
        assert.equal(await item.getAttribute("title"), reason);
        await page.keyboard.press("Escape");

        // Connect has nothing to start for a lost host (docs/remote.md section 4: the manager dials
        // again by itself). The menu offers Disconnect, Retry is off with its reason, and the command
        // is off with the reason that says so. Nothing is left that does nothing and says nothing.
        await hostItem(page, "Studio", "Disconnect");
        assert.equal(await page.getByRole("menuitem", { name: "Connect", exact: true }).count(), 0);
        assert.equal(
          await page
            .getByRole("menuitem", { name: "Disconnect", exact: true })
            .getAttribute("aria-disabled"),
          null,
        );
        const retry = page.getByRole("menuitem", { name: "Retry", exact: true });
        assert.equal(await retry.getAttribute("aria-disabled"), "true");
        assert.match((await retry.getAttribute("title")) ?? "", /LEMON retries a lost connection/);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await commandField(page).click();
        await page.getByRole("combobox", { name: /Find a command/ }).fill("Connect Host");
        const connect = page.getByRole("option", { name: "Connect Host", exact: true });
        assert.equal(await connect.getAttribute("aria-disabled"), "true");
        assert.equal(
          await connect.getAttribute("title"),
          "Studio lost its connection. LEMON connects again by itself.",
        );
        await page.keyboard.press("Escape");

        // Start the other host again: the app connects again by itself.
        other.env.LEMON_STAND_IN_HOLD_MS = "3000";
        await other.start();
        await waitStatus(page, "Studio", "connected", 40000);
        assert.equal(await hostMessages(page).count(), 0, "no banner while connected");

        // The run is Interrupted with both attempts lost, as the other host says.
        const status = otherStatus(other);
        assert.equal(runLines(status)[0].state, "interrupted", status);
        const stopped = await hostRun(other, project, run);
        assert.equal(stopped.run.state, "interrupted");
        assert.deepEqual(
          stopped.attempts.filter((a) => a.role !== "verification").map((a) => a.state),
          ["lost", "lost"],
        );
        await showSessions(page);
        await runRows(page).first().click();
        await panelStateIs(page, "Interrupted");
        const rows = await attemptRows(page);
        assert.equal(
          rows.filter((r) => /Lost/.test(r.text)).length,
          2,
          "the panel shows both attempts lost",
        );
        assert.equal(
          (await other.rpc("project.list")).projects.length,
          1,
          "the refused write was not queued",
        );

        // Nothing starts again by itself: wait, then check.
        await delay(8000);
        assert.deepEqual(standInsOf(other.pid), [], "no worker process");
        const still = await hostRun(other, project, run);
        assert.equal(still.attempts.length, 2, "no new attempt");
        assert.equal(still.run.state, "interrupted");
        assert.equal((await other.rpc("host.status")).activeRuns, 0);
        assert.equal((await other.rpc("run.list", { project })).runs.length, 1, "no new run");
        assert.equal((await other.rpc("project.list")).projects.length, 1, "still no queued write");

        // Retry both tasks from the panel.
        for (const role of ["Implementation", "Regression"]) {
          await selectedRun(page)
            .getByRole("group", { name: role + " actions" })
            .getByRole("button", { name: "Retry" })
            .click();
          const dialog = page.getByRole("dialog", { name: "Retry Task" });
          await dialog.waitFor();
          await dialog.getByRole("region", { name: role + " packet" }).waitFor();
          await dialog.getByRole("button", { name: "Retry", exact: true }).click();
          await dialog.waitFor({ state: "detached" });
        }
        await panelStateIs(page, "Verified");
        const done = await hostRun(other, project, run);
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
        assert.equal(linkChildren(box).length, 1, "one child reaches the other host");
        assert.equal(runLines(otherStatus(other))[0].state, "verified");
      },
      { hold: 25000 },
    );
  },
);

test(
  "6. a changed key: the other host rotates its identity, the window shows Refused with the reason for a key and stops trying, Pair Again brings it back",
  { timeout },
  async () => {
    await withHosts(async (s, { other, box }) => {
      const { page } = s;
      const before = await pairAndConnect(s, other, { label: "Studio" });
      await selectHost(page, "Studio");
      const oldPrint = fingerprintOfRoot(other.root);
      assert.equal(before.view.fingerprint, oldPrint);

      trace("paired");
      // Stop the other host, give it a new identity, start it.
      await other.stop();
      await waitStatus(page, "Studio", "lost", 30000);
      const rotated = pairJson(other.root, "rotate");
      assert.match(rotated.fingerprint, FINGERPRINT);
      assert.notEqual(rotated.fingerprint, oldPrint);
      assert.equal(fingerprintOfRoot(other.root), rotated.fingerprint);
      await other.start();
      trace("rotated and started");

      // The window shows the host as refused, with the document's sentence, and does not retry.
      await waitStatus(page, "Studio", "refused", 60000);
      const alert = hostMessages(page).getByRole("alert");
      await alert.waitFor();
      assert.equal(
        (await alert.getByText(/did not prove/).innerText()).trim(),
        "Studio did not prove the paired key. If LEMON on Studio was reinstalled or rotated its key, pair again.",
      );
      assert.equal(await alert.getByRole("button", { name: "Pair again" }).isEnabled(), true);
      assert.equal(await alert.getByRole("button", { name: "Retry" }).isEnabled(), true);
      const refused = await view(page, "Studio");
      assert.equal(refused.reason, "key");
      assert.equal(refused.state, "refused");
      assert.equal(refused.fingerprint, oldPrint, "the window still pins the old key");
      assert.deepEqual(linkChildren(box), [], "no child while refused");
      trace("refused shown");
      await delay(9000);
      const waited = await view(page, "Studio");
      assert.equal(waited.state, "refused");
      assert.equal(waited.since, refused.since, "the state did not change while waiting");
      assert.deepEqual(linkChildren(box), [], "no new child was started by itself");
      assert.equal(await statusWords(page), "Studio " + words.refused);
      await hostMessages(page).getByRole("alert").waitFor();
      // The other host refused the handshake too: its status line for this client is not connected.
      assert.notEqual(clientLine(otherStatus(other))?.state, "connected");

      trace("waited");
      // Retry from the host menu connects again at once: a new child listens for the other host.
      const retry = await hostItem(page, "Studio", "Retry");
      assert.equal(
        await retry.getAttribute("aria-disabled"),
        null,
        "Retry is offered for a refused host",
      );
      await retry.click();
      const retrying = await waitFor(
        async () => {
          const v = await view(page, "Studio");
          return v.since !== refused.since ? v : null;
        },
        "the retry to start",
        20000,
      );
      assert.equal(retrying.state, "connecting");
      assert.equal(linkChildren(box).length, 1, "Retry started one child");
      trace("retried");
      // Pair Again from the host menu, with new codes: the document's way back (section 7).
      const files = () => readdirSync(join(box.host, "hosts"));
      const printOf = (print) => print.replaceAll("-", "").toLowerCase();
      const oldFile = "h-" + printOf(oldPrint) + ".json";
      assert.deepEqual(files(), [oldFile]);
      const stillThere = async (what) => {
        assert.deepEqual(files(), [oldFile], "the old pairing stays " + what);
        assert.equal((await hostsList(page)).length, 2, "the host stays listed " + what);
        assert.equal((await view(page, "Studio")).fingerprint, oldPrint);
      };

      // Cancelled after a code was made: nothing is removed.
      await hostAction(page, "Studio", "Pair again…");
      const cancelled = page.getByRole("dialog", { name: "Pair Again" });
      await cancelled.waitFor();
      assert.equal(await cancelled.getByLabel("Name").inputValue(), "Studio", "the label is kept");
      await cancelled.getByLabel("Address").selectOption(LOOPBACK);
      await cancelled.getByRole("button", { name: "Make code" }).click();
      await cancelled.getByRole("region", { name: "Pairing code" }).waitFor();
      assert.equal(
        await cancelled.getByRole("alert").count(),
        0,
        "a code is made for a host that has a name",
      );
      await cancelled.getByRole("button", { name: "Cancel" }).click();
      await cancelled.waitFor({ state: "detached" });
      await stillThere("after Cancel");

      // A host code that does not fit: the sentence is shown, nothing is removed.
      await hostAction(page, "Studio", "Pair again…");
      const again = await pairFromWindow(s, other, {
        label: "Studio",
        again: true,
        done: false,
        rehearse: async ({ dialog, added }) => {
          const field = dialog.getByRole("textbox", { name: "Host code" });
          const typo = added.code.slice(0, -1) + (added.code.endsWith("0") ? "1" : "0");
          await field.fill(typo);
          await dialog.getByRole("button", { name: "Finish" }).click();
          await dialog
            .getByRole("alert")
            .filter({ hasText: "The pairing code has a typo. Copy it again." })
            .waitFor();
          assert.equal(await field.inputValue(), typo, "the typed code stays");
          await stillThere("after a refused code");
        },
      });
      const text = (await again.result.innerText()).replace(/\s+/g, " ");
      assert.match(text, /^Studio is paired and /);
      assert.equal(/([0-9A-F]{4}(?:-[0-9A-F]{4}){3})/.exec(text)[1], rotated.fingerprint);
      await again.dialog.getByRole("button", { name: "Done" }).click();
      await again.dialog.waitFor({ state: "detached" });
      trace("paired again");
      const back = await waitFor(
        async () => {
          const v = await view(page, "Studio");
          return v?.state === "connected" ? v : null;
        },
        "Studio to be connected again",
        60000,
      );
      assert.equal(back.fingerprint, rotated.fingerprint);
      assert.equal(back.label, "Studio", "Pair Again keeps the label");
      assert.equal(
        (await result(page, "hosts.list")).current,
        back.ref,
        "the renewed host is still the current host",
      );
      await waitStatus(page, "Studio", "connected");
      assert.deepEqual(
        files(),
        ["h-" + printOf(rotated.fingerprint) + ".json"],
        "the old pairing is replaced",
      );
      assert.equal((await hostsList(page)).length, 2);
      assert.equal(
        (await hostMessages(page).count()) > 0 && (await statusWords(page)).startsWith("Studio"),
        false,
      );
      await waitFor(
        () => clientLine(otherStatus(other))?.state === "connected",
        "status: connected",
      );
      assert.equal(
        pair(other.root, "list").out.match(/^client /gm).length,
        1,
        "one client on the other host",
      );
    });
  },
);

test(
  "7. back to this computer and unpair: its projects return and the remote one is gone, Remove takes the host out of the list and of its folder and the app keeps no child",
  { timeout },
  async () => {
    await withHosts(async (s, { other, box }) => {
      const { page } = s;
      const mine = await createNamed(page, { name: "Desk notes" });
      await pairAndConnect(s, other, { label: "Studio" });
      await selectHost(page, "Studio");
      const theirs = await createNamed(page, { name: "Studio notes" });
      assert.deepEqual(await listedProjects(page), ["Studio notes"]);

      // Select This computer: its projects are shown again, the remote project is not.
      await selectHost(page, local);
      await waitFor(
        async () => (await listedProjects(page)).join() === "Desk notes",
        "the list of this computer",
      );
      assert.equal(await statusWords(page), local + " " + words.connected);
      assert.ok((await result(page, "project.list")).projects.every((p) => p.id !== theirs));
      assert.equal((await result(page, "project.list")).projects[0].id, mine);
      assert.equal(linkChildren(box).length, 1, "the app still keeps a child for the paired host");

      // Remove the other host from the window.
      await hostAction(page, "Studio", "Remove…");
      const dialog = page.getByRole("dialog", { name: "Remove Host" });
      await dialog.waitFor();
      assert.equal(
        (await dialog.getByText(/^Remove Studio\?/).innerText()).trim(),
        "Remove Studio? Its projects stay on that computer. You can add it again later.",
      );
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal((await hostsList(page)).length, 2, "Cancel removed nothing");
      await hostAction(page, "Studio", "Remove…");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Remove", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByText("Studio was removed from this computer.").waitFor();

      // Gone from the list and from R/hosts, and no child is left for it.
      assert.deepEqual(
        (await hostsList(page)).map((h) => h.ref),
        ["local"],
      );
      assert.deepEqual(readdirSync(join(box.host, "hosts")), []);
      await waitFor(() => linkChildren(box).length === 0, "the child of the removed host to end");
      assert.deepEqual(await hostMenuRows(page), [
        local + " Connected , current host",
        "Add host…",
      ]);
      // Its projects stay on that computer.
      assert.deepEqual(
        (await other.rpc("project.list")).projects.map((p) => p.id),
        [theirs],
      );
      assert.ok((await listedProjects(page)).join() === "Desk notes");
      await delay(6000);
      assert.deepEqual(linkChildren(box), [], "nothing tries to reach the removed host");
    });
  },
);
