import { useApp } from "../context";
import { ManyDetails, NodeDetails } from "../inspect/NodeDetails";
import "../inspect/inspect.css";

/** Right panel: the selected node, editable by hand. Several nodes: fold or remove them together. */
export function Inspector() {
  const blueprint = useApp((s) => s.project?.blueprint);
  const selection = useApp((s) => s.selection);
  const node = blueprint?.nodes.find((n) => n.id === selection.at(-1));
  if (!blueprint || !node)
    return (
      <p className="empty-note">
        {blueprint ? "Select a node to see its details." : "Open a project first."}
      </p>
    );
  if (selection.length > 1) return <ManyDetails b={blueprint} ids={selection} />;
  return <NodeDetails key={node.id} b={blueprint} node={node} />;
}
