// Item 4: the sample, its suggested correction, and a hunt for hardcoding.
import { join } from "node:path";
import { Item, delay, launch, quit, result, call, snapshot, waitFor } from "./lib.mjs";
import {
  bottomTab,
  card,
  newProject,
  openProject,
  renameInInspector,
  selectCard,
  statusCounts,
} from "./ui.mjs";

export const summary = (state) => ({
  originals: state.evaluation.originals,
  groups: state.evaluation.groups.length,
  collisions: state.evaluation.collisions,
  passed: state.evaluation.checks.filter((c) => c.passed).length,
  checks: state.evaluation.checks.length,
});
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const profileOf = (box, name) => {
  const data = join(box.home, "LEMON data " + name);
  return { ...box, data, host: join(data, "host") };
};
let counter = 0;
export const changeId = (tag) => "audit-" + tag + "-" + Date.now().toString(36) + "-" + ++counter;

/** One edit through the bridge, at the stored revision. */
export async function edit(page, project, edit, { instruction = false, focus } = {}) {
  const open = await result(page, "project.open", { project });
  return result(page, "project.edit", {
    project,
    base: open.blueprint.revision,
    change: changeId("e"),
    edit,
    instruction,
    ...(focus ? { focus } : {}),
  });
}

/** The project files of the host store: the JSON of each project and the ledger. */
export function storeFiles(profile) {
  return snapshot(join(profile.host, "store"));
}

/** Suggest, preview and read the After side from the Impact panel. */
async function previewInWindow(page) {
  const impact = await bottomTab(page, "Impact");
  await impact.getByRole("button", { name: "Suggest a correction" }).click();
  await impact.getByRole("form", { name: "Proposed correction" }).waitFor({ timeout: 10000 });
  await impact.getByRole("button", { name: "Preview", exact: true }).click();
  const refusal = await Promise.race([
    impact
      .getByText("Preview. Nothing has changed.")
      .waitFor({ timeout: 10000 })
      .then(() => null),
    impact
      .getByRole("toolbar", { name: "Impact actions" })
      .getByRole("alert")
      .first()
      .waitFor({ timeout: 10000 })
      .then(() =>
        impact
          .getByRole("toolbar", { name: "Impact actions" })
          .getByRole("alert")
          .first()
          .innerText(),
      ),
  ]);
  if (refusal !== null) return { impact, refusal, before: "", after: "" };
  const read = async (title) => {
    const side = impact.getByRole("region", { name: title, exact: true });
    const values = await side.locator("dl.review-counts").innerText();
    return values.replace(/\s+/g, " ").trim();
  };
  return { impact, before: await read("Before"), after: await read("After") };
}

