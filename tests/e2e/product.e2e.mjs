// The product flows in the real window with the real host. A person's keyboard and pointer drive
// the window, found by role and accessible name. The host is asked through window.lemon.call only
// to read what it stored, never to make a change (tests 6 and 7 make writes on purpose).
import assert from "node:assert/strict";
import test from "node:test";
import {
  activeRecord,
  addItem,
  bottomTab,
  card,
  chord,
  addField,
  call,
  correct,
  instruct,
  setField,
  createProject,
  drag,
  expectNumbers,
  exported,
  fold,
  frameLab,
  history,
  inspector,
  nodeOfKind,
  numbers,
  onlyProject,
  rename,
  result,
  select,
  showsRevision,
  state,
  waitFor,
  withProduct,
} from "./product/ui.mjs";
import { buildDepot, depot } from "./product/depot.mjs";

const timeout = 60000;
const before = numbers(frameLab.before);
const after = numbers(frameLab.after);

/** Everything about a blueprint except its revision and records. */
const shape = (blueprint) => {
  const { revision, records, ...rest } = blueprint;
  return rest;
};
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

test(
  "1. correct the sample: suggest, preview changes nothing, confirm, undo, redo",
  { timeout },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await createProject(page, { template: "Frame lab sample" });
      const start = await state(page, project);
      const labels = start.blueprint.labels;
      await expectNumbers(page, labels, before, "the numbers of the before block");

      // Suggest and preview. Nothing is written.
      await bottomTab(page, "Impact");
      const revision = start.blueprint.revision;
      const stored = await exported(page, project);
      await page.getByRole("button", { name: "Suggest a correction" }).click();
      const form = page.getByRole("form", { name: "Proposed correction" });
      await form.waitFor();
      const proposal = {
        node: nodeOfKind(start.blueprint, "resolver")[0].id,
        field: "partition",
        value: await form.getByLabel("Value").inputValue(),
      };
      assert.notEqual(proposal.value, "");
      await page.getByRole("button", { name: "Preview", exact: true }).click();
      const preview = page.getByRole("region", { name: "Preview" });
      await preview.getByText("Preview. Nothing has changed.").waitFor();
      assert.equal(await exported(page, project), stored, "the preview left the stored JSON alone");
      assert.equal((await state(page, project)).blueprint.revision, revision);
      await expectNumbers(page, labels, before, "the before numbers while only previewing");
      // The two sides of the preview carry the numbers of the sample's two blocks.
      for (const [side, block] of [
        ["Before", before],
        ["After", after],
      ]) {
        const text = await preview.getByRole("region", { name: side, exact: true }).innerText();
        const words = text.replace(/\s+/g, " ");
        assert.match(words, new RegExp("Collisions " + block.collisions + "\\b"), side);
        assert.match(
          words,
          new RegExp("Checks passed " + block.passed + " of " + block.total),
          side,
        );
      }

      // Confirm: the numbers of the after block, and only the confirmed address changed.
      await page.getByRole("button", { name: "Confirm this value" }).click();
      await expectNumbers(page, labels, after, "the numbers of the after block");
      const confirmed = await state(page, project);
      assert.equal(confirmed.blueprint.revision, revision + 1);
      assert.deepEqual(
        shape(confirmed.blueprint),
        shape(start.blueprint),
        "originals and the rest are unchanged",
      );
      assert.equal(confirmed.blueprint.items.length, frameLab.inputs.length);
      const was = new Map(start.blueprint.records.map((r) => [r.id, meaning(r)]));
      const added = [];
      for (const record of confirmed.blueprint.records) {
        if (was.has(record.id))
          assert.deepEqual(meaning(record), was.get(record.id), "record " + record.id);
        else added.push(record);
      }
      assert.equal(confirmed.blueprint.records.length, start.blueprint.records.length + 1);
      assert.equal(added.length, 1);
      assert.equal(added[0].node, proposal.node);
      assert.equal(added[0].field, proposal.field);
      assert.equal(added[0].value, proposal.value);
      assert.equal(added[0].origin, "confirmed");
      assert.equal(added[0].kind, "decision");
      assert.equal(
        activeRecord(confirmed.blueprint, proposal.node, proposal.field).id,
        added[0].id,
      );

      // Undo (Ctrl+Z) brings the before numbers, redo (Ctrl+Shift+Z) the after numbers.
      await chord(page, "Control+Z");
      await expectNumbers(page, labels, before, "the before numbers after undo");
      const undone = await state(page, project);
      assert.equal(undone.blueprint.revision, revision + 2, "undo is a new revision");
      assert.equal(activeRecord(undone.blueprint, proposal.node, proposal.field)?.origin, "agent");
      await chord(page, "Control+Shift+Z");
      await expectNumbers(page, labels, after, "the after numbers after redo");
      const redone = await state(page, project);
      assert.equal(redone.blueprint.revision, revision + 3, "redo is a new revision");
      assert.equal(
        activeRecord(redone.blueprint, proposal.node, proposal.field).origin,
        "confirmed",
      );
      assert.deepEqual(
        (await history(page, project)).map((c) => c.via),
        ["revert", "revert", "confirm"],
      );
    });
  },
);

