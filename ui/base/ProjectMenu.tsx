import { t } from "../l10n/index.ts";
import { useData, useProject } from "../state/data.ts";
import { decide } from "../state/decide.ts";
import { runCommand, useOffered } from "../state/keys.ts";
import { useHostReady } from "../state/shell.ts";
import { useView } from "../state/view.ts";
import { Icon } from "./Icon.tsx";
import { ProductName } from "./Logo.tsx";
import { Menu, type MenuRow } from "./Menu.tsx";

/** What `Remove from this list` is known as, for the line that says why it was refused. */
export const FORGET = "project.forget";

/**
 * The name of the project on screen, with every project whose conversations called LEMON, the newest
 * call first (docs/desktop.md section 5.8). Without a project it is the name of the product.
 */
export function ProjectMenu() {
  const project = useProject();
  const projects = useData((data) => data.projects);
  const pro = useView((view) => view.mode === "pro");
  const ready = useHostReady();
  const openFolder = useOffered("openFolder");
  const newTask = useOffered("newTask");
  const plans = useOffered("plans");
  if (!project) return <ProductName />;

  const newest = projects.toSorted((a, b) => b.called - a.called);
  const command = (id: string, text: string, icon: "open" | "plus", keys: string): MenuRow => ({
    id,
    text,
    icon,
    keys,
    off: !(id === "newTask" ? newTask : openFolder) || !ready,
    onChoose: () => void runCommand(id),
  });
  const rows: MenuRow[] = [
    ...newest.map(({ id, name, above, waiting }): MenuRow => ({
      id,
      text: name,
      icon: "folder",
      chosen: id === project.id,
      waiting,
      // Two projects with one name are told apart by the folder above.
      end:
        above === null ? undefined : (
          <small className="ui-menu-note ui-project-above">{above}</small>
        ),
      onChoose: () => useView.getState().showProject(id),
    })),
    { kind: "line", id: "line" },
    // Both begin work in the app, which only Pro does.
    ...(pro || openFolder
      ? [command("openFolder", t("app.project.openFolder"), "open", "Ctrl O")]
      : []),
    ...(pro || newTask ? [command("newTask", t("app.project.newTask"), "plus", "Ctrl N")] : []),
    // Pro offers it while the project has a plan that was replaced or finished (section 12.9).
    ...(plans
      ? [
          {
            id: "plans",
            text: t("decisions.plans.open"),
            icon: "history",
            onChoose: () => void runCommand("plans"),
          } as const,
        ]
      : []),
    {
      kind: "more",
      id: "remove",
      text: t("app.project.remove"),
      icon: "x",
      off: !ready,
      rows: newest.map(({ id, name }) => ({
        id,
        text: name,
        icon: "folder",
        onChoose: () => void decide(FORGET, "call.forget", { project: id }),
      })),
    },
  ];
  return (
    <Menu rows={rows} width={pro ? 224 : 268} shift={-6} gap={3}>
      <button
        type="button"
        className="ui-pull"
        aria-label={t("app.project", { name: project.name })}
        data-tip={project.root}
      >
        <span className="ui-cut">{project.name}</span>
        <Icon name="down" size={13} />
      </button>
    </Menu>
  );
}
