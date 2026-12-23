// Item 2: a real blueprint. A blank project in an invented domain (a beekeeper's hive ledger),
// built partly by hand in the window and partly with Instruct; rename, move and fold keep IDs;
// the history tells an instruction from a hand edit; the change shown equals the change stored.
import { Item, delay, launch, quit, result } from "./lib.mjs";
import { profileOf } from "./item4.mjs";
import {
  addNode,
  bottomTab,
  card,
  dragCard,
  instruct,
  newProject,
  overlaps,
  renameInInspector,
  revealNode,
  rightTab,
  statusCounts,
} from "./ui.mjs";

const NAME = "Hive ledger";

/** An independent reading of what differs between two stored blueprints, by ID. */
export function differences(before, after) {
  const titles = new Map([...before.nodes, ...after.nodes].map((n) => [n.id, n.title]));
  const title = (id) => titles.get(id) || id;
  const out = [];
  const plain = (n) => {
    const { x, y, folded, ...rest } = n;
    (void x, y, folded);
    return JSON.stringify(rest);
  };
  const kinds = [
    ["nodes", (n) => n.title, plain],
    ["edges", (e) => title(e.from) + " → " + title(e.to), JSON.stringify],
    ["records", (r) => title(r.node) + " · " + r.field, JSON.stringify],
    ["cases", (c) => c.title, JSON.stringify],
    ["items", (i) => i.id, JSON.stringify],
  ];
  if (before.name !== after.name || before.goal !== after.goal) out.push("Changed " + after.name);
  for (const [key, label, text] of kinds) {
    const was = new Map(before[key].map((e) => [e.id, e]));
    const now = new Map(after[key].map((e) => [e.id, e]));
    for (const [id, e] of now) {
      if (!was.has(id)) {
        const replaces = key === "records" && e.supersedes && was.has(e.supersedes);
        out.push((replaces ? "Changed " : "Added ") + label(e));
      } else if (text(was.get(id)) !== text(e)) out.push("Changed " + label(e));
    }
    for (const [id, e] of was) if (!now.has(id)) out.push("Removed " + label(e));
  }
  const old = new Map(before.nodes.map((n) => [n.id, n]));
  const layout = after.nodes.filter((n) => {
    const w = old.get(n.id);
    return w && (w.x !== n.x || w.y !== n.y || w.folded !== n.folded);
  }).length;
  return { entries: out.sort(), layout };
}