test(
  "2. order does not matter: rename, move, fold and swap the files, then the same numbers",
  { timeout },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await createProject(page, { template: "Frame lab sample" });
      const start = await state(page, project);
      const labels = start.blueprint.labels;
      await expectNumbers(page, labels, before, "the before numbers on the untouched sample");

      // Rename every node.
      const names = ["Left Reader", "Right Reader", "Pair Maker", "Contact Sheet", "Merge Watch"];
      const kinds = new Map(
        start.blueprint.nodes.map((n, i) => [n.id, { kind: n.kind, old: n.title, now: names[i] }]),
      );
      assert.equal(start.blueprint.nodes.length, names.length);
      for (const { old, now } of kinds.values()) await rename(page, old, now);
      const renamed = await state(page, project);
      assert.deepEqual(
        renamed.blueprint.nodes.map((n) => n.title),
        names,
      );

      // Drag the cards to other places. Each drop is one accepted write.
      const moves = [
        [0, 50],
        [40, -30],
        [-30, 60],
        [30, 40],
        [-20, -40],
      ];
      for (const [i, node] of renamed.blueprint.nodes.entries()) {
        const revision = (await state(page, project)).blueprint.revision;
        await drag(page, node.title, node.kind, ...moves[i]);
        await waitFor(
          async () => (await state(page, project)).blueprint.revision === revision + 1,
          "the drop of " + node.title + " to be one accepted write",
        );
      }
      const moved = await state(page, project);
      for (const [i, node] of moved.blueprint.nodes.entries())
        assert.ok(
          node.x !== renamed.blueprint.nodes[i].x || node.y !== renamed.blueprint.nodes[i].y,
          node.title + " is in a new place",
        );
      assert.equal(moved.fingerprint, renamed.fingerprint, "moving keeps the meaning");
      // Fold one source card (the card of a result must stay open to show its numbers).
      const [first] = nodeOfKind(moved.blueprint, "source");
      await fold(page, first.title, "source");
      await waitFor(
        async () =>
          (await state(page, project)).blueprint.nodes.find((n) => n.id === first.id).folded,
        "the fold",
      );
      const folded = await state(page, project);
      assert.equal(folded.fingerprint, moved.fingerprint, "moving and folding keep the meaning");

      // Exchange which source holds which files: each file is added to the other source with its
      // own ID and values. Nothing but the source of a file changes.
      const [one, two] = nodeOfKind(folded.blueprint, "source");
      for (const [from, to] of [
        [one, two],
        [two, one],
      ]) {
        await select(page, to.title);
        for (const item of folded.blueprint.items.filter((i) => i.source === from.id))
          await addItem(page, item, labels);
      }
      const swapped = await state(page, project);
      const sourceOf = (b) => new Map(b.items.map((i) => [i.id, i.source]));
      for (const item of folded.blueprint.items) {
        const now = swapped.blueprint.items.find((i) => i.id === item.id);
        assert.deepEqual(
          { ...now, source: null },
          { ...item, source: null },
          "file " + item.id + " keeps its values",
        );
        assert.equal(
          sourceOf(swapped.blueprint).get(item.id),
          item.source === one.id ? two.id : one.id,
        );
      }
      assert.equal(swapped.blueprint.items.length, frameLab.inputs.length);
      assert.equal(
        swapped.fingerprint === folded.fingerprint,
        false,
        "the sources changed meaning",
      );

      // The numbers are the sample's, before and after the correction.
      await expectNumbers(page, labels, before, "the before numbers after reordering");
      await correct(page);
      await expectNumbers(page, labels, after, "the after numbers after reordering");
    });
  },
);

