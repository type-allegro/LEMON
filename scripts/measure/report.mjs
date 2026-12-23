// The suggested targets and the Markdown summary. Both read the report object that measure.mjs
// builds. A metric that failed is { failed: reason } and is shown as "failed", never as a number.

const isFailed = (value) => !value || (typeof value === "object" && "failed" in value);
const reasonOf = (value) => (value && value.failed) || "not measured";

const FRAME_TARGET_MS = 16.7;
const OPEN_TARGET_MS = 1000;
const SELECT_TARGET_MS = 50;

function row(id, description, limit, scene, value, unit = "ms") {
  if (isFailed(value))
    return {
      id,
      description,
      limit,
      scene,
      status: "failed",
      measured: null,
      unit,
      reason: reasonOf(value),
    };
  // Compared at the precision the table shows, so a 60 Hz frame of 16.66 ms meets 16.7.
  const shown = Number(value.toFixed(1));
  return {
    id,
    description,
    limit,
    scene,
    status: shown <= limit ? "met" : "missed",
    measured: value,
    unit,
  };
}

/** Every suggested target as met or missed, with the measured value. */
export function evaluateTargets(report) {
  const out = [];
  for (const [count, scene] of Object.entries(report.scenes)) {
    if (isFailed(scene.build)) {
      for (const id of ["open", "select-fitted", "select-zoom100"])
        out.push(row(`${id}@${count}`, id, null, count, scene.build));
      continue;
    }
    out.push(
      row(
        `open@${count}`,
        "Project open, median",
        OPEN_TARGET_MS,
        count,
        scene.open?.median ?? scene.open,
      ),
    );
    for (const view of ["fitted", "zoom100"])
      out.push(
        row(
          `select-${view}@${count}`,
          `Node selection, median, ${view}`,
          SELECT_TARGET_MS,
          count,
          scene.views?.[view]?.selection?.median ?? scene.views?.[view]?.selection,
        ),
      );
    if (Number(count) === 100)
      for (const view of ["fitted", "zoom100"])
        for (const action of ["pan", "zoom", "drag"])
          out.push(
            row(
              `frame-${action}-${view}@100`,
              `Frame time median while ${action === "zoom" ? "zooming" : action === "pan" ? "panning" : "dragging"}, ${view}`,
              FRAME_TARGET_MS,
              count,
              scene.views?.[view]?.[action]?.median ?? scene.views?.[view]?.[action],
            ),
          );
    if (Number(count) === 1000) {
      const parts = [];
      let state = "reported";
      for (const view of ["fitted", "zoom100"])
        for (const action of ["pan", "zoom", "drag"]) {
          const stat = scene.views?.[view]?.[action];
          if (isFailed(stat)) {
            state = "failed";
            parts.push(`${view} ${action}: failed`);
          } else
            parts.push(
              `${view} ${action}: median ${stat.median} ms, ${stat.over33} of ${stat.frames} frames over 33 ms`,
            );
        }
      out.push({
        id: "explore@1000",
        description: "1,000 nodes can be explored (no number is set; this is what was measured)",
        limit: null,
        scene: count,
        status: state === "failed" ? "failed" : "reported",
        measured: parts.join("; "),
        unit: "",
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Markdown

const cell = (value, unit = "") => {
  if (value === null || value === undefined) return "n/a";
  if (isFailed(value)) return "failed: " + reasonOf(value);
  return String(value) + unit;
};
const table = (head, rows) =>
  [
    "| " + head.join(" | ") + " |",
    "| " + head.map(() => "---").join(" | ") + " |",
    ...rows.map((r) => "| " + r.join(" | ") + " |"),
  ].join("\n");
const summary = (s) => (isFailed(s) ? cell(s) : `${s.median} / ${s.p95} / ${s.worst}`);
const frameSummary = (s) =>
  isFailed(s) ? cell(s) : `${s.median} / ${s.p95} / ${s.worst} / ${s.over33}`;

export function markdown(report) {
  const env = report.environment ?? {};
  const lines = ["# LEMON measurement", ""];
  lines.push(
    `Measured ${report.startedAt}, ${report.durationSeconds ?? "?"} s. Commit ${env.commit?.sha?.slice(0, 10) ?? "unknown"}${env.commit?.dirty ? " (tracked files changed)" : ""}.`,
    "",
  );
  lines.push(
    table(
      ["Machine", ""],
      [
        [
          "Operating system",
          `${env.os?.version ?? env.platform ?? "?"} ${env.os?.release ?? ""} (build ${env.os?.build ?? "?"}), ${env.arch ?? "?"}`,
        ],
        ["CPU", `${env.cpu?.model ?? "?"}, ${env.cpu?.logicalCores ?? "?"} logical cores`],
        ["Memory", `${env.memoryGiB ?? "?"} GiB`],
        [
          "GPU",
          env.gpu
            ? `${env.gpu.name ?? "?"}, acceleration ${env.gpu.accelerated ? "on" : "off"} (compositing ${env.gpu.compositing}, rasterization ${env.gpu.rasterization})`
            : "n/a",
        ],
        [
          "Display",
          env.display
            ? `${env.display.width}x${env.display.height}, scale ${env.display.scaleFactor}, ${env.display.refreshRate ?? "?"} Hz`
            : "n/a",
        ],
        [
          "Electron / Chromium / app",
          `${env.electron ?? "?"} / ${env.chromium ?? "?"} / ${env.appVersion ?? "?"}`,
        ],
        ["Host build", `${env.host?.mode ?? "?"} (${env.host?.program ?? "?"})`],
        [
          "OS sandbox",
          env.osSandbox
            ? `${env.osSandbox.mode} (app reports ${env.osSandbox.reportedByApp})`
            : "n/a",
        ],
        ["Install size", "null (not measured here)"],
      ],
    ),
    "",
  );

  const cold = report.coldStart;
  lines.push("## Cold start", "");
  if (isFailed(cold)) lines.push(cell(cold), "");
  else
    lines.push(
      table(
        ["From process spawn to", "median ms", "worst ms", "runs"],
        [
          ["the first window", cold.firstWindowMs.median, cold.firstWindowMs.worst, cold.runs],
          [
            "the status bar saying Connected",
            cold.connectedMs.median,
            cold.connectedMs.worst,
            cold.runs,
          ],
        ],
      ),
      "",
    );

  const scenes = Object.entries(report.scenes);
  lines.push("## Scenes", "");
  const sceneRows = [
    ["Nodes", (s) => s.nodes],
    ["Edges", (s) => s.edges ?? "n/a"],
    [
      "Kinds",
      (s) =>
        s.kinds
          ? Object.entries(s.kinds)
              .filter(([, n]) => n)
              .map(([k, n]) => `${k} ${n}`)
              .join(", ")
          : "n/a",
    ],
    [
      "Visible nodes, fitted (rendered)",
      (s) =>
        s.views?.fitted?.counts
          ? `${s.views.fitted.counts.visible} (${s.views.fitted.counts.rendered})`
          : "n/a",
    ],
    [
      "Visible nodes, 100% (rendered)",
      (s) =>
        s.views?.zoom100?.counts
          ? `${s.views.zoom100.counts.visible} (${s.views.zoom100.counts.rendered})`
          : "n/a",
    ],
    [
      "Project open, ms median / worst",
      (s) => (isFailed(s.open) ? cell(s.open) : `${s.open.median} / ${s.open.worst}`),
    ],
    ["Selection fitted, ms median / p95 / worst", (s) => summary(s.views?.fitted?.selection)],
    ["Selection 100%, ms median / p95 / worst", (s) => summary(s.views?.zoom100?.selection)],
    ["Memory after open, MB (app + host = sum)", (s) => mem(s.memoryAfterOpen)],
    ["Memory after the scene, MB", (s) => mem(s.memoryAfterScene)],
  ];
  const mem = (m) => (isFailed(m) ? cell(m) : `${m.appTotalMB} + ${m.hostTotalMB} = ${m.sumMB}`);
  lines.push(
    table(
      ["", ...scenes.map(([n]) => n + " nodes")],
      sceneRows.map(([name, get]) => [name, ...scenes.map(([, s]) => get(s))]),
    ),
    "",
  );

  lines.push("## Frame times (ms: median / p95 / worst / frames over 33 ms)", "");
  const frameRows = [];
  for (const [n, s] of scenes)
    for (const view of ["fitted", "zoom100"])
      frameRows.push([
        n,
        view === "fitted" ? "fitted" : "100%",
        ...["pan", "zoom", "drag"].map((a) => frameSummary(s.views?.[view]?.[a])),
      ]);
  lines.push(table(["Nodes", "View", "Panning", "Zooming", "Dragging 10"], frameRows), "");

  if (report.edits100) {
    lines.push("## 100 direct edits at 100 nodes", "");
    const e = report.edits100;
    lines.push(
      isFailed(e)
        ? cell(e)
        : `Enter to new title on the canvas, ms median / p95 / worst: ${summary(e.latency)}. Total ${e.totalMs} ms (sum of latencies ${e.sumMs} ms). Revision ${e.proof.revisionBefore} to ${e.proof.revisionAfter} (grew by ${e.proof.grewBy}); last title "${e.proof.lastStored}" is the last typed: ${e.proof.noneDropped ? "none dropped" : "DROPPED"}.`,
      "",
    );
  }
  if (report.variants100) {
    lines.push("## 100 nodes at other scales and at the minimum window", "");
    lines.push(
      table(
        [
          "Setup",
          "Page size",
          "Device pixel ratio",
          "Open ms median / worst",
          "Selection ms median / p95 / worst",
        ],
        Object.entries(report.variants100).map(([name, v]) =>
          isFailed(v)
            ? [name, cell(v), "", "", ""]
            : [
                name,
                `${v.window.innerWidth}x${v.window.innerHeight}`,
                v.window.devicePixelRatio,
                `${v.open.median} / ${v.open.worst}`,
                summary(v.selection),
              ],
        ),
      ),
      "",
    );
  }

  lines.push("## Targets (suggested, not enforced without --check)", "");
  lines.push(
    table(
      ["Target", "Scene", "Limit", "Measured", "Result"],
      report.targets.map((t) => [
        t.description,
        t.scene + " nodes",
        t.limit === null ? "none" : `${t.limit} ${t.unit}`,
        t.status === "failed"
          ? t.reason
          : typeof t.measured === "number"
            ? `${t.measured} ${t.unit}`
            : t.measured,
        t.status,
      ]),
    ),
    "",
  );
  if (report.failures.length) {
    lines.push(
      "## Failed steps",
      "",
      ...report.failures.map((f) => `- ${f.step}: ${f.reason}`),
      "",
    );
  }
  const left = report.leftovers;
  lines.push(
    `Left behind: ${left ? `${left.processes.length} processes, ${left.folders.length} folders` : "not checked"}.`,
  );
  return lines.join("\n");
}
