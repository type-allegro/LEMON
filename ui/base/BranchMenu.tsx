import type { Tool } from "../../shared/journal.ts";
import { act } from "../bridge.ts";
import { t } from "../l10n/index.ts";
import { useProject } from "../state/data.ts";
import { Icon } from "./Icon.tsx";
import { AgentMarks } from "./Logo.tsx";
import { Menu, type MenuRow } from "./Menu.tsx";
import { Rule } from "./Pane.tsx";
import { Cut } from "./Tooltip.tsx";

/** A copy of the project that running work writes in. */
export interface RunningCopy {
  id: string;
  branch: string;
  /** Who works in it. */
  agents: readonly Tool[];
}

export interface BranchMenuProps {
  copies?: readonly RunningCopy[];
  /** Opens the changes of a copy. */
  onCopy?: (copy: RunningCopy) => void;
}

/** The branch of the project's folder, with the copies of running work (section 12.1). */
export function BranchMenu({ copies = [], onCopy }: BranchMenuProps) {
  const project = useProject();
  if (!project || project.branch === null) return null;
  const { branch, name } = project;
  const rows: MenuRow[] = [
    {
      id: "folder",
      // As the button that opened the menu: the branch, and behind it whose folder it is.
      text: branch,
      note: name,
      chosen: true,
      onChoose: () => {},
    },
    ...copies.map((copy): MenuRow => ({
      id: `copy.${copy.id}`,
      text: copy.branch,
      icon: "copy",
      end: <AgentMarks agents={copy.agents} />,
      onChoose: () => onCopy?.(copy),
    })),
    { kind: "line", id: "line" },
    {
      id: "copyName",
      text: t("app.branch.copyName"),
      icon: "copy",
      onChoose: () => void act({ do: "copy", text: branch }),
    },
  ];
  return (
    <span className="ui-title-branch">
      <Rule />
      <Menu rows={rows} gap={3} shift={-3} width={260}>
        <button
          type="button"
          className="ui-pull ui-pull-branch"
          aria-label={t("app.branch", { name: branch })}
        >
          <Icon name="branch" size={13} />
          <code className="ui-cut">
            <Cut>{branch}</Cut>
          </code>
          <Icon name="down" size={13} />
        </button>
      </Menu>
    </span>
  );
}
