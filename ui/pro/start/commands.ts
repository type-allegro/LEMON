// Every command of the finder (docs/desktop.md section 12.6): what the menus, the tabs, the layers and
// the bars have. One that somebody else offers is there only while it is offered.
import { MODE_NAMES } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { runCommand, useOffered } from "../../state/keys.ts";
import { usePanel, type PanelName } from "../../state/panels.ts";
import { useView } from "../../state/view.ts";
import { useFileRows } from "../file.tsx";
import {
  chooseBottom,
  chooseSide,
  chooseTab,
  openDialog,
  setLayer,
  usePro,
  type CentreTab,
  type Pro,
} from "../state.ts";
import { fileWords, type Command } from "./calc/commands.ts";
import type { Words } from "./calc/find.ts";

/** Where the name of a file stands in a sentence. No text has this character. */
export const SPOT = "\u0000";

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The words that say which file is meant, so that `store history` finds the history of the store. */
export const wordsForFile = (words: Words): Words =>
  fileWords(words, [
    t("start.find.reach", { file: SPOT }),
    t("start.find.task", { file: SPOT }),
    t("pro.file.history"),
    t("pro.file.check"),
    t("pro.file.checkAll"),
    t("pro.file.stopCheck"),
    t("pro.file.editor"),
    t("pro.file.copy"),
  ]);

/** The rows of the menu of a file. The two that lead on in LEMON are sentences about it. */
function useFileCommands(path: string | null): Command[] {
  const rows = useFileRows(path);
  if (path === null) return [];
  const file = nameOf(path);
  // What it reaches changes nothing, so it stands before the task.
  const first = rows.toSorted((a, b) => Number(b.id === "reach") - Number(a.id === "reach"));
  return first.flatMap((row): Command[] => {
    if (row.kind === "line" || row.off) return [];
    const { id, icon = "file", text } = row;
    // The window of a new task has the choice of the agent, as the rows below this one do.
    if (row.kind === "more")
      return [
        {
          ...{ id: `file.${id}`, icon, file, within: true, main: true },
          text: t("start.find.task", { file: SPOT }),
          run: () => openDialog({ kind: "task", file: path }),
        },
      ];
    const common = { id: `file.${id}`, icon, keys: row.keys, run: row.onChoose };
    if (id === "reach") {
      const said = t("start.find.reach", { file: SPOT });
      return [{ ...common, text: said, file, within: true, main: true }];
    }
    // The check of the whole project is about no file.
    return [{ ...common, text, ...(text !== t("pro.file.checkAll") && { file }) }];
  });
}

const PANEL_ICONS = { files: "pleft", side: "pright", timeline: "pbottom" } as const;

function usePanelCommand(name: PanelName): Command[] {
  const offered = useOffered(`panel.${name}`);
  if (!offered || offered.off) return [];
  return [
    {
      id: `panel.${name}`,
      icon: PANEL_ICONS[name],
      text: t(offered.on ? "start.find.closePanel" : "start.find.openPanel", {
        name: t(`app.panel.${name}`),
      }),
      keys: offered.keys,
      run: offered.run,
    },
  ];
}

/** Each tab of the workbench. A panel that is closed opens for its own. */
function useTabCommands(): Command[] {
  const side = usePanel("side") === false;
  const timeline = usePanel("timeline") === false;
  const go = (id: string, icon: Command["icon"], name: string, run: () => void): Command => ({
    ...{ id: `tab.${id}`, icon, run },
    text: t("start.find.go", { name }),
  });
  const centre = (tab: CentreTab) => () => chooseTab(tab);
  const right = (tab: Pro["side"]) => () => {
    if (side) runCommand("panel.side");
    chooseSide(tab);
  };
  const below = (tab: Pro["bottom"]) => () => {
    if (timeline) runCommand("panel.timeline");
    chooseBottom(tab);
  };
  return [
    go("map", "map", t("pro.tab.map"), centre("map")),
    go("changes", "diff", t("pro.tab.changes"), centre("changes")),
    go("decisions", "ledger", t("pro.tab.decisions"), centre("decisions")),
    go("requests", "hand", t("pro.tab.requests"), right("requests")),
    go("properties", "info", t("pro.tab.properties"), right("properties")),
    go("timeline", "clock", t("app.panel.timeline"), below("timeline")),
    go("events", "history", t("start.find.events"), below("events")),
  ];
}

const LAYERS = [
  { layer: "activity", icon: "activity", name: "start.find.activity" },
  { layer: "changes", icon: "diff", name: "pro.tab.changes" },
  { layer: "reach", icon: "reach", name: "start.find.reachLayer" },
  { layer: "checks", icon: "flask", name: "start.find.checks" },
] as const;

function useLayerCommands(): Command[] {
  const layers = usePro((pro) => pro.layers);
  return LAYERS.map(({ layer, icon, name }) => {
    const on = layers.has(layer);
    return {
      ...{ id: `layer.${layer}`, icon },
      text: t(on ? "start.find.hideLayer" : "start.find.showLayer", { name: t(name) }),
      run: () => {
        setLayer(layer, !on);
        chooseTab("map");
      },
    };
  });
}

/** One that another part of the window offers. */
function useOfferedCommand(id: string, command: Omit<Command, "id" | "run">): Command[] {
  const offered = useOffered(id);
  return !offered || offered.off
    ? []
    : [{ ...command, id, keys: offered.keys, run: () => void runCommand(id) }];
}

/** All that can be done now. `path`: the file that the words mean. */
export function useCommands(path: string | null): Command[] {
  const text = (key: Parameters<typeof t>[0]) => t(key).replace(/…$/, "");
  return [
    ...useFileCommands(path),
    ...useOfferedCommand("newTask", {
      icon: "plus",
      text: text("app.project.newTask"),
      main: true,
    }),
    ...useOfferedCommand("openFolder", {
      ...{ icon: "open", text: text("app.project.openFolder"), main: true },
    }),
    ...useOfferedCommand("compare", { icon: "split", text: t("start.find.compare") }),
    ...useOfferedCommand("apply", { icon: "merge", text: t("start.find.apply") }),
    ...useTabCommands(),
    ...useLayerCommands(),
    ...usePanelCommand("files"),
    ...usePanelCommand("side"),
    ...usePanelCommand("timeline"),
    {
      ...{ id: "plans", icon: "history", text: t("start.find.plans") },
      run: () => openDialog({ kind: "plans" }),
    },
    ...useOfferedCommand("settings", { icon: "gear", text: t("app.settings") }),
    {
      ...{ id: "mode", icon: "swap" },
      text: t("start.find.mode", { mode: MODE_NAMES.lite }),
      run: () => useView.getState().setMode("lite"),
    },
  ];
}
