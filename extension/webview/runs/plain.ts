// What an agent wrote, as plain words for the one-line texts of the Run tab (docs/extension.md
// section 14.7): a reply is Markdown and names files by their whole path in the agent's worktree,
// and a command can be a script of many lines. The whole text stays in the line's tooltip.
import type { Coded } from "../../src/shared/journal";
import { plainLine } from "../../src/window/plainLine";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A file is named by its place in `worktree`, whichever separators the text has; the folder itself by its end. */
function withoutFolder(text: string, worktree: string): string {
  const parts = worktree.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return text;
  const lead = /^[\\/]/.test(worktree) ? "[\\\\/]+" : "";
  const folder = lead + parts.map(escaped).join("[\\\\/]+");
  const inside = new RegExp(`${folder}[\\\\/]+(?=[^\\s\\\\/])`, "g");
  const itself = new RegExp(`${folder}(?![\\w-]|\\.\\w)`, "g");
  return text.replace(inside, "").replace(itself, `…/${parts[parts.length - 1]}`);
}

/** Markdown read as words (`plainLine`), with the files named by their place in `worktree`. */
export function plainWords(text: string, worktree = ""): string {
  return withoutFolder(plainLine(text), worktree);
}

/** The first line that says something, with an ellipsis when more lines follow it. */
export function firstLine(text: string): string {
  const lines = text.split(/\r\n|\r|\n/).filter((line) => line.trim() !== "");
  const first = (lines[0] ?? "").trim();
  return lines.length > 1 && !first.endsWith("…") ? `${first} …` : first;
}

/** A host sentence with every text in it cut to its first line, such as the command of a request. */
export function firstLines(coded: Coded): Coded {
  return {
    ...coded,
    args: Object.fromEntries(
      Object.entries(coded.args).map(([key, value]) => [
        key,
        typeof value === "string" ? firstLine(value) : value,
      ]),
    ),
    text: firstLine(coded.text),
  };
}
