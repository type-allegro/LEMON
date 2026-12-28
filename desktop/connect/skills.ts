// The texts of `/lemon` (docs/desktop.md section 5.5), from the folder `texts/` of the app. The hook
// writes the same bytes, so nothing is trimmed or added.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface SkillTexts {
  /** `skill.md`, for Claude Code and Codex. */
  skill: string;
  /** `skill-cursor.md` with `guide.md` in the place of `{guide}`: Cursor's hooks cannot add text. */
  cursor: string;
}

export async function readTexts(folder: string): Promise<SkillTexts> {
  const [skill, cursor, guide] = await Promise.all(
    ["skill.md", "skill-cursor.md", "guide.md"].map((name) => readFile(join(folder, name), "utf8")),
  );
  if (!skill || !cursor || !guide) throw new Error(`A text of LEMON is empty in ${folder}.`);
  return { skill, cursor: cursor.replace("{guide}", () => guide) };
}
