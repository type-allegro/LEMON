// The copies of running work below the files (docs/desktop.md section 12.2).
import { AgentMark, Cut, Icon, List, ListRow, PaneHead } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { openCopy } from "../copy.ts";
import type { Copy } from "../data/index.ts";

export function Copies({ copies }: { copies: readonly Copy[] }) {
  if (copies.length === 0) return null;
  const title = t("pro.copies");
  return (
    <>
      <PaneHead title={title} note={copies.length} />
      <List label={title} className="tree-copies">
        {copies.map((copy) => (
          <ListRow key={copy.id} className="tree-row" onOpen={() => openCopy(copy)}>
            <Icon name="copy" size={13} weight={1.6} />
            <Cut>{copy.name}</Cut>
            <AgentMark agent={copy.agent} />
          </ListRow>
        ))}
      </List>
    </>
  );
}