/** Words of the photo sample that a project about parcels must not carry anywhere. */
const photoWords = /photo|file|card|frame|shot|raw|jpe?g|arw|dsc_/i;

test(
  "3. another domain by hand: parcels, two failing cases, suggest, preview, confirm",
  { timeout },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await buildDepot(page);
      const built = await state(page, project);
      const { blueprint } = built;
      const labels = blueprint.labels;

      // What was built: two sources with three items, a resolver, a gallery and a check, four cables.
      assert.deepEqual(
        blueprint.nodes.map((n) => [n.title, n.kind]),
        [
          [depot.north, "source"],
          [depot.south, "source"],
          [depot.matcher, "resolver"],
          [depot.shelf, "gallery"],
          [depot.check, "check"],
        ],
      );
      assert.equal(blueprint.items.length, 3);
      assert.equal(blueprint.edges.length, 4);
      const matcher = blueprint.nodes.find((n) => n.title === depot.matcher);
      // A decision, an assumption and a guard, each with the kind and source the user gave it.
      const recordFor = (field) =>
        blueprint.records.find((r) => r.node === matcher.id && r.field === field);
      assert.deepEqual(
        [depot.decision, depot.assumption, depot.guard].map((r) => [
          recordFor(r.field).kind,
          recordFor(r.field).origin,
        ]),
        [
          ["decision", "direct"],
          ["assumption", "agent"],
          ["guard", "direct"],
        ],
      );
      // Two cases, and both fail at first.
      assert.deepEqual(
        blueprint.cases.map((c) => [c.title, c.assertion, c.expected]),
        [
          [depot.groupsCase, "groups", "2"],
          [depot.collisionCase, "collisions", "0"],
        ],
      );
      assert.deepEqual(
        built.evaluation.checks.map((c) => [c.passed, c.observed]),
        [
          [false, "1"],
          [false, "1"],
        ],
      );
      const start = { originals: 3, photos: 2, collisions: 1, passed: 0, total: 2 };
      await expectNumbers(page, labels, start, "both cases failing");

      // Suggest, Preview, Confirm.
      const stored = await exported(page, project);
      await bottomTab(page, "Impact");
      await page.getByRole("button", { name: "Suggest a correction" }).click();
      await page.getByRole("form", { name: "Proposed correction" }).waitFor();
      await page.getByRole("button", { name: "Preview", exact: true }).click();
      await page.getByText("Preview. Nothing has changed.").waitFor();
      assert.equal(await exported(page, project), stored, "the preview wrote nothing");
      await page.getByRole("button", { name: "Confirm this value" }).click();
      await page.getByText("The host recorded your confirmed value.").waitFor();
      await expectNumbers(
        page,
        labels,
        { originals: 3, photos: 3, collisions: 0, passed: 2, total: 2 },
        "both cases passing",
      );
      const fixed = await state(page, project);
      assert.deepEqual(
        fixed.evaluation.checks.map((c) => c.passed),
        [true, true],
      );
      await bottomTab(page, "Tests");
      for (const title of [depot.groupsCase, depot.collisionCase])
        await page
          .getByRole("list", { name: "Checks" })
          .getByRole("button", { name: title + " Passed" })
          .waitFor();

      // The confirmed value is one new decision. The assumption and the guard keep their own source.
      const added = fixed.blueprint.records.filter(
        (r) => !blueprint.records.some((o) => o.id === r.id),
      );
      assert.equal(added.length, 1);
      assert.deepEqual(
        [added[0].node, added[0].origin, added[0].kind],
        [matcher.id, "confirmed", "decision"],
      );
      assert.equal(added[0].supersedes, recordFor("partition").id);
      for (const record of blueprint.records)
        assert.deepEqual(
          fixed.blueprint.records.find((r) => r.id === record.id),
          record,
          "record " + record.field,
        );

      // Nothing in the project or on the screen is about photos.
      assert.doesNotMatch(await exported(page, project), photoWords);
      assert.doesNotMatch(await page.getByRole("main").innerText(), photoWords);
      assert.doesNotMatch(JSON.stringify(Object.values(labels)), photoWords);
    });
  },
);

