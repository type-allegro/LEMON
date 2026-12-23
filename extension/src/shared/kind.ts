// What a change made of a file besides its text (docs/extension.md sections 13.1 and 14.5): the lists
// of files say it in words, because no line of the file does.
import type { FileKinds } from "./coderun";

export type KindWord = "program" | "noProgram" | "link" | "noLink" | "newLink";

/** The word for a file that became another kind, or was added as a link; null for every other. */
export function kindWord(file: FileKinds & { status: string }): KindWord | null {
  const { kind, was } = file;
  if (kind === "link")
    return was !== undefined ? "link" : file.status === "added" ? "newLink" : null;
  if (kind === undefined || was === undefined) return null;
  if (was === "link") return "noLink";
  if (kind === "program") return "program";
  return was === "program" ? "noProgram" : null;
}
