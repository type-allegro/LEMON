// The scenarios of the stand-in agents of the demo (docs/extension.md section 7.9): the same work the
// prompts of the task ask of the real agents, as its standins/scenarios.json tells it with the files
// of standins/files (README.md). Synthetic: no model is called.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const report = (kind, text, items) => ({
  mcp: { tool: "report_step", arguments: { kind, text, ...(items ? { items } : {}) } },
});

/** The short forms of a scenario, written out as the stand-in agents read them. */
export function written(actions, files) {
  const text = (from, path) => readFileSync(join(files, from, path), "utf8");
  let items = [];
  return actions.flatMap((action) => {
    if (action.plan) {
      items = action.items ?? items;
      const state = (i) =>
        i < action.done ? "completed" : i === action.done ? "in_progress" : "pending";
      return report(
        "plan",
        action.plan,
        items.map((item, i) => ({ text: item, status: state(i) })),
      );
    }
    if (action.step) return report(action.step, action.text);
    if (action.from)
      return { write: { path: action.write, text: text(action.from, action.write) } };
    if (action.bash && action.description) {
      const { bash: command, description } = action;
      return [{ approve: { tool: "Bash", input: { command, description } } }, { run: command }];
    }
    return action;
  });
}

/** Writes every scenario where the launchers of setup.mjs read them. */
export function writeScenarios(folder, task) {
  for (const [name, actions] of Object.entries(task.scenarios)) {
    const all = written(actions, task.files);
    // The stand-in of cursor-agent takes the play whose words are in the prompt it is given.
    const scenario =
      name === "cursor-agent"
        ? { plays: [{ match: task.names.cursor.heading, actions: all }] }
        : all;
    writeFileSync(join(folder, `${name}.json`), JSON.stringify(scenario, null, 2));
  }
}