test(
  "3. another domain where nobody wrote down a partition: the suggested correction is previewed and confirmed",
  { timeout },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await buildDepot(page, { partition: false });
      const built = await state(page, project);
      const { blueprint } = built;
      const matcher = blueprint.nodes.find((n) => n.title === depot.matcher);
      assert.equal(
        blueprint.records.some((r) => r.field === "partition"),
        false,
        "the matcher has no partition record",
      );
      // The engine compares by key alone, so both cases fail exactly as with a written assumption.
      assert.deepEqual(
        built.evaluation.checks.map((c) => [c.passed, c.observed]),
        [
          [false, "1"],
          [false, "1"],
        ],
      );

      const stored = await exported(page, project);
      await bottomTab(page, "Impact");
      await page.getByRole("button", { name: "Suggest a correction" }).click();
      const form = page.getByRole("form", { name: "Proposed correction" });
      await form.waitFor();
      // The window says what the field is now: the default, which is neither a decision nor an assumption.
      const current = form.locator(".review-current");
      assert.match(await current.innerText(), /key/);
      assert.match(await current.innerText(), /Default/);
      await page.getByRole("button", { name: "Preview", exact: true }).click();
      await page.getByText("Preview. Nothing has changed.").waitFor();
      assert.equal(await exported(page, project), stored, "the preview wrote nothing");
      await page.getByRole("button", { name: "Confirm this value" }).click();
      await page.getByText("The host recorded your confirmed value.").waitFor();

      const fixed = await state(page, project);
      assert.deepEqual(
        fixed.evaluation.checks.map((c) => c.passed),
        [true, true],
      );
      assert.equal(fixed.blueprint.revision, blueprint.revision + 1);
      // One new record, the first of its field: a confirmed decision that supersedes nothing.
      const added = fixed.blueprint.records.filter(
        (r) => !blueprint.records.some((o) => o.id === r.id),
      );
      assert.equal(added.length, 1);
      assert.deepEqual(
        [added[0].node, added[0].field, added[0].value, added[0].origin, added[0].kind],
        [matcher.id, "partition", "bucket+key", "confirmed", "decision"],
      );
      assert.equal(added[0].supersedes ?? null, null);
      for (const record of blueprint.records)
        assert.deepEqual(
          fixed.blueprint.records.find((r) => r.id === record.id),
          record,
          "record " + record.field,
        );
      await bottomTab(page, "Tests");
      for (const title of [depot.groupsCase, depot.collisionCase])
        await page
          .getByRole("list", { name: "Checks" })
          .getByRole("button", { name: title + " Passed" })
          .waitFor();
    });
  },
);

