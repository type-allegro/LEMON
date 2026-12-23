"use strict";
// The map scenario (docs/extension.md section 0, B11): the Project Map tab of three workspaces, one
// VS Code each (the plan's part), no agent:
// - lemon: this repository's tracked files, at module level (map-modules-*.png), and from the clusters
//   one cluster opened into its modules and one of those into its files (map-files-*.png):
//   B11/map-lemon.png, B11/map-lemon-files.png. At module level this repository has nearly the 300
//   boxes the map shows at most, so no module opens there;
// - expense-cli: a copy of samples/expense-cli at module and file level: B11/map-expense-cli.png,
//   B11/map-expense-cli-files.png;
// - clusters: a generated monorepo above 400 source files, at cluster level (map-clusters-*.png):
//   B11/map-clusters.png.
// Each frame is taken once the host's graph of that level is in the tab, and the graph is checked:
// module boxes (m:), file boxes (f:) or cluster boxes (c:).
const vscode = require("vscode");
const F = require("../flow.cjs");
const { Missing, sleep } = require("../lib.cjs");

const FILES = {
  lemon: ["B11/map-lemon.png", "B11/map-lemon-files.png"],
  "expense-cli": ["B11/map-expense-cli.png", "B11/map-expense-cli-files.png"],
  clusters: ["B11/map-clusters.png"],
};

exports.files = (d) => FILES[d.plan.part] ?? [];

/** The graph the map tab shows once the host built it for `level` (and `open`, when given). */
async function graphAt(d, level, open) {
  const ws = d.wsId;
  return d.until(
    `the map graph at ${level} level${open ? ` with ${open} open` : ""}`,
    () => {
      const controller = d.lemon.map.controllerFor(ws);
      const last = d.lemon.map.lastMessage(ws);
      const snap = controller?.snapshot();
      if (!snap || snap.level !== level || (open && !snap.open.includes(open))) return undefined;
      if (!last || last.type !== "state") return undefined;
      const graph = last.state.graph;
      return graph && graph.indexing === null && graph.nodes.length > 0 ? graph : undefined;
    },
    120_000,
    500,
  );
}

async function mapShot(d, rel, level, { open = [], expect } = {}) {
  const ws = d.wsId;
  if (!d.lemon.map.has(ws))
    await vscode.commands.executeCommand("lemon.openMap", { workspace: ws, level });
  else await d.lemon.map.receive(ws, { type: "mapLevel", level });
  let graph = await graphAt(d, level);
  // Each box is opened as a double click does; one the map refuses to open names its notice.
  for (const node of open) {
    await d.lemon.map.receive(ws, { type: "mapOpen", host: "local", workspace: ws, node });
    const notice = d.lemon.map.lastMessage(ws)?.state?.notice;
    if (notice) throw new Missing(`B11: ${node} did not open in the map: ${notice.text ?? notice}`);
    graph = await graphAt(d, level, node);
  }
  const kinds = {};
  for (const node of graph.nodes)
    kinds[node.id.split(":")[0]] = (kinds[node.id.split(":")[0]] ?? 0) + 1;
  d.log(
    `map ${rel}: level ${level}${open.length ? `, open ${open.join(", ")}` : ""}, ${graph.nodes.length} boxes (${Object.entries(
      kinds,
    )
      .map(([k, n]) => `${k}: ${n}`)
      .join(", ")}), ${graph.edges?.length ?? 0} edges`,
  );
  if (expect && !(kinds[expect] > 0))
    throw new Missing(
      `B11: the map of ${rel} at ${level} level has no ${expect}: box (boxes: ${JSON.stringify(kinds)}).`,
    );
  await F.panelShot(d, rel, "lemon.mapPanel", () => sleep(1500));
  return graph;
}

exports.run = async (d) => {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("workbench.action.closePanel");
  const part = d.plan.part;
  if (part === "lemon" || part === "expense-cli") {
    const name = part === "lemon" ? "map-lemon" : "map-expense-cli";
    const modules = await mapShot(d, `B11/${name}.png`, "module", { expect: "m" });
    if (part === "lemon") {
      // The module with the most files, and the cluster it lies in.
      const module = modules.nodes
        .filter((n) => n.id.startsWith("m:") && n.parent?.startsWith("c:"))
        .sort((a, b) => b.files - a.files)[0];
      if (!module) throw new Missing("B11: no module of this repository lies in a cluster");
      await mapShot(d, `B11/${name}-files.png`, "cluster", {
        open: [module.parent, module.id],
        expect: "f",
      });
    } else {
      await mapShot(d, `B11/${name}-files.png`, "file", { expect: "f" });
    }
  } else if (part === "clusters") {
    await mapShot(d, "B11/map-clusters.png", "cluster", { expect: "c" });
  } else {
    throw new Error(`The map scenario has no part ${part}.`);
  }
};