export async function item4(ctx) {
  const it = new Item(4, "The sample");
  const profile = profileOf(ctx.box, "4");
  const run = await launch(profile);
  const page = run.page;
  try {
    // ---- the template as a person creates it ---------------------------------------------------
    await newProject(page, { template: "Frame lab sample", name: "Frame lab audit" });
    const project = (await result(page, "project.list")).projects.find(
      (p) => p.name === "Frame lab audit",
    ).id;
    const start = await result(page, "project.open", { project });
    const s0 = summary(start);
    it.check(
      "Frame lab sample: 5 originals, 3 groups, 1 collision, 3 of 4 checks pass",
      same(s0, { originals: 5, groups: 3, collisions: 1, passed: 3, checks: 4 }),
      { originals: 5, groups: 3, collisions: 1, passed: 3, checks: 4 },
      s0,
    );
    const bar = await statusCounts(page);
    it.check(
      "the status bar shows 1 failed and 3 passed",
      bar.failed === 1 && bar.passed === 3,
      "1 failed, 3 passed",
      bar.text.replace(/\s+/g, " "),
    );
    const tests = await bottomTab(page, "Tests");
    const rows = await tests
      .getByRole("list", { name: "Checks" })
      .getByRole("button")
      .allInnerTexts();
    const failing = start.evaluation.checks.filter((c) => !c.passed).map((c) => c.title);
    it.check(
      "the Tests panel lists the failing check first",
      rows.length === 4 && failing.length === 1 && rows[0].includes(failing[0]),
      failing[0],
      rows.map((r) => r.replace(/\s+/g, " ").trim()),
    );

    // ---- a preview stores nothing --------------------------------------------------------------
    const files0 = storeFiles(profile);
    const history0 = (await result(page, "project.history", { project, limit: 500 })).changes;
    const shown = await previewInWindow(page);
    await delay(500);
    const files1 = storeFiles(profile);
    const afterPreview = await result(page, "project.open", { project });
    const history1 = (await result(page, "project.history", { project, limit: 500 })).changes;
    const projectFiles = (s) =>
      Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith("projects/")));
    it.check(
      "the preview shows After: 4 groups, 0 collisions, 4 of 4",
      /Collisions 0/.test(shown.after) &&
        /Checks passed 4 of 4/.test(shown.after) &&
        / 4 Collisions/.test(shown.after),
      "groups 4, collisions 0, 4 of 4",
      shown.after,
    );
    it.check(
      "a preview stores nothing: same revision, history and project file bytes",
      afterPreview.blueprint.revision === start.blueprint.revision &&
        history1.length === history0.length &&
        same(projectFiles(files1), projectFiles(files0)),
      { revision: start.blueprint.revision, changes: history0.length, projectFiles: "same" },
      {
        revision: afterPreview.blueprint.revision,
        changes: history1.length,
        projectFiles: same(projectFiles(files1), projectFiles(files0)) ? "same" : "changed",
      },
    );

    // ---- the suggested correction --------------------------------------------------------------
    await shown.impact.getByRole("button", { name: "Confirm this value" }).click();
    await shown.impact
      .getByText("The host recorded your confirmed value.")
      .waitFor({ timeout: 10000 });
    const fixed = await result(page, "project.open", { project });
    const s1 = summary(fixed);
    it.check(
      "after the suggested correction: 4 groups, 0 collisions, 4 of 4",
      same(s1, { originals: 5, groups: 4, collisions: 0, passed: 4, checks: 4 }),
      { originals: 5, groups: 4, collisions: 0, passed: 4, checks: 4 },
      s1,
    );
    const added = fixed.blueprint.records.filter(
      (r) => !start.blueprint.records.some((o) => o.id === r.id),
    );
    const kept = start.blueprint.records.every((o) =>
      same(
        o,
        fixed.blueprint.records.find((r) => r.id === o.id),
      ),
    );
    it.check(
      "the correction appends exactly one confirmed decision and changes no other record",
      added.length === 1 && added[0].origin === "confirmed" && added[0].kind === "decision" && kept,
      "one confirmed decision, every earlier record identical",
      { added: added.map((r) => `${r.id} ${r.field}=${r.value} ${r.kind}/${r.origin}`), kept },
    );
    await delay(300);
    const bar1 = await statusCounts(page);
    it.check(
      "the status bar follows: 0 failed, 4 passed",
      bar1.failed === 0 && bar1.passed === 4,
      "0 failed, 4 passed",
      bar1.text.replace(/\s+/g, " "),
    );

    // ---- hardcoding: rename and reorder cards, rename the files --------------------------------
    await newProject(page, { template: "Frame lab sample", name: "Renamed lab" });
    const renamed = (await result(page, "project.list")).projects.find(
      (p) => p.name === "Renamed lab",
    ).id;
    let state = await result(page, "project.open", { project: renamed });
    const resolver = state.blueprint.nodes.find((n) => n.kind === "resolver");
    // One rename through the Inspector, as a person does it, the rest through the same edit.
    await selectCard(page, resolver.title, "resolver");
    await renameInInspector(page, "Shot grouper");
    await card(page, "Shot grouper", "resolver").waitFor({ timeout: 10000 });
    const words = [
      "Memory card intake",
      "Second intake",
      "Contact sheet",
      "Doubles check",
      "Notes",
    ];
    let w = 0;
    for (const node of state.blueprint.nodes.filter((n) => n.id !== resolver.id))
      await edit(page, renamed, {
        op: "rename",
        id: node.id,
        title: words[w++ % words.length] + " " + w,
        detail: "",
      });
    state = await result(page, "project.open", { project: renamed });
    // Reorder the cards: mirror every position.
    await edit(page, renamed, {
      op: "move",
      positions: state.blueprint.nodes.map((n, i) => ({
        id: n.id,
        x: 900 - n.x + i * 3,
        y: 600 - n.y,
      })),
    });
    // Rename the files: new card letters and stems, consistently, and move one item to the end.
    const buckets = new Map();
    const stems = new Map();
    const bucketName = (b) =>
      buckets.get(b) ?? (buckets.set(b, "SLOT-" + (buckets.size + 7)), buckets.get(b));
    const stemName = (k) =>
      stems.get(k) ?? (stems.set(k, "IMG_" + (9100 + stems.size * 7)), stems.get(k));
    state = await result(page, "project.open", { project: renamed });
    for (const item of state.blueprint.items)
      await edit(page, renamed, {
        op: "putItem",
        item: { ...item, bucket: bucketName(item.bucket), key: stemName(item.key) },
      });
    state = await result(page, "project.open", { project: renamed });
    const firstItem = state.blueprint.items[0];
    await edit(page, renamed, { op: "removeItem", id: firstItem.id }).catch((e) =>
      it.note("removeItem: " + e.message),
    );
    await edit(page, renamed, { op: "putItem", item: firstItem }).catch((e) =>
      it.note("putItem: " + e.message),
    );
    state = await result(page, "project.open", { project: renamed });
    const s2 = summary(state);
    it.check(
      "renamed cards, mirrored positions and renamed files give the same verdicts",
      same(s2, s0),
      s0,
      { ...s2, itemOrder: state.blueprint.items.map((i) => i.id).join(",") },
    );
    const { proposal } = await result(page, "project.propose", {
      project: renamed,
      focus: resolver.id,
    });
    const impact = await result(page, "project.impact", { project: renamed, proposal });
    const s3 = {
      groups: impact.after.groups.length,
      collisions: impact.after.collisions,
      passed: impact.after.checks.filter((c) => c.passed).length,
    };
    it.check(
      "the suggested correction still repairs the renamed sample",
      same(s3, { groups: 4, collisions: 0, passed: 4 }),
      { groups: 4, collisions: 0, passed: 4 },
      { ...s3, proposal: `${proposal.field}=${proposal.value}` },
    );

    // ---- another domain from Blank: a failing check that a correction repairs -----------------
    await newProject(page, {
      template: "Blank",
      name: "Recipe box",
      goal: "Index each dish once, whichever kitchen filed it.",
    });
    const recipe = (await result(page, "project.list")).projects.find(
      (p) => p.name === "Recipe box",
    ).id;
    const ids = { src: "node-recipesrc", res: "node-dishindex", chk: "node-dishcheck" };
    const node = (id, kind, title, x, y) => ({
      op: "addNode",
      node: { id, kind, title, detail: "", x, y, folded: false },
    });
    await edit(page, recipe, node(ids.src, "source", "Filed recipe cards", 0, 0));
    await edit(page, recipe, node(ids.res, "resolver", "Dish index", 320, 0));
    await edit(page, recipe, node(ids.chk, "check", "Dish doubles", 640, 0));
    await edit(page, recipe, {
      op: "connect",
      edge: { id: "edge-r1", from: ids.src, out: "items", to: ids.res, inlet: "in0" },
    });
    await edit(page, recipe, {
      op: "connect",
      edge: { id: "edge-r2", from: ids.res, out: "issues", to: ids.chk, inlet: "issues" },
    });
    const items = [
      ["item-n1", "NORTH", "soup", "PDF"],
      ["item-s1", "SOUTH", "soup", "PDF"],
      ["item-n2", "NORTH", "stew", "PDF"],
    ];
    for (const [id, bucket, key, variant] of items)
      await edit(page, recipe, {
        op: "putItem",
        item: { id, source: ids.src, bucket, key, variant },
      });
    await edit(page, recipe, {
      op: "putCase",
      case: {
        id: "case-dishes",
        node: ids.res,
        title: "Each kitchen's dish counts once",
        inputs: [],
        assertion: "groups",
        field: "",
        expected: "3",
      },
    });
    const domain = await result(page, "project.open", { project: recipe, focus: ids.res });
    const d0 = summary(domain);
    it.check(
      "the invented domain starts with its check failing",
      d0.checks === 1 && d0.passed === 0,
      { checks: 1, passed: 0 },
      d0,
    );
    // The correction as a person makes it: select the resolver, Suggest, Preview, Confirm.
    await openProject(page, "Recipe box");
    await card(page, "Dish index", "resolver").waitFor({ timeout: 10000 });
    await selectCard(page, "Dish index", "resolver");
    const suggested = await call(page, "project.propose", { project: recipe, focus: ids.res });
    const recipeFiles0 = storeFiles(profile);
    const shownRecipe = await previewInWindow(page);
    // What the window shows of the proposal and of both sides, before anything is confirmed.
    const recipeForm = shownRecipe.impact.getByRole("form", { name: "Proposed correction" });
    const formShown = {
      field: await recipeForm
        .locator("dl.values dd")
        .nth(1)
        .innerText()
        .catch(() => ""),
      current: (
        await recipeForm
          .locator(".review-current")
          .innerText()
          .catch(() => "")
      )
        .replace(/\s+/g, " ")
        .trim(),
      value: await recipeForm
        .getByRole("textbox", { name: "Value" })
        .inputValue()
        .catch(() => ""),
    };
    const sideCounts = (title) =>
      shownRecipe.impact
        .getByRole("region", { name: title, exact: true })
        .locator("dl.review-counts dd")
        .allInnerTexts()
        .then((all) => all.map((t) => t.replace(/\s+/g, " ").trim()))
        .catch(() => []);
    const recipeBefore = await sideCounts("Before");
    const recipeAfter = await sideCounts("After");
    await delay(300);
    const recipeFiles1 = storeFiles(profile);
    const recipePreviewed = await result(page, "project.open", { project: recipe, focus: ids.res });
    await shownRecipe.impact
      .getByRole("button", { name: "Confirm this value" })
      .click({ force: true });
    const outcome = await Promise.race([
      shownRecipe.impact
        .getByText("The host recorded your confirmed value.")
        .waitFor({ timeout: 10000 })
        .then(() => "recorded"),
      shownRecipe.impact
        .getByRole("alert")
        .first()
        .waitFor({ timeout: 10000 })
        .then(
          async () =>
            "refused: " + (await shownRecipe.impact.getByRole("alert").first().innerText()),
        ),
    ]).catch(() => "nothing shown");
    const recipeConfirmed = await result(page, "project.open", { project: recipe, focus: ids.res });
    const d1 = {
      ...summary(recipeConfirmed),
      proposal: suggested.ok
        ? `${suggested.result.proposal.field}=${suggested.result.proposal.value}`
        : suggested.error,
      previewAfter: shownRecipe.after,
      previewRefusal: shownRecipe.refusal ?? null,
      outcome,
    };
    const repaired = d1.passed === 1 && d1.collisions === 0;
    it.check(
      "the host's suggested correction, previewed and confirmed in the window, repairs the invented domain",
      repaired,
      { passed: 1, collisions: 0, outcome: "recorded" },
      d1,
    );
    if (!repaired) {
      // The same correction by hand: a value for the field the host suggested.
      const p = suggested.ok ? suggested.result.proposal : null;
      let byHand = null;
      if (p) {
        await edit(page, recipe, {
          op: "setValue",
          node: p.node,
          field: p.field,
          value: p.value,
          kind: "decision",
          reason: "Set by hand after Confirm was refused.",
        });
        byHand = summary(await result(page, "project.open", { project: recipe, focus: ids.res }));
      }
      it.finding(
        "P2",
        "The host suggests a correction for a new resolver that its own Preview and Confirm refuse",
        {
          repro:
            "Blank project; add a source, a resolver and a check; connect items to in0 and issues to the check; put three items where two share a key in different buckets; add a groups case expecting 3. Select the resolver, Impact, Suggest a correction, Preview, Confirm this value.",
          evidence: { ...d1, setByHand: byHand },
          effect:
            "Suggest a correction fills in a field the resolver has no record for yet; Preview and Confirm then refuse it (see evidence), so the failing check cannot be repaired from the Impact panel. Way around: Inspector, Add field with the suggested name and value, which repairs the check.",
        },
      );
    }

    // docs/protocol.md: the partition of a resolver may be proposed while it has no record; its
    // current value is then the default key, the preview compares against the default, and
    // Confirm appends the first record of that field, which supersedes nothing. docs/ui.md:
    // Impact is a preview and never changes the project.
    const suggestion = suggested.ok ? suggested.result.proposal : null;
    const firstRecords = recipeConfirmed.blueprint.records.filter(
      (r) => !recipePreviewed.blueprint.records.some((o) => o.id === r.id),
    );
    const earlierKept = recipePreviewed.blueprint.records.every((o) =>
      same(
        o,
        recipeConfirmed.blueprint.records.find((r) => r.id === o.id),
      ),
    );
    const partitionBefore = domain.blueprint.records.filter(
      (r) => r.node === ids.res && r.field === "partition",
    ).length;
    const projectsOnly = (s) =>
      Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith("projects/")));
    const added1 = firstRecords[0];
    const partitionOk =
      partitionBefore === 0 &&
      !!suggestion &&
      suggestion.node === ids.res &&
      suggestion.field === "partition" &&
      suggestion.value !== "key" &&
      formShown.field === "partition" &&
      formShown.value === suggestion.value &&
      /\bkey\b/.test(formShown.current) &&
      /Default/.test(formShown.current) &&
      same(recipeBefore, ["3", "2", "1", "0 of 1"]) &&
      same(recipeAfter, ["3", "3", "0", "1 of 1"]) &&
      recipePreviewed.blueprint.revision === domain.blueprint.revision &&
      same(projectsOnly(recipeFiles1), projectsOnly(recipeFiles0)) &&
      outcome === "recorded" &&
      firstRecords.length === 1 &&
      added1.node === ids.res &&
      added1.field === "partition" &&
      added1.value === suggestion.value &&
      added1.kind === "decision" &&
      added1.origin === "confirmed" &&
      !added1.supersedes &&
      earlierKept &&
      recipeConfirmed.blueprint.revision === recipePreviewed.blueprint.revision + 1;
    it.check(
      "for a resolver with no partition record: Suggest proposes a partition, Impact shows the default key, Preview compares against it and stores nothing, Confirm appends the first partition record (confirmed, superseding nothing) and nothing else",
      partitionOk,
      {
        recordsBefore: 0,
        proposal: "partition=<not key>",
        current: "key Default",
        before: ["3", "2", "1", "0 of 1"],
        after: ["3", "3", "0", "1 of 1"],
        preview: "same revision and project files",
        confirmed: "1 record partition decision/confirmed, supersedes nothing, revision +1",
      },
      {
        recordsBefore: partitionBefore,
        proposal: suggestion
          ? `${suggestion.node} ${suggestion.field}=${suggestion.value}`
          : suggested.error,
        form: formShown,
        before: recipeBefore,
        after: recipeAfter,
        preview: {
          revision: recipePreviewed.blueprint.revision - domain.blueprint.revision,
          projectFiles: same(projectsOnly(recipeFiles1), projectsOnly(recipeFiles0))
            ? "same"
            : "changed",
        },
        outcome,
        added: firstRecords.map(
          (r) =>
            `${r.id} ${r.node}/${r.field}=${r.value} ${r.kind}/${r.origin} supersedes ${r.supersedes ?? "nothing"}`,
        ),
        earlierKept,
        revisions: recipeConfirmed.blueprint.revision - recipePreviewed.blueprint.revision,
      },
    );
    if (!partitionOk && repaired)
      it.finding(
        "P2",
        "A correction for a resolver without a partition record repairs the check but is not previewed or recorded as documented",
        {
          repro:
            "As in the previous finding's steps: Blank project, source, resolver, check, three items, a groups case expecting 3; select the resolver; Impact, Suggest a correction, Preview, Confirm this value. Read the form, both sides and the records.",
          evidence: { form: formShown, before: recipeBefore, after: recipeAfter, firstRecords },
          effect:
            "docs/protocol.md (project.impact, project.confirm) and docs/ui.md (Impact) describe what the window shows and what is stored.",
        },
      );
  } finally {
    await quit(run);
  }
  return it.settle();
}