test("4. words and hands meet at one address", { timeout }, async (t) => {
  await withProduct(async ({ page }) => {
    const project = await buildDepot(page);
    const start = await state(page, project);
    const matcher = start.blueprint.nodes.find((n) => n.title === depot.matcher);
    const earlier = await history(page, project);

    // In words (Ctrl+I), then again by hand in the Inspector, at the same address.
    await instruct(
      page,
      "set " + depot.matcher + " preview to crate because Crates come from the south dock",
    );
    await select(page, depot.matcher);
    await setField(page, "preview", "box", "Back to boxes");
    await waitFor(
      async () => (await history(page, project)).length === earlier.length + 2,
      "both changes",
    );
    const end = await state(page, project);
    const changes = await history(page, project);
    const [direct, instruction] = changes;
    const records = end.blueprint.records;
    const [first, second] = records.slice(-2);

    await t.test(
      "the host's history lists an instruction, then a direct edit, at one address",
      () => {
        assert.equal(instruction.via, "instruction");
        assert.equal(direct.via, "direct");
        assert.deepEqual(changes.slice(2), earlier, "older history is unchanged");
        assert.deepEqual(
          [first.node, first.field, first.value, first.origin],
          [matcher.id, "preview", "crate", "instruction"],
        );
        assert.deepEqual(
          [second.node, second.field, second.value, second.origin],
          [matcher.id, "preview", "box", "direct"],
        );
        assert.equal(second.supersedes, first.id, "the later record supersedes the earlier one");
        assert.equal(first.supersedes, activeRecord(start.blueprint, matcher.id, "preview").id);
        assert.deepEqual(instruction.touched, [first.id]);
        assert.deepEqual(direct.touched, [second.id]);
        assert.equal(activeRecord(end.blueprint, matcher.id, "preview").id, second.id);
        // Every other node, record, case and item keeps its ID and its content.
        const ids = (list) => list.map((x) => x.id);
        assert.deepEqual(ids(end.blueprint.nodes), ids(start.blueprint.nodes));
        assert.deepEqual(ids(end.blueprint.cases), ids(start.blueprint.cases));
        assert.deepEqual(ids(end.blueprint.items), ids(start.blueprint.items));
        assert.deepEqual(ids(records.slice(0, -2)), ids(start.blueprint.records));
        assert.deepEqual(records.slice(0, -2), start.blueprint.records);
        assert.deepEqual(end.blueprint.cases, start.blueprint.cases);
        assert.deepEqual(end.blueprint.items, start.blueprint.items);
      },
    );

    await bottomTab(page, "Changes");
    const list = page.getByRole("list", { name: "Changes, newest first" });
    // Newest first. Two rows may share a summary (the sample set the same value earlier), so count.
    const rowOf = (change) => list.locator("> li").nth(changes.indexOf(change));
    for (const change of [direct, instruction])
      await rowOf(change)
        .getByRole("button", { name: /^Show what changed/ })
        .click();

    await t.test(
      "the Changes panel shows both with their origin words and what each added",
      async () => {
        for (const [change, word, other, record] of [
          [instruction, "Instruction", "Direct edit", first],
          [direct, "Direct edit", "Instruction", second],
        ]) {
          const row = rowOf(change);
          await row.getByText("Records", { exact: true }).waitFor();
          const text = await row.innerText();
          assert.ok(text.includes(word), "the row says " + word);
          assert.ok(!text.includes(other), "the row does not say " + other);
          assert.ok(row.getByRole("list", { name: /values$/ }));
          const entry = row.getByRole("list", { name: /preview values$/ });
          assert.equal(await entry.getByText("New " + record.value, { exact: true }).count(), 1);
          assert.equal(await entry.getByText("New " + record.origin, { exact: true }).count(), 1);
          assert.equal(
            await entry.getByText("New " + record.supersedes, { exact: true }).count(),
            1,
          );
        }
      },
    );

    await t.test("the Changes panel shows the old and the new value of each", async () => {
      for (const [change, was, now] of [
        [instruction, "box", "crate"],
        [direct, "crate", "box"],
      ]) {
        const row = rowOf(change);
        const values = row.getByRole("list", { name: /preview values$/ });
        assert.equal(
          await values.getByText("Old " + was, { exact: true }).count(),
          1,
          "old value " + was,
        );
        assert.equal(
          await values.getByText("New " + now, { exact: true }).count(),
          1,
          "new value " + now,
        );
      }
    });
  });
});

