// The menu of a file (docs/desktop.md section 12.2), the same in the tree and on the map.
import { act, askHost } from "../bridge.ts";
import { AGENTS, type MenuRow } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { useLoaded } from "../state/loaded.ts";
import { orSay } from "../state/problem.ts";
import { useHostReady } from "../state/shell.ts";
import type { AppEvent } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import { useRecorded } from "./data/index.ts";
import { openDialog, openHistory, showReach } from "./state.ts";
import { onceOf, type Timeline } from "./timeline/calc/index.ts";

/** Opens a file of the project in the person's editor. */
export function openInEditor(path: string, line?: number): void {
  const { project } = useRecorded.getState();
  if (project !== null) void orSay(act({ do: "edit", project, path, line }));
}

/** The check the person started that runs now: one at a time in a project. */
const ownCheck = onceOf(
  ({ events }: Timeline): AppEvent | null =>
    events.findLast(
      ({ kind, until, call, actor }) =>
        kind === "check" && until === null && call === null && actor === "person",
    ) ?? null,
);

/** The rows for `path`. Give them to a menu that is open or may open next: they ask the host. */
export function useFileRows(path: string | null): MenuRow[] {
  const project = useRecorded((recorded) => recorded.project);
  const checked = useRecorded((recorded) => recorded.checked);
  const running = useRecorded(({ model }) => ownCheck(model)?.id ?? null);
  const ready = useHostReady();
  const asked = project === null || path === null ? null : { project, path };
  const { data: check } = useLoaded("check.command", asked, { changed: checked });
  if (project === null || path === null) return [];

  const give = (agent: Tool | "both") => () => openDialog({ kind: "task", file: path, agent });
  const agentRow = (agent: Tool): MenuRow => ({
    id: agent,
    text: AGENTS[agent].name,
    agent,
    onChoose: give(agent),
  });
  const change = () => crypto.randomUUID();
  return [
    {
      kind: "more",
      id: "task",
      text: t("pro.file.task"),
      icon: "plus",
      off: !ready,
      rows: [
        agentRow("claude-code"),
        agentRow("codex"),
        { kind: "line", id: "or" },
        { id: "both", text: t("pro.file.both"), icon: "split", onChoose: give("both") },
      ],
    },
    { id: "reach", text: t("pro.file.reach"), icon: "reach", onChoose: () => showReach(path) },
    {
      id: "history",
      text: t("pro.file.history"),
      icon: "history",
      onChoose: () => openHistory(path),
    },
    running === null
      ? {
          id: "check",
          text: t(check?.whole ? "pro.file.checkAll" : "pro.file.check"),
          icon: "flask",
          off: !ready || !check,
          onChoose: () => void orSay(askHost("check.run", { project, path, change: change() })),
        }
      : {
          id: "stopCheck",
          text: t("pro.file.stopCheck"),
          icon: "stop",
          off: !ready,
          onChoose: () => void orSay(askHost("check.stop", { event: running, change: change() })),
        },
    { kind: "line", id: "outside" },
    {
      id: "editor",
      text: t("pro.file.editor"),
      icon: "open",
      keys: "Enter",
      onChoose: () => openInEditor(path),
    },
    {
      id: "copy",
      text: t("pro.file.copy"),
      icon: "copy",
      onChoose: () => void act({ do: "copy", text: path }),
    },
  ];
}
