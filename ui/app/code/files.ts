import type { Evaluation } from "../../contract";
import type { CodeFile } from "../store";

/** The two generated files that docs/ui.md names, in tab order. */
export const codeFiles: readonly {
  id: CodeFile;
  name: string;
  pick(evaluation: Evaluation): string;
}[] = [
  { id: "blueprint", name: "blueprint.mjs", pick: (e) => e.code },
  { id: "regression", name: "regression.mjs", pick: (e) => e.testCode },
];

export const fileOf = (id: CodeFile) => codeFiles.find((f) => f.id === id) ?? codeFiles[0]!;