test(
  "5. selective revert: the middle change goes, the others stay, a dependent one is refused",
  { timeout },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await createProject(page, { template: "Frame lab sample" });
      const start = (await state(page, project)).blueprint;
      const [one, two] = nodeOfKind(start, "source");
      const gallery = nodeOfKind(start, "gallery")[0];
      assert.equal((await history(page, project)).length, 0, "a new project has no history");

      // Three unrelated changes: rename a node, set a value, add an item.
      await rename(page, one.title, "North Reader");
      await select(page, gallery.title);
      await addField(page, {
        field: "caption",
        value: "One tile for each shot",
        kind: "Decision",
        reason: "Say it on the sheet.",
      });
      await select(page, two.title);
      await addItem(
        page,
        { id: "extra-1", bucket: "B", key: "DSC_0150", variant: "JPG" },
        start.labels,
      );
      await waitFor(async () => (await history(page, project)).length === 3, "three changes");
      const [added, valued, renamed] = await history(page, project);
      const three = await state(page, project);
      assert.equal(three.blueprint.revision, start.revision + 3);

      // Revert only the middle one from the Changes panel.
      await bottomTab(page, "Changes");
      const list = page.getByRole("list", { name: "Changes, newest first" });
      const row = (index) => list.locator("> li").nth(index);
      await waitFor(async () => (await list.locator("> li").count()) === 3, "three rows");
      assert.ok((await row(1).innerText()).includes(valued.summary));
      await row(1)
        .getByRole("button", { name: /^Revert:/ })
        .click();
      await waitFor(
        async () => (await history(page, project)).length === 4,
        "the revert to be recorded",
      );
      const reverted = await state(page, project);
      assert.equal(reverted.blueprint.revision, three.blueprint.revision + 1);
      assert.equal(
        reverted.blueprint.nodes.find((n) => n.id === one.id).title,
        "North Reader",
        "the rename remains",
      );
      assert.ok(
        reverted.blueprint.items.some((i) => i.id === "extra-1"),
        "the added item remains",
      );
      assert.equal(
        reverted.blueprint.records.some((r) => r.field === "caption"),
        false,
        "the value is gone",
      );
      assert.deepEqual(
        reverted.blueprint.records,
        start.records,
        "every record is as it was before the three changes",
      );
      const four = await history(page, project);
      assert.deepEqual(
        four.map((c) => c.via),
        ["revert", "direct", "direct", "direct"],
      );
      await waitFor(async () => (await list.locator("> li").count()) === 4, "four rows");
      await row(0).getByText("Revert", { exact: true }).first().waitFor();
      assert.deepEqual([added.id, renamed.id], [four[1].id, four[3].id]);

      // A change that depends on an earlier one: rename the same node again. Reverting the first
      // rename is refused with the host's reason, and nothing changes.
      await rename(page, "North Reader", "Far North Reader");
      await waitFor(async () => (await history(page, project)).length === 5, "the second rename");
      const five = await history(page, project);
      const first = five.findIndex((c) => c.id === renamed.id);
      assert.equal(first, 4);
      await waitFor(async () => (await list.locator("> li").count()) === 5, "five rows");
      const frozen = { state: await state(page, project), json: await exported(page, project) };
      await row(first)
        .getByRole("button", { name: /^Revert:/ })
        .click();
      const alert = row(first).getByRole("alert");
      await alert.waitFor();
      const shownReason = (await alert.innerText()).trim();
      // The host's own answer to the same request, which it refuses too.
      const asked = await call(page, "project.revert", {
        project,
        base: frozen.state.blueprint.revision,
        change: "reason-probe-1",
        target: renamed.id,
      });
      assert.equal(asked.ok, false);
      assert.equal(asked.error.kind, "conflict");
      assert.equal(shownReason, asked.error.message, "the row shows the host's reason");
      assert.notEqual(shownReason, "");
      const after = await state(page, project);
      assert.equal(after.blueprint.revision, frozen.state.blueprint.revision, "same revision");
      assert.equal(await exported(page, project), frozen.json, "same export");
      assert.equal((await history(page, project)).length, 5);
      assert.equal(await list.locator("> li").count(), 5, "five rows");
    });
  },
);

