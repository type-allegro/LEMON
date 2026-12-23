import "./runs.css";
import type { Command } from "../commands";
import type { Extension } from "../extensions";
import type { AppStore } from "../store";
import { Activity } from "./Activity";
import { DispatchDialog } from "./Dispatch";
import { Memory } from "./Memory";
import { needHost, needPreview, noRuns, hostHasRuns, unavailable } from "./model";
import { Poller } from "./Poller";
import { Sessions } from "./Sessions";
import { runsFor } from "./state";

/** Commands of the runs area over one app store. `reason` is read when the command is disabled. */
export function createRunsCommands(store: AppStore): Command[] {
  const runs = runsFor(store);
  const s = () => store.getState();
  // A panel only needs a host that has runs. What it shows without a project, or while away, it says itself.
  const panelWhy = () =>
    s().connection.status !== "ready" ? needHost : hostHasRuns(s()) ? null : noRuns;
  const make = (
    id: string,
    title: string,
    keys: string[],
    run: () => void,
    why: () => string | null,
  ): Command => ({
    id,
    title,
    keys,
    run,
    enabled: () => why() === null,
    get reason() {
      return why() ?? undefined;
    },
  });
  return [
    make(
      "runs.sessions",
      "Sessions",
      ["Shift+S"],
      () => s().showPanel("right", "sessions"),
      panelWhy,
    ),
    make(
      "runs.start",
      "Dispatch Run",
      [],
      () => runs.getState().openDialog({ mode: "start" }),
      () => unavailable(s(), { project: true }) ?? (s().preview ? null : needPreview),
    ),
    make("runs.memory", "Session Memory", ["M"], () => s().showPanel("bottom", "memory"), panelWhy),
    make("runs.activity", "Run Activity", [], () => s().showPanel("bottom", "activity"), panelWhy),
  ];
}

/** The runs area: sessions, dispatch, memory and activity of the host's runs. */
export const runs: Extension = {
  id: "runs",
  panels: [
    { id: "sessions", title: "Sessions", region: "right", component: Sessions },
    { id: "memory", title: "Memory", region: "bottom", component: Memory },
    { id: "activity", title: "Activity", region: "bottom", component: Activity },
  ],
  commands: createRunsCommands,
  menus: [
    {
      label: "Run",
      items: [
        { command: "runs.start" },
        { command: "runs.sessions" },
        { command: "runs.memory" },
        { command: "runs.activity" },
      ],
    },
  ],
  overlays: [Poller, DispatchDialog],
};
