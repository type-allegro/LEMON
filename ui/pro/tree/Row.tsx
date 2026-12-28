// A row of the tree. It is drawn again only when something in it is another.
import { memo, type CSSProperties } from "react";
import type { ChangedPath } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AgentMarks, Cut, Icon, names } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";

export type Change = ChangedPath["status"];
/** The contract has three letters: a file with another name was modified. */
const LETTERS: Record<Change, string> = { added: "A", modified: "M", renamed: "M", deleted: "D" };

export interface RowProps {
  path: string;
  name: string;
  depth: number;
  /** Whether a folder is open; null for a file. */
  open: boolean | null;
  change?: Change;
  agents?: readonly Tool[];
}

export const Row = memo(function Row({ path, name, depth, open, change, agents }: RowProps) {
  useLanguage();
  const isFile = open === null;
  return (
    <div
      className={names("tree-row", !isFile && "tree-folder")}
      style={{ "--depth": depth } as CSSProperties}
      data-file={isFile ? path : undefined}
    >
      {isFile ? (
        <span className="tree-twist" />
      ) : (
        <Icon name={open ? "down" : "right"} size={12} weight={2} />
      )}
      <Icon name={isFile ? "file" : "folder"} size={13} weight={1.6} />
      <Cut>{name}</Cut>
      {agents && <AgentMarks agents={agents} />}
      {change && (
        <>
          <i className={`tree-letter tree-${change}`} aria-hidden="true">
            {LETTERS[change]}
          </i>
          <span className="ui-unseen">{t(`pro.tree.${change}`)}</span>
        </>
      )}
    </div>
  );
});
