// The checkout a file of an edit is in (docs/extension.md section 3.1). An edit's path starts in the
// session's own tree, unless its detail names another worktree of the repository. Every
// place that shows or opens the file asks here, so that `b.txt` of one checkout is never taken for
// the `b.txt` of another.
import type { JournalEvent, Session } from "./journal";

type Edit = Extract<JournalEvent["detail"], { kind: "edit" }>;

/** The tree of an edit's file, as the journal names it: "" for the main checkout. */
export function treeOfEdit(edit: Pick<Edit, "tree">, session: Pick<Session, "tree">): string {
  return edit.tree ?? session.tree;
}

/** One name for a file of a tree, to tell the same path of two trees apart. */
export function fileOfTree(tree: string, path: string): string {
  return tree ? `${tree}/${path}` : path;
}
