import type { NodeKind } from "../contract";
import type { HelloExtras } from "../remote";
import type { AppStore } from "./store";
import { extensions, type Extension } from "./extensions";

/**
 * One action of the app. Menus, shortcuts and the command field all read this registry,
 * so a title, a key or an enabled state can only be defined here.
 */
export interface Command {
  id: string;
  title: string;
  /** Chords as `chordOf` writes them, for example "Ctrl+K" or "C". The first one is shown. */
  keys: readonly string[];
  run(): void | Promise<void>;
  enabled(): boolean;
  /** Shown as the tooltip while the command is disabled. */
  reason?: string;
}

export interface MenuEntry {
  /** A command ID from the registry. */
  command: string;
}
export interface Menu {
  label: string;
  /** `"-"` is a separator. */
  items: readonly (MenuEntry | "-")[];
}

const adding: readonly [NodeKind, string][] = [
  ["source", "Add Source"],
  ["resolver", "Add Resolver"],
  ["gallery", "Add Gallery"],
  ["check", "Add Check"],
  ["feature", "Add Feature"],
];

const builtInMenus: readonly Menu[] = [
  {
    label: "File",
    items: [
      { command: "file.new" },
      { command: "file.open" },
      "-",
      { command: "file.export" },
      "-",
      { command: "file.close" },
    ],
  },
  {
    label: "Edit",
    items: [
      { command: "edit.undo" },
      { command: "edit.redo" },
      "-",
      { command: "edit.selectAll" },
      { command: "edit.remove" },
      "-",
      { command: "edit.instruct" },
    ],
  },
  {
    label: "View",
    items: [
      { command: "view.left" },
      { command: "view.right" },
      { command: "view.bottom" },
      "-",
      { command: "view.split" },
      { command: "view.search" },
      "-",
      { command: "view.density" },
      { command: "view.theme" },
      "-",
      { command: "view.zoomIn" },
      { command: "view.zoomOut" },
      { command: "view.fit" },
      "-",
      { command: "view.commandField" },
    ],
  },
  {
    label: "Graph",
    items: [
      ...adding.map(([kind]) => ({ command: "graph.add." + kind })),
      "-",
      { command: "graph.fold" },
      { command: "view.fit" },
    ],
  },
  { label: "Run", items: [{ command: "run.tests" }] },
  { label: "Help", items: [{ command: "help.shortcuts" }] },
];

/** Built-in menus with every extension's items appended. A new label becomes a menu before Help. */
export function mergeMenus(base: readonly Menu[], added: readonly Extension[]): Menu[] {
  const out = base.map((menu) => ({ label: menu.label, items: [...menu.items] }));
  for (const menu of added.flatMap((e) => e.menus ?? [])) {
    const existing = out.find((m) => m.label === menu.label);
    if (existing)
      existing.items.push(...(existing.items.length ? ["-" as const] : []), ...menu.items);
    else out.splice(Math.max(0, out.length - 1), 0, { label: menu.label, items: [...menu.items] });
  }
  return out;
}

/** The menu bar. Every item names a command, nothing else. */
export const menus: readonly Menu[] = mergeMenus(builtInMenus, extensions);

/** The host methods a built-in command sends. The host must list all of them in `hello.methods`. */
const needs: Record<string, readonly string[]> = {
  "file.new": ["project.create"],
  "file.open": ["project.open"],
  "file.export": ["project.export"],
  "edit.undo": ["project.revert"],
  "edit.redo": ["project.revert"],
  "edit.remove": ["project.edit"],
  "edit.instruct": ["project.edit"],
  "graph.fold": ["project.edit"],
  "run.tests": ["project.open"],
  ...Object.fromEntries(adding.map(([kind]) => ["graph.add." + kind, ["project.edit"]])),
};
/** The built-in commands that change the project on the host. While the host is away they are off. */
const writes = new Set([
  "file.new",
  "edit.undo",
  "edit.redo",
  "edit.remove",
  "edit.instruct",
  "graph.fold",
  ...adding.map(([kind]) => "graph.add." + kind),
]);

const unsupported = "This host does not support it.";

/**
 * Adds what every built-in command shares: it is off while the host is away (with the sentence
 * that says so) and when the host lists its methods and a needed one is missing.
 */
function guarded(command: Command, store: AppStore): Command {
  const away = () => (writes.has(command.id) ? store.getState().away : null);
  const missing = () => {
    const connection = store.getState().connection;
    const listed =
      connection.status === "ready" ? (connection.info as Partial<HelloExtras>).methods : undefined;
    // A host that sends no list, or an empty one, is not asked: the host still refuses what it lacks.
    if (!Array.isArray(listed) || !listed.length) return false;
    return (needs[command.id] ?? []).some((method) => !listed.includes(method));
  };
  return {
    ...command,
    enabled: () => !away() && !missing() && command.enabled(),
    get reason() {
      return away() ?? (missing() ? unsupported : command.reason);
    },
  };
}

/** Builds the registry over one store: the built-in commands, then every extension's. */
export function createCommands(store: AppStore): Command[] {
  return [
    ...builtInCommands(store).map((command) => guarded(command, store)),
    ...extensions.flatMap((e) => e.commands?.(store) ?? []),
  ];
}