test(
  "6. a refused write leaves no trace: stale, reload, selection kept, nothing sent twice",
  { timeout },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await createProject(page, { template: "Frame lab sample" });
      const start = (await state(page, project)).blueprint;
      const [one, two] = nodeOfKind(start, "source");
      await select(page, one.title);

      // Behind the interface's back, the host takes a change to another node.
      const behind = await result(page, "project.edit", {
        project,
        base: start.revision,
        change: "behind-the-back-1",
        edit: { op: "rename", id: two.id, title: "Changed Elsewhere", detail: two.detail },
        instruction: false,
      });
      assert.equal(behind.blueprint.revision, start.revision + 1);
      assert.equal((await history(page, project)).length, 1);

      // The person edits in the window, which still holds the old revision.
      const title = inspector(page).getByRole("textbox", { name: "Title", exact: true });
      await title.fill("Edited In The Window");
      await title.press("Enter");
      const notice = page
        .getByRole("status")
        .filter({ hasText: "The project changed on the host" });
      await notice.waitFor();
      assert.match(await notice.innerText(), /Your last change was not applied/);

      // The window reloaded the host's state and kept the selection. Nothing was sent again.
      await page
        .getByRole("list", { name: "Nodes", exact: true })
        .getByRole("button", { name: "Changed Elsewhere", exact: true })
        .waitFor();
      await page
        .getByRole("list", { name: "Nodes", exact: true })
        .getByRole("button", { name: one.title, exact: true })
        .and(page.locator("[aria-current='true']"))
        .waitFor();
      await inspector(page).getByRole("heading", { name: one.title, level: 3 }).waitFor();
      await new Promise((done) => setTimeout(done, 1000));
      const refused = await state(page, project);
      assert.equal(
        refused.blueprint.revision,
        start.revision + 1,
        "the refused edit took no revision",
      );
      assert.equal(refused.blueprint.nodes.find((n) => n.id === one.id).title, one.title);
      assert.equal(refused.blueprint.nodes.find((n) => n.id === two.id).title, "Changed Elsewhere");
      assert.equal((await history(page, project)).length, 1, "the refused edit left no history");

      // Trying again is the person's choice. It is accepted and takes exactly one revision.
      await title.fill("Edited In The Window");
      await title.press("Enter");
      await waitFor(
        async () => (await state(page, project)).blueprint.revision === start.revision + 2,
        "the second try",
      );
      await new Promise((done) => setTimeout(done, 500));
      const done = await state(page, project);
      assert.equal(done.blueprint.revision, start.revision + 2);
      assert.equal(done.blueprint.nodes.find((n) => n.id === one.id).title, "Edited In The Window");
      const log = await history(page, project);
      assert.equal(log.length, 2, "one change per accepted edit");
      assert.deepEqual(
        log.map((c) => c.via),
        ["direct", "direct"],
      );
      assert.deepEqual(
        log.map((c) => c.revision),
        [start.revision + 2, start.revision + 1],
      );
    });
  },
);

