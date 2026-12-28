// Reads the text of a diff as the host has it (host/src/approval/describe.rs): whole with the names
// of its files, or only the places of one file, or lines without any head.
export interface ChangedLine {
  sign: "+" | "-" | " ";
  text: string;
}
export interface ChangedFile {
  path: string;
  added: number;
  removed: number;
  lines: ChangedLine[];
}

const PLACE = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
/** Stands between two places of a file. */
const GAP: ChangedLine = { sign: " ", text: "⋯" };

const pathOf = (head: string) => {
  const path = head.slice(4).split("\t")[0] ?? "";
  return path === "/dev/null" ? null : path.replace(/^[ab]\//, "");
};

/** The files of a diff with their lines. `files` names the one of a diff that does not. */
export function changedLines(diff: string, files: readonly { path: string }[]): ChangedFile[] {
  const all: ChangedFile[] = [];
  let file: ChangedFile | null = null;
  const begin = (path: string) => {
    file = { path, added: 0, removed: 0, lines: [] };
    all.push(file);
    return file;
  };
  /** How many lines the place still has before and after; without a head nobody knows. */
  let left: { before: number; after: number } | null = null;
  const lines = diff.split("\n").map((line) => line.replace(/\r$/, ""));
  if (lines.at(-1) === "") lines.pop();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const isInside: boolean = left !== null && (left.before > 0 || left.after > 0);
    if (!isInside && line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      begin(pathOf(lines[i + 1] ?? "") ?? pathOf(line) ?? "");
      i += 1;
      continue;
    }
    const place: RegExpExecArray | null = isInside ? null : PLACE.exec(line);
    if (place) {
      left = { before: Number(place[1] ?? 1), after: Number(place[2] ?? 1) };
      const now: ChangedFile = file ?? begin(files[0]?.path ?? "");
      if (now.lines.length > 0) now.lines.push(GAP);
      continue;
    }
    // The end of a file without a last line break, and what stands between two files.
    if (line.startsWith("\\") || (left !== null && !isInside)) continue;
    const sign = line[0] === "+" || line[0] === "-" ? line[0] : " ";
    const now: ChangedFile = file ?? begin(files[0]?.path ?? "");
    now.lines.push({ sign, text: line.slice(1) });
    if (sign === "+") now.added += 1;
    if (sign === "-") now.removed += 1;
    if (left && sign !== "+") left.before -= 1;
    if (left && sign !== "-") left.after -= 1;
  }
  return all;
}
