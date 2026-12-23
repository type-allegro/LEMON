import type { Command } from "../commands";
import type { Extension } from "../extensions";
import { openAssumptions, type AppStore } from "../store";
import { Changes } from "./Changes";
import { Decisions } from "./Decisions";
import { Impact, suggestButtonId } from "./Impact";
import { getReview } from "./state";
import "./review.css";

function commands(store: AppStore): Command[] {
  // Starts listening to the store now, so the Impact panel can say when its preview was dropped.
  getReview(store);
  return [
    {
      id: "review.impact",
      title: "Preview Impact",
      keys: ["I"],
      run() {
        store.getState().showPanel("bottom", "impact");
        // The panel mounts after this call, so focus its first control on the next frame.
        if (typeof requestAnimationFrame === "function")
          requestAnimationFrame(() => document.getElementById(suggestButtonId)?.focus());
      },
      enabled: () => !!store.getState().project,
      reason: "Open a project first.",
    },
  ];
}

/** Reviewing a correction: impact preview, decisions with their source, and change history. */
export const review: Extension = {
  id: "review",
  panels: [
    { id: "changes", title: "Changes", region: "bottom", component: Changes },
    { id: "impact", title: "Impact", region: "bottom", component: Impact },
    {
      id: "decisions",
      title: "Decisions",
      region: "right",
      component: Decisions,
      count: (app) => (app.project ? openAssumptions(app.project.blueprint).length : null),
    },
  ],
  commands,
  menus: [{ label: "Run", items: [{ command: "review.impact" }] }],
};