test(
  "7. the Changes list reaches every change: older ones are shown and the first one is reverted",
  { timeout: 180000 },
  async () => {
    await withProduct(async ({ page }) => {
      const project = await createProject(page, { template: "Frame lab sample" });
      const start = (await state(page, project)).blueprint;
      const [one, two] = nodeOfKind(start, "source");

      // Behind the interface's back, so that it stays fast: one early change, then 205 small ones.
      let revision = start.revision;
      const write = async (change, edit) => {
        const done = await result(page, "project.edit", {
          project,
          base: revision,
          change,
          edit,
          instruction: false,
        });
        revision = done.blueprint.revision;
        return done.change;
      };
      const early = await write("early-1", {
        op: "setValue",
        node: one.id,
        field: "early-note",
        value: "Made first",
        kind: "decision",
        reason: "The oldest change of the project.",
      });
      for (let i = 1; i <= 205; i++)
        await write(`later-${i}`, { op: "move", positions: [{ id: two.id, x: 100 + i, y: 50 }] });
      const log = await history(page, project);
      assert.equal(log.length, 206);
      assert.equal(log.at(-1).id, early.id, "the early change is the oldest");

      // The window still holds the first revision. A refused edit makes it read the host again.
      await select(page, one.title);
      const title = inspector(page).getByRole("textbox", { name: "Title", exact: true });
      await title.fill("Edited In The Window");
      await title.press("Enter");
      await page
        .getByRole("status")
        .filter({ hasText: "The project changed on the host" })
        .waitFor();
      await showsRevision(page, project, revision);
      assert.equal((await history(page, project)).length, 206, "the refused edit left no history");

      // The list shows the newest 200 and says that older ones exist.
      await bottomTab(page, "Changes");
      const list = page.getByRole("list", { name: "Changes, newest first" });
      const rows = list.locator("> li.review-change");
      const note = list.locator("> li.review-older");
      await waitFor(async () => (await rows.count()) === 200, "200 rows");
      assert.equal(await note.count(), 1, "one row for older changes");
      assert.match(await note.innerText(), /Older changes exist/);
      assert.equal(await list.locator("> li").count(), 201);
      assert.equal(await rows.first().getAttribute("data-change"), log[0].id);
      assert.equal(await rows.last().getAttribute("data-change"), log[199].id);
      assert.equal(await list.locator(`[data-change="${early.id}"]`).count(), 0);

      // The host reads the same pages as the window will.
      assert.deepEqual(
        (await result(page, "project.history", { project, limit: 500, before: log[0].id })).changes,
        log.slice(1),
      );
      assert.deepEqual(
        (await result(page, "project.history", { project, limit: 500, before: early.id })).changes,
        [],
      );

      // Show older changes adds the rest, down to the first change, and moves the focus.
      await note.getByRole("button", { name: "Show older changes" }).click();
      await waitFor(async () => (await rows.count()) === 206, "206 rows");
      assert.equal(await note.count(), 0, "no row for older changes once the first one is shown");
      assert.equal(await rows.last().getAttribute("data-change"), early.id);
      assert.equal(
        await page.evaluate(() => document.activeElement?.dataset.change),
        log[200].id,
        "the focus is on the first row that was added",
      );

      // Revert on the oldest row undoes exactly that change.
      const oldest = list.locator(`[data-change="${early.id}"]`);
      await oldest.getByRole("button", { name: /^Revert:/ }).click();
      await waitFor(async () => (await history(page, project)).length === 207, "the revert");
      const [revert, ...rest] = await history(page, project);
      assert.deepEqual(rest, log, "nothing else changed in the history");
      assert.equal(revert.via, "revert");
      assert.ok(
        revert.summary.includes(early.id),
        "the revert names the early change: " + revert.summary,
      );
      const reverted = await state(page, project);
      assert.equal(
        reverted.blueprint.records.some((r) => r.field === "early-note"),
        false,
        "its field is gone",
      );
      assert.deepEqual(reverted.blueprint.records, start.records, "every record is as it was");
      assert.deepEqual(
        reverted.blueprint.nodes.find((n) => n.id === two.id),
        { ...start.nodes.find((n) => n.id === two.id), x: 305, y: 50 },
        "the moves are kept",
      );
      // The window shows the new change at the top and keeps the older rows.
      await waitFor(async () => (await rows.count()) === 207, "207 rows");
      assert.equal(await rows.first().getAttribute("data-change"), revert.id);
      assert.equal(await rows.last().getAttribute("data-change"), early.id);
    });
  },
);

test("8. a form that takes its button's place keeps the keyboard focus", { timeout }, async () => {
  await withProduct(async ({ page }) => {
    const project = await createProject(page, { template: "Frame lab sample" });
    const start = (await state(page, project)).blueprint;
    const gallery = nodeOfKind(start, "gallery")[0];
    const changes = (await history(page, project)).length;
    const density = () => page.locator(".shell").getAttribute("data-density");
    const density0 = await density();
    await select(page, gallery.title);

    // Keys only from here on: focus Add field, Enter, then the letters of "cadence". They are
    // also single-key shortcuts (C folds, D changes the density), so a lost focus shows at once.
    const fields = inspector(page).getByRole("region", { name: "Fields" });
    const add = fields.getByRole("button", { name: "Add field" });
    await add.focus();
    await page.keyboard.press("Enter");
    const name = fields.getByRole("form", { name: "Add field" }).getByLabel("Field name");
    await waitFor(
      () => name.evaluate((el) => el === document.activeElement),
      "the focus on the Field name box",
    );
    await page.keyboard.type("cadence");
    assert.equal(await name.inputValue(), "cadence");
    assert.equal(
      await card(page, gallery.title, "gallery")
        .getByRole("button", { name: "Fold " + gallery.title, exact: true })
        .count(),
      1,
      "the card is not folded",
    );
    assert.equal(await density(), density0, "the density is unchanged");
    assert.equal(
      (await history(page, project)).length,
      changes,
      "the letters made no change on the host",
    );

    // Escape closes the form and gives the focus back to the button that opened it.
    await page.keyboard.press("Escape");
    await fields.getByRole("form", { name: "Add field" }).waitFor({ state: "detached" });
    await waitFor(
      () => add.evaluate((el) => el === document.activeElement),
      "the focus back on Add field",
    );
    assert.equal((await history(page, project)).length, changes);
  });
});
