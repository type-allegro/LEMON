// Item 5: intent is kept. One confirmation, a selective revert, stale writes, damaged files and a
// host killed while edits are written.
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Item,
  call,
  delay,
  hostServes,
  killOne,
  launch,
  quit,
  result,
  sha256File,
  snapshot,
  waitConnected,
  waitFor,
} from "./lib.mjs";
import { changeId, edit, profileOf, same } from "./item4.mjs";
import { bottomTab, newProject, openProject, rightTab } from "./ui.mjs";

const active = (records) => {
  const gone = new Set(records.map((r) => r.supersedes).filter(Boolean));
  return records.filter((r) => !gone.has(r.id));
};

/** The JSON file of every project in the store: id -> absolute path. */
export function projectFiles(profile) {
  const dir = join(profile.host, "store", "projects");
  const out = {};
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      const id = JSON.parse(readFileSync(path, "utf8")).id;
      if (id) out[id] = path;
    } catch {
      out["?" + name] = path;
    }
  }
  return out;
}

export async function item5(ctx) {
  const it = new Item(5, "Intent is kept");
  const profile = profileOf(ctx.box, "5");
  let run = await launch(profile);
  let page = run.page;
  try {
    // ---- confirm exactly one value in Decisions -------------------------------------------------
    await newProject(page, { template: "Frame lab sample", name: "Intent lab" });
    const project = (await result(page, "project.list")).projects.find(
      (p) => p.name === "Intent lab",
    ).id;
    const start = await result(page, "project.open", { project });
    const open = active(start.blueprint.records).filter((r) => r.kind === "assumption");
    // First as Decisions offers it: Confirm an open assumption as it stands.
    const first = open[0];
    const decisions = await rightTab(page, "Decisions");
    await decisions.getByRole("button", { name: "Confirm " + first.id, exact: true }).click();
    await decisions
      .getByRole("group", { name: "Confirm " + first.id })
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    const asIs = await Promise.race([
      waitFor(
        "the confirmation",
        async () => {
          const s = await result(page, "project.open", { project });
          return s.blueprint.revision > start.blueprint.revision ? "recorded" : null;
        },
        8000,
      ),
      decisions
        .getByRole("listitem", { name: new RegExp("^" + first.id + " ") })
        .getByRole("alert")
        .waitFor({ timeout: 8000 })
        .then(
          async () =>
            "refused: " +
            (await decisions
              .getByRole("listitem", { name: new RegExp("^" + first.id + " ") })
              .getByRole("alert")
              .innerText()),
        ),
    ]).catch((e) => "nothing: " + e.message);
    it.check(
      "Decisions, Confirm on an open assumption records it as a confirmed decision",
      asIs === "recorded",
      "recorded as Confirmed",
      { record: `${first.id} ${first.field}=${first.value}`, outcome: asIs },
    );
    if (asIs !== "recorded") {
      const again = await result(page, "project.open", { project });
      it.finding(
        "P1",
        'Decisions cannot confirm an assumption: Confirm is refused with "Proposal does not change the field."',
        {
          repro:
            'New Project, template Frame lab sample. Right panel, Decisions. On the first open assumption (A04 partition=key) press "Confirm A04", then "Confirm" in the group that opens.',
          evidence: {
            outcome: asIs,
            revisionBefore: start.blueprint.revision,
            revisionAfter: again.blueprint.revision,
          },
          effect:
            "The only action Decisions offers for an open assumption never works, so a user cannot turn an assumption into a confirmed decision without changing its value. Way around: Inspector, Set value with kind Decision (stored with source User, not Confirmed), or confirm a different value through Impact.",
        },
      );
    }
    // As it stands (docs/protocol.md, project.confirm: "The value may be the one an assumption
    // already has: then only its source changes. For any other record the proposal must change
    // the field"): one confirmed decision with the same value replaces the assumption, nothing
    // else changes, and a second Confirm of that value is refused.
    const mid = await result(page, "project.open", { project });
    const byDecisions = mid.blueprint.records.filter(
      (r) => !start.blueprint.records.some((o) => o.id === r.id),
    );
    const untouched = start.blueprint.records.every((o) =>
      same(
        o,
        mid.blueprint.records.find((r) => r.id === o.id),
      ),
    );
    // In the window: no Confirm is offered at that address any more.
    await delay(300);
    const offered = [first.id, ...byDecisions.map((r) => r.id)];
    let offeredNow = 0;
    for (const id of offered)
      offeredNow += await decisions
        .getByRole("button", { name: "Confirm " + id, exact: true })
        .count();
    // What a window that still showed the assumption would send for a second Confirm.
    const second = await call(page, "project.confirm", {
      project,
      base: mid.blueprint.revision,
      change: changeId("confirm-again"),
      proposal: {
        node: first.node,
        field: first.field,
        value: first.value,
        reason: first.reason ?? "",
      },
    });
    const afterSecond = await result(page, "project.open", { project });
    const record = byDecisions[0];
    const recordRight =
      byDecisions.length === 1 &&
      record.node === first.node &&
      record.field === first.field &&
      record.value === first.value &&
      record.kind === "decision" &&
      record.origin === "confirmed" &&
      record.supersedes === first.id &&
      untouched &&
      mid.blueprint.revision === start.blueprint.revision + 1;
    const secondRefused =
      !second.ok &&
      afterSecond.blueprint.revision === mid.blueprint.revision &&
      same(afterSecond.blueprint.records, mid.blueprint.records) &&
      offeredNow === 0;
    it.check(
      "Decisions confirms an open assumption as it stands (one confirmed decision with the same value replaces it, nothing else changes) and a second Confirm of it is refused",
      recordRight && secondRefused,
      {
        added: `1 decision/confirmed ${first.node}/${first.field}=${first.value} supersedes ${first.id}`,
        otherRecords: "identical",
        revisions: 1,
        confirmOffered: 0,
        secondConfirm: "refused, nothing stored",
      },
      {
        added: byDecisions.map(
          (r) =>
            `${r.id} ${r.kind}/${r.origin} ${r.node}/${r.field}=${r.value} supersedes ${r.supersedes}`,
        ),
        otherRecords: untouched ? "identical" : "changed",
        revisions: mid.blueprint.revision - start.blueprint.revision,
        confirmOffered: offeredNow,
        secondConfirm: second.ok
          ? "applied as " + second.result.change.id
          : second.error.kind + ": " + second.error.message,
        storedAfterSecond: afterSecond.blueprint.revision - mid.blueprint.revision,
      },
    );
    if (asIs === "recorded" && !recordRight)
      it.finding(
        "P1",
        "Confirm in Decisions does not record the assumption as it stands as one confirmed decision",
        {
          repro:
            "New Project, template Frame lab sample. Right panel, Decisions. On the first open assumption press Confirm <ID>, then Confirm. Compare the records before and after (project.open).",
          evidence: { added: byDecisions, untouched },
          effect:
            "docs/protocol.md (project.confirm) says confirming an assumption's own value appends one confirmed decision and changes only its source.",
        },
      );
    if (!secondRefused)
      it.finding(
        "P2",
        "A second Confirm of an assumption that is already confirmed is not refused",
        {
          repro:
            "After Confirm in Decisions, look for Confirm on that record, then send project.confirm with the same node, field and value on the new revision.",
          evidence: {
            confirmOffered: offeredNow,
            second: second.ok ? "applied" : second.error.kind,
            revisions: afterSecond.blueprint.revision - mid.blueprint.revision,
          },
          effect:
            "docs/protocol.md: for a record that is not an assumption the proposal must change the field. A second confirmation of the same value adds a record that changes nothing.",
        },
      );

    // Then one value through Impact: Propose another value, change it, Preview, Confirm.
    const target = open[1] ?? open[0];
    await decisions
      .getByRole("button", { name: "Propose another value for " + target.id, exact: true })
      .click();
    const impact = await bottomTab(page, "Impact");
    const form = impact.getByRole("form", { name: "Proposed correction" });
    await form.waitFor({ timeout: 10000 });
    const valueBox = form.getByRole("textbox", { name: "Value" });
    const proposedValue = target.value === "RAW" ? "JPG" : "RAW";
    await valueBox.fill(proposedValue);
    await form.getByRole("textbox", { name: "Reason" }).fill("Audit: confirm one value.");
    await impact.getByRole("button", { name: "Preview", exact: true }).click();
    await impact.getByText("Preview. Nothing has changed.").waitFor({ timeout: 10000 });
    // The records as they are just before this confirmation: the Decisions step above may have
    // added one already, and that one is not this confirmation's.
    const beforeImpact = await result(page, "project.open", { project });
    await impact.getByRole("button", { name: "Confirm this value" }).click();
    const after = await waitFor("the confirmation", async () => {
      const s = await result(page, "project.open", { project });
      return s.blueprint.revision > beforeImpact.blueprint.revision ? s : null;
    });
    const added = after.blueprint.records.filter(
      (r) => !beforeImpact.blueprint.records.some((o) => o.id === r.id),
    );
    const othersSame = beforeImpact.blueprint.records.every((o) =>
      same(
        o,
        after.blueprint.records.find((r) => r.id === o.id),
      ),
    );
    const openBefore = active(beforeImpact.blueprint.records).filter(
      (r) => r.kind === "assumption",
    );
    const stillAssumptions = openBefore
      .filter((o) => o.id !== target.id)
      .every((o) =>
        active(after.blueprint.records).some((r) => r.id === o.id && r.kind === "assumption"),
      );
    it.check(
      "confirming one assumption appends one confirmed decision at its address; every other record keeps its source",
      added.length === 1 &&
        added[0].node === target.node &&
        added[0].field === target.field &&
        added[0].value === proposedValue &&
        added[0].kind === "decision" &&
        added[0].origin === "confirmed" &&
        added[0].supersedes === target.id &&
        othersSame &&
        stillAssumptions &&
        after.blueprint.revision === beforeImpact.blueprint.revision + 1,
      {
        added: 1,
        at: `${target.node}/${target.field}=${proposedValue} decision/confirmed`,
        otherRecords: "identical to just before this confirmation",
        otherAssumptionsStillAssumptions: openBefore.length - 1,
        revisions: 1,
      },
      {
        added: added.map(
          (r) =>
            `${r.id} ${r.node}/${r.field}=${r.value} ${r.kind}/${r.origin} supersedes ${r.supersedes}`,
        ),
        othersSame,
        stillAssumptions,
        revision: after.blueprint.revision - beforeImpact.blueprint.revision,
        sinceProjectStart: after.blueprint.revision - start.blueprint.revision,
      },
    );

    // ---- three changes, revert the middle one ---------------------------------------------------
    const nodes = after.blueprint.nodes;
    const [n1, n2, n3] = [nodes[0], nodes[1], nodes[2]];
    const c1 = await edit(page, project, {
      op: "rename",
      id: n1.id,
      title: "First rename",
      detail: n1.detail,
    });
    const c2 = await edit(page, project, {
      op: "rename",
      id: n2.id,
      title: "Middle rename",
      detail: n2.detail,
    });
    const c3 = await edit(page, project, {
      op: "rename",
      id: n3.id,
      title: "Last rename",
      detail: n3.detail,
    });
    await openProject(page, "Intent lab");
    const changes = await bottomTab(page, "Changes");
    await changes
      .getByRole("button", { name: "Revert: " + c2.change.summary, exact: true })
      .first()
      .click();
    const reverted = await waitFor("the revert", async () => {
      const s = await result(page, "project.open", { project });
      return s.blueprint.revision > c3.blueprint.revision ? s : null;
    });
    const title = (s, id) => s.blueprint.nodes.find((n) => n.id === id)?.title;
    const history = (await result(page, "project.history", { project, limit: 5 })).changes;
    it.check(
      "reverting the middle of three changes undoes it alone, as a new revision marked revert",
      title(reverted, n1.id) === "First rename" &&
        title(reverted, n2.id) === n2.title &&
        title(reverted, n3.id) === "Last rename" &&
        reverted.blueprint.revision === c3.blueprint.revision + 1 &&
        history[0].via === "revert",
      { first: "First rename", middle: n2.title, last: "Last rename", via: "revert" },
      {
        first: title(reverted, n1.id),
        middle: title(reverted, n2.id),
        last: title(reverted, n3.id),
        via: history[0].via,
        revision: reverted.blueprint.revision - c3.blueprint.revision,
      },
    );
    void c1;

    // ---- a write on an old revision ------------------------------------------------------------
    const files0 = snapshot(join(profile.host, "store", "projects"));
    const history0 = (await result(page, "project.history", { project, limit: 500 })).changes
      .length;
    const stale = await call(page, "project.edit", {
      project,
      base: reverted.blueprint.revision - 2,
      change: changeId("stale"),
      instruction: false,
      edit: { op: "rename", id: n1.id, title: "Should not land", detail: "" },
    });
    const files1 = snapshot(join(profile.host, "store", "projects"));
    const now = await result(page, "project.open", { project });
    const history1 = (await result(page, "project.history", { project, limit: 500 })).changes
      .length;
    it.check(
      "a write on an old revision is refused as stale and leaves nothing",
      !stale.ok &&
        stale.error.kind === "stale" &&
        now.blueprint.revision === reverted.blueprint.revision &&
        history1 === history0 &&
        same(files0, files1),
      { kind: "stale", revision: reverted.blueprint.revision, history: history0, files: "same" },
      {
        kind: stale.ok ? "applied" : stale.error.kind,
        message: stale.ok ? "" : stale.error.message,
        revision: now.blueprint.revision,
        history: history1,
        files: same(files0, files1) ? "same" : "changed",
      },
    );

    // ---- damaged project files, with the app closed --------------------------------------------
    const made = {};
    for (const name of ["Cut in half", "Garbage", "Deleted file", "Healthy"]) {
      const s = await result(page, "project.create", { template: "frame-lab", name, goal: "" });
      made[name] = s.blueprint.id;
    }
    await quit(run);
    const files = projectFiles(profile);
    const half = files[made["Cut in half"]];
    const bytes = readFileSync(half);
    writeFileSync(half, bytes.subarray(0, Math.floor(bytes.length / 2)));
    writeFileSync(files[made.Garbage], randomBytes(4096));
    rmSync(files[made["Deleted file"]]);
    const damaged0 = {
      half: sha256File(half),
      garbage: sha256File(files[made.Garbage]),
      folder: snapshot(join(profile.host, "store", "projects")),
    };
    run = await launch(profile);
    page = run.page;
    const listed = (await result(page, "project.list")).projects;
    const row = (id) => listed.find((p) => p.id === id);
    const opened = {};
    for (const [name, id] of Object.entries(made)) {
      const reply = await call(page, "project.open", { project: id });
      opened[name] = reply.ok ? "opened" : reply.error.kind + ": " + reply.error.message;
    }
    // A write to a damaged project, as the window would send it.
    const write = await call(page, "project.edit", {
      project: made["Cut in half"],
      base: 1,
      change: changeId("damaged"),
      instruction: false,
      edit: { op: "project", name: "Overwritten", goal: "" },
    });
    const sidebarRow = page
      .getByRole("list", { name: "Projects" })
      .getByRole("button", { name: /Cut in half/ });
    const rowText = await sidebarRow.innerText().catch(() => "");
    const rowDisabled = await sidebarRow.isDisabled().catch(() => null);
    const healthyEdit = await edit(page, made.Healthy, {
      op: "project",
      name: "Healthy",
      goal: "Still writable.",
    }).then(
      () => "written",
      (e) => e.message,
    );
    const damaged1 = {
      half: sha256File(half),
      garbage: sha256File(files[made.Garbage]),
      folder: snapshot(join(profile.host, "store", "projects")),
    };
    const pathFree = listed.every((p) => !p.problem || !/[\\/]|[A-Z]:/.test(p.problem));
    it.check(
      "a cut and a garbage project are listed as damaged, refused, left byte for byte; others work",
      !!row(made["Cut in half"])?.problem &&
        !!row(made.Garbage)?.problem &&
        row(made.Healthy)?.problem === null &&
        opened["Cut in half"].startsWith("damaged") &&
        opened.Garbage.startsWith("damaged") &&
        opened.Healthy === "opened" &&
        !write.ok &&
        damaged0.half === damaged1.half &&
        damaged0.garbage === damaged1.garbage &&
        healthyEdit === "written" &&
        rowDisabled === true &&
        pathFree,
      "damaged x2 (path-free), refused, same bytes, Healthy writable, sidebar row disabled",
      {
        problems: Object.fromEntries(
          Object.entries(made).map(([n, id]) => [
            n,
            row(id)?.problem ?? (row(id) ? null : "not listed"),
          ]),
        ),
        opened,
        write: write.ok ? "applied" : write.error.kind,
        sameBytes: damaged0.half === damaged1.half && damaged0.garbage === damaged1.garbage,
        sidebar: { text: rowText.replace(/\s+/g, " "), disabled: rowDisabled },
        healthyEdit,
      },
    );
    const del = row(made["Deleted file"]);
    it.check(
      "a project whose file was deleted is listed as damaged and refused, not silently dropped or recreated",
      !!del?.problem && opened["Deleted file"].startsWith("damaged"),
      "listed with a problem, open refused as damaged",
      { listed: del ?? "not listed", open: opened["Deleted file"] },
    );
    if (!(del?.problem && opened["Deleted file"].startsWith("damaged")))
      it.finding("P2", "A project whose file was deleted is not reported as damaged", {
        repro:
          "Create a project, quit LEMON, delete its JSON file under host\\store\\projects, start LEMON, look at the project list and open it.",
        evidence: { listed: del ?? "not listed", open: opened["Deleted file"] },
        effect:
          "The user is not told that a project was lost. INSTALL.md's recovery step (restore from a backup) is never prompted.",
      });
    void damaged1.folder;

    // ---- kill the host while edits are written -------------------------------------------------
    for (let round = 1; round <= 2; round++) {
      const victim = (
        await result(page, "project.create", {
          template: "blank",
          name: "Kill round " + round,
          goal: "x",
        })
      ).blueprint.id;
      // The page writes edits one after the other and records what the host acknowledged.
      const writing = page.evaluate(
        async ([project, tag]) => {
          const acked = [];
          const failed = [];
          let base = (await window.lemon.call("project.open", { project })).result.blueprint
            .revision;
          for (let i = 0; i < 400 && failed.length < 25; i++) {
            const change = tag + "-" + i;
            const reply = await window.lemon.call("project.edit", {
              project,
              base,
              change,
              instruction: false,
              edit: { op: "project", name: "Kill round", goal: "edit " + i },
            });
            if (reply.ok) {
              acked.push({ change, revision: reply.result.blueprint.revision, goal: "edit " + i });
              base = reply.result.blueprint.revision;
            } else {
              failed.push(reply.error.kind + ": " + reply.error.message);
              await new Promise((r) => setTimeout(r, 200));
              const again = await window.lemon.call("project.open", { project });
              if (again.ok) base = again.result.blueprint.revision;
            }
          }
          return { acked, failed };
        },
        [victim, "kill" + round],
      );
      await delay(700);
      const [host] = hostServes(ctx.box);
      if (host) killOne(host.pid);
      const done = await writing;
      await waitConnected(page, 30000).catch(() => {});
      const state = await waitFor(
        "the host to answer again",
        async () => {
          const r = await call(page, "project.open", { project: victim });
          return r.ok ? r.result : null;
        },
        30000,
      ).catch(() => null);
      const historyIds = state
        ? new Set(
            (await result(page, "project.history", { project: victim, limit: 500 })).changes.map(
              (c) => c.id,
            ),
          )
        : new Set();
      const lastAck = done.acked.at(-1);
      const lost = done.acked.filter((a) => !historyIds.has(a.change));
      const exported = state ? await call(page, "project.export", { project: victim }) : null;
      const whole = exported?.ok && JSON.parse(exported.result.json).id === victim;
      it.check(
        "round " +
          round +
          ": killing the host while edits are written loses nothing acknowledged and leaves the project whole",
        !!host &&
          !!state &&
          lost.length === 0 &&
          state.blueprint.revision >= (lastAck?.revision ?? 0) &&
          whole &&
          done.acked.length > 0,
        { lost: 0, revision: ">= " + (lastAck?.revision ?? "?"), whole: true },
        {
          hostKilled: !!host,
          acknowledged: done.acked.length,
          failures: done.failed.length,
          firstFailure: done.failed[0] ?? null,
          lost: lost.slice(0, 3),
          revision: state?.blueprint.revision ?? null,
          lastAcknowledged: lastAck?.revision ?? null,
          whole,
          listedProblem:
            (await result(page, "project.list")).projects.find((p) => p.id === victim)?.problem ??
            null,
        },
      );
    }
  } finally {
    await quit(run);
  }
  return it.settle();
}