/** `enabled` reads the store when it is called. */
function builtInCommands(store: AppStore): Command[] {
  const s = () => store.getState();
  const open = () => !!s().project;
  const ready = () => s().connection.status === "ready";
  const hasSelection = () => s().selection.length > 0;
  const needProject = "Open a project first.";
  const needSelection = "Select a node first.";

  return [
    {
      id: "file.new",
      title: "New Project",
      keys: ["Ctrl+N"],
      run: () => s().openDialog({ kind: "newProject" }),
      enabled: ready,
      reason: "Connect to the host first.",
    },
    {
      id: "file.open",
      title: "Open Project",
      keys: ["Ctrl+O"],
      run: () => s().openDialog({ kind: "command", scope: "projects" }),
      enabled: ready,
      reason: "Connect to the host first.",
    },
    {
      id: "file.export",
      title: "Export Blueprint",
      keys: [],
      run: () => s().exportBlueprint(),
      enabled: open,
      reason: needProject,
    },
    {
      id: "file.close",
      title: "Close Window",
      keys: [],
      run: () => s().env.windowAction("close"),
      enabled: () => true,
    },
    {
      id: "edit.undo",
      title: "Undo",
      keys: ["Ctrl+Z"],
      run: async () => void (await s().undo()),
      enabled: () => s().undoable.length > 0,
      reason: "Nothing to undo.",
    },
    {
      id: "edit.redo",
      title: "Redo",
      keys: ["Ctrl+Shift+Z"],
      run: async () => void (await s().redo()),
      enabled: () => s().redoable.length > 0,
      reason: "Nothing to redo.",
    },
    {
      id: "edit.selectAll",
      title: "Select All",
      keys: ["Ctrl+A"],
      run: () => s().selectAll(),
      enabled: () => !!s().project?.blueprint.nodes.length,
      reason: "There are no nodes.",
    },
    {
      id: "edit.remove",
      title: "Remove Selection",
      keys: ["Delete"],
      run: () => s().removeSelection(),
      enabled: hasSelection,
      reason: needSelection,
    },
    {
      id: "edit.instruct",
      title: "Instruct",
      keys: ["Ctrl+I"],
      run: () => s().openDialog({ kind: "instruct" }),
      enabled: open,
      reason: needProject,
    },
    {
      id: "view.left",
      title: "Toggle Left Panel",
      keys: ["Ctrl+B"],
      run: () => s().toggle("left"),
      enabled: () => true,
    },
    {
      id: "view.right",
      title: "Toggle Right Panel",
      keys: ["Ctrl+Alt+B"],
      run: () => s().toggle("right"),
      enabled: () => true,
    },
    {
      id: "view.bottom",
      title: "Toggle Bottom Panel",
      keys: ["Ctrl+J"],
      run: () => s().toggle("bottom"),
      enabled: () => true,
    },
    {
      id: "view.split",
      title: "Code Split",
      keys: ["S"],
      run: () => s().toggleSplit(),
      enabled: open,
      reason: needProject,
    },
    {
      id: "view.search",
      title: "Search",
      keys: ["Ctrl+Shift+F"],
      run: () => s().showSearch(),
      enabled: () => true,
    },
    {
      id: "view.density",
      title: "Toggle Density",
      keys: ["D"],
      run: () => s().toggleDensity(),
      enabled: () => true,
    },
    {
      id: "view.theme",
      title: "Toggle Theme",
      keys: [],
      run: () => s().toggleTheme(),
      enabled: () => true,
    },
    {
      id: "view.zoomIn",
      title: "Zoom In",
      keys: ["+", "="],
      run: () => s().zoomBy(1.2),
      enabled: open,
      reason: needProject,
    },
    {
      id: "view.zoomOut",
      title: "Zoom Out",
      keys: ["-"],
      run: () => s().zoomBy(1 / 1.2),
      enabled: open,
      reason: needProject,
    },
    {
      id: "view.fit",
      title: "Fit",
      keys: ["0"],
      run: () => s().fit(),
      enabled: open,
      reason: needProject,
    },
    {
      id: "view.commandField",
      title: "Command Field",
      keys: ["Ctrl+K"],
      run: () => {
        const dialog = s().dialog;
        if (dialog?.kind === "command") s().closeDialog();
        else s().openDialog({ kind: "command", scope: "all" });
      },
      enabled: () => true,
    },
    ...adding.map(([kind, title]): Command => ({
      id: "graph.add." + kind,
      title,
      keys: [],
      run: () => s().openDialog({ kind: "addNode", nodeKind: kind, at: null }),
      enabled: open,
      reason: needProject,
    })),
    {
      id: "graph.fold",
      title: "Fold Selection",
      keys: ["C"],
      run: async () => void (await s().foldSelection()),
      enabled: hasSelection,
      reason: needSelection,
    },
    {
      id: "run.tests",
      title: "Run Tests",
      keys: [],
      run: () => s().runTests(),
      enabled: open,
      reason: needProject,
    },
    {
      id: "help.shortcuts",
      title: "Keyboard Shortcuts",
      keys: ["F1"],
      run: () => s().openDialog({ kind: "help" }),
      enabled: () => true,
    },
  ];
}