export async function item2(ctx) {
  const it = new Item(2, "A real blueprint");
  const profile = profileOf(ctx.box, "2");
  const run = await launch(profile);
  const page = run.page;
  const steps = [];
  const step = (what, ok, seen) => steps.push({ what, ok, seen });
  try {
    await newProject(page, {
      template: "Blank",
      name: NAME,
      goal: "Know which hive needs a visit before it swarms.",
    });
    const project = (await result(page, "project.list")).projects.find((p) => p.name === NAME).id;
    const state = async () => (await result(page, "project.open", { project })).blueprint;
    const nodeBy = (b, title) => b.nodes.find((n) => n.title === title);

    // ---- by hand: four nodes through Add Node -------------------------------------------------
    await addNode(page, {
      kind: "Source",
      title: "Hive frames",
      detail: "Frames photographed at each visit.",
    });
    await addNode(page, {
      kind: "Resolver",
      title: "Colony matcher",
      detail: "Groups frames into colonies.",
    });
    await addNode(page, {
      kind: "Check",
      title: "Colony check",
      detail: "Flags what the matcher could not place.",
    });
    await addNode(page, {
      kind: "Feature",
      title: "Inspection cadence",
      detail: "How often a hive is opened.",
    });
    let b = await state();
    step(
      "four nodes added by hand",
      ["Hive frames", "Colony matcher", "Colony check", "Inspection cadence"].every((t) =>
        nodeBy(b, t),
      ),
      b.nodes.map((n) => n.title + ":" + n.kind),
    );

    // ---- by Instruct: a feature, a decision, a connection ------------------------------------
    const i1 = await instruct(page, "add feature Swarm alert");
    const i2 = await instruct(
      page,
      "set Inspection cadence interval to 7 because colonies grow fast in May",
    );
    // Several inputs fit a source to a resolver, and Instruct says so and refuses; one fits here.
    const many = await instruct(page, "connect Hive frames to Colony matcher");
    it.note(
      "Instruct 'connect Hive frames to Colony matcher': " +
        (many.applied ? "applied" : "refused: " + many.words),
    );
    const i3 = await instruct(page, "connect Inspection cadence to Swarm alert");
    b = await state();
    const cadence = nodeBy(b, "Inspection cadence");
    const decision = b.records.find((r) => r.node === cadence.id && r.field === "interval");
    step(
      "Instruct adds a feature, sets a decision with its reason and connects two nodes",
      i1.applied &&
        i2.applied &&
        i3.applied &&
        !many.applied &&
        !!nodeBy(b, "Swarm alert") &&
        decision?.kind === "decision" &&
        decision.origin === "instruction" &&
        decision.reason.includes("May") &&
        b.edges.length === 1,
      { i1, i2, i3, edges: b.edges.length, decision },
    );

    // Measure every card against every other. The measurement must see all five cards, and a
    // card the test draws over another (probe) must show as a pair, or it proves nothing.
    const covered = await overlaps(page);
    const control = await overlaps(page, { probe: true });
    it.check(
      "five nodes added one after another do not cover each other on the canvas",
      b.nodes.length === 5 &&
        covered.cards === b.nodes.length &&
        covered.pairs.length === 0 &&
        control.pairs.length > 0,
      { cards: 5, pairs: [], probe: "a card drawn over another is seen as a pair" },
      { nodes: b.nodes.length, cards: covered.cards, pairs: covered.pairs, probe: control.pairs },
    );
    if (covered.pairs.length)
      it.finding("P2", "New nodes are placed on top of earlier ones and cover their titles", {
        repro:
          "New Project, Blank. Add Node four times (Source, Resolver, Check, Feature), then Instruct 'add feature Swarm alert', and compare the boxes of the five cards on the canvas.",
        evidence: covered.pairs,
        effect:
          "A person cannot click a covered card and has to drag cards apart first. Way around: select the node in the sidebar's Nodes list, or drag the cards apart.",
      });

    // ---- by hand: an assumption, a guard, a connection and a check ----------------------------
    await revealNode(page, "Swarm alert");
    let inspector = await rightTab(page, "Inspector");
    const addField = async (field, value, kind, reason) => {
      await inspector.getByRole("button", { name: "Add field" }).click();
      const form = inspector.getByRole("form", { name: "Add field" });
      await form.getByLabel("Field name").fill(field);
      await form.getByLabel("Value").fill(value);
      await form.getByLabel("Kind").selectOption({ label: kind });
      await form.getByLabel("Reason").fill(reason);
      await form.getByRole("button", { name: "Save" }).click();
      await form.waitFor({ state: "detached", timeout: 10000 });
    };
    await addField(
      "threshold",
      "queen cells seen",
      "Assumption",
      "Not yet observed in this apiary.",
    );
    await addField("notify", "same day", "Guard", "A swarm leaves within days.");
    const connectByHand = async (title, portName, label) => {
      await revealNode(page, title);
      const panel = await rightTab(page, "Inspector");
      const row = panel.getByRole("listitem", { name: "Port " + portName });
      const options = await row
        .getByRole("combobox", { name: "Connect " + portName + " to" })
        .locator("option")
        .allInnerTexts();
      const pick = options.find((o) => o.startsWith(label));
      if (!pick) return options;
      await row
        .getByRole("combobox", { name: "Connect " + portName + " to" })
        .selectOption({ label: pick });
      await row.getByRole("button", { name: "Connect " + portName }).click();
      await delay(600);
      return options;
    };
    await connectByHand("Hive frames", "items", "Colony matcher · in0");
    await revealNode(page, "Colony matcher");
    inspector = await rightTab(page, "Inspector");
    const port = inspector.getByRole("listitem", { name: "Port issues" });
    const choices = await port
      .getByRole("combobox", { name: "Connect issues to" })
      .locator("option")
      .allInnerTexts();
    const target = choices.find((c) => c.startsWith("Colony check"));
    if (target) {
      await port
        .getByRole("combobox", { name: "Connect issues to" })
        .selectOption({ label: target });
      await port.getByRole("button", { name: "Connect issues" }).click();
      await delay(600);
    }
    const tests = await bottomTab(page, "Tests");
    await tests.getByRole("button", { name: "Add case" }).click();
    const form = page.getByRole("form", { name: "Add case" });
    await form.getByLabel("Title").fill("Weekly inspections");
    await form.getByLabel("Assertion").selectOption({ label: "Value" });
    await form.getByLabel("Node").selectOption({ label: "Inspection cadence" });
    await form.getByLabel("Field").fill("interval");
    await form.getByLabel("Expected").fill("7");
    await form.getByRole("button", { name: "Save case" }).click();
    await form.waitFor({ state: "detached", timeout: 10000 });
    b = await state();
    const swarm = nodeBy(b, "Swarm alert");
    const assumption = b.records.find((r) => r.node === swarm.id && r.field === "threshold");
    const guard = b.records.find((r) => r.node === swarm.id && r.field === "notify");
    const counts = await statusCounts(page);
    // docs/engine.md: an explicit assumption is an agent-origin hypothesis, shown as "Assumption".
    step(
      "by hand: an assumption (source Assumption) and a guard (source User), two cables, a passing value case",
      assumption?.kind === "assumption" &&
        assumption.origin === "agent" &&
        guard?.kind === "guard" &&
        guard.origin === "direct" &&
        b.edges.length === 3 &&
        b.cases.length === 1 &&
        counts.passed >= 1 &&
        counts.failed === 0,
      {
        assumption: assumption && [assumption.kind, assumption.origin],
        guard: guard && [guard.kind, guard.origin],
        decision: [decision.kind, decision.origin],
        edges: b.edges.map((e) => e.out + "→" + e.inlet),
        cases: b.cases.length,
        counts: counts.text,
        choices,
      },
    );
    it.check(
      "a blank project in an invented domain gets features, decisions, assumptions, connections and checks, by hand and with Instruct",
      steps.every((s) => s.ok),
      "every step stored",
      steps,
    );

    // ---- rename, move and fold keep IDs ------------------------------------------------------
    const ids0 = JSON.stringify({
      nodes: b.nodes.map((n) => n.id).sort(),
      edges: b.edges.map((e) => [e.id, e.from, e.to]).sort(),
      records: b.records.map((r) => [r.id, r.node]).sort(),
      cases: b.cases.map((c) => [c.id, c.node]),
    });
    await revealNode(page, "Colony matcher");
    await renameInInspector(page, "Brood matcher");
    await delay(400);
    await instruct(page, "rename Swarm alert to Swarm warning");
    await dragCard(page, "Hive frames", "source", 60, 260);
    await delay(500);
    await card(page, "Inspection cadence", "feature")
      .getByRole("button", { name: "Fold Inspection cadence" })
      .click();
    await delay(500);
    await instruct(page, "fold Colony check");
    const b2 = await state();
    const ids1 = JSON.stringify({
      nodes: b2.nodes.map((n) => n.id).sort(),
      edges: b2.edges.map((e) => [e.id, e.from, e.to]).sort(),
      records: b2.records.map((r) => [r.id, r.node]).sort(),
      cases: b2.cases.map((c) => [c.id, c.node]),
    });
    const frames0 = nodeBy(b, "Hive frames");
    const frames1 = b2.nodes.find((n) => n.id === frames0.id);
    it.check(
      "rename (Inspector and Instruct), move (drag) and fold (button and Instruct) keep every ID and cable",
      ids0 === ids1 &&
        !!nodeBy(b2, "Brood matcher") &&
        !!nodeBy(b2, "Swarm warning") &&
        (frames1.x !== frames0.x || frames1.y !== frames0.y) &&
        nodeBy(b2, "Inspection cadence").folded &&
        nodeBy(b2, "Colony check").folded,
      "same IDs; titles, position and folding changed",
      {
        sameIds: ids0 === ids1,
        moved: [frames0.x, frames0.y, "→", frames1.x, frames1.y],
        folded: b2.nodes.filter((n) => n.folded).map((n) => n.title),
      },
    );

    // ---- the history -------------------------------------------------------------------------
    const history = (await result(page, "project.history", { project, limit: 100 })).changes;
    const changes = await bottomTab(page, "Changes");
    const list = changes.getByRole("list", { name: "Changes, newest first" });
    await list.waitFor({ timeout: 10000 });
    const rows = list.locator("li.review-change");
    const shownCount = await rows.count();
    const viaWords = { direct: "Direct edit", instruction: "Instruction" };
    const viaRows = [];
    const diffRows = [];
    for (let i = 0; i < Math.min(shownCount, history.length); i++) {
      const c = history[i];
      const row = rows.nth(i);
      const via = (await row.locator(".review-via").innerText()).trim();
      viaRows.push({ summary: c.summary, stored: c.via, shown: via });
      await row.getByRole("button", { name: "Show what changed: " + c.summary }).click();
      const detail = row.locator(".review-detail");
      await detail.locator(".review-diff, p").first().waitFor({ timeout: 10000 });
      await delay(150);
      const shown = (
        await detail
          .locator("li.review-diff")
          .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))
      ).sort();
      const layoutText = await detail.innerText();
      const layout = Number(
        /Position or folding (?:also )?changed on (\d+)/.exec(layoutText)?.[1] ?? 0,
      );
      const stored = await result(page, "project.change", { project, id: c.id });
      const mine = differences(stored.before, stored.after);
      diffRows.push({
        summary: c.summary,
        via: c.via,
        same: JSON.stringify(shown) === JSON.stringify(mine.entries) && layout === mine.layout,
        shown,
        stored: mine.entries,
        layout: [layout, mine.layout],
      });
      await row.getByRole("button", { name: "Hide what changed: " + c.summary }).click();
    }
    const instructions = history.filter((c) => c.via === "instruction").length;
    const direct = history.filter((c) => c.via === "direct").length;
    it.check(
      "the history tells an instruction from a hand edit, in the store and in the window",
      instructions === 5 &&
        direct === 12 &&
        viaRows.every((r) => r.shown === (viaWords[r.stored] ?? r.shown)) &&
        shownCount === history.length,
      { instructions: 5, handEdits: 12, shownWordMatchesStored: true },
      {
        instructions,
        direct,
        other: history.filter((c) => !["instruction", "direct"].includes(c.via)).map((c) => c.via),
        rows: shownCount,
        history: history.length,
        mismatched: viaRows.filter((r) => r.shown !== (viaWords[r.stored] ?? r.shown)),
      },
    );
    // Each change's after is the next change's before: the stored chain has no hole.
    let chain = true;
    for (let i = 0; i + 1 < history.length; i++) {
      const newer = await result(page, "project.change", { project, id: history[i].id });
      const older = await result(page, "project.change", { project, id: history[i + 1].id });
      if (JSON.stringify(older.after) !== JSON.stringify(newer.before)) chain = false;
    }
    const last = await result(page, "project.change", { project, id: history[0].id });
    it.check(
      "the change shown (Changes, Show what changed) equals the change stored, for every change",
      diffRows.every((d) => d.same) && chain && JSON.stringify(last.after) === JSON.stringify(b2),
      "every shown diff equals an independent diff of the stored before and after; the chain is whole",
      {
        compared: diffRows.length,
        differing: diffRows.filter((d) => !d.same),
        chain,
        lastIsCurrent: JSON.stringify(last.after) === JSON.stringify(b2),
      },
    );
  } finally {
    await quit(run);
  }
  return it.settle();
}
