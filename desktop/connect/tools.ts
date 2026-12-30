// The files Connect changes for each agent in one settings folder (docs/desktop.md section 4.1).
import { join } from "node:path";
import type { Tool } from "../../shared/journal.ts";
import { codexHooksSpec, codexServerSpec } from "./codex.ts";
import type { Host } from "./command.ts";
import { cursorAllowSpec, cursorHooksSpec, cursorServerSpec } from "./cursor.ts";
import { skillSpec } from "./files.ts";
import type { Folder } from "./folders.ts";
import { claudeServerSpec, claudeSettingsSpec } from "./hooks.ts";
import type { FileSpec } from "./restore.ts";
import type { SkillTexts } from "./skills.ts";

const skillFile = (folder: string): string => join(folder, "skills", "lemon", "SKILL.md");
export const codexHooksFile = (folder: string): string => join(folder, "hooks.json");

export function specsOf(
  tool: Tool,
  folder: Folder,
  {
    host,
    texts,
    home,
    earlier = [],
    untilAnswered = false,
  }: {
    host: Host;
    texts: SkillTexts;
    home: string;
    /** For Disconnect: what Codex may have trusted of other versions (`earlierHooks`). */
    earlier?: readonly string[];
    /** Codex waits until the person answers (`waitsUntilAnswered`). */
    untilAnswered?: boolean;
  },
): FileSpec[] {
  const at = (name: string) => join(folder.path, name);
  if (tool === "claude-code")
    return [
      claudeSettingsSpec(at("settings.json"), host),
      ...(folder.standard ? [claudeServerSpec(join(home, ".claude.json"), host)] : []),
      ...(folder.named ? [claudeServerSpec(at(".claude.json"), host)] : []),
      skillSpec(skillFile(folder.path), texts.skill),
    ];
  if (tool === "codex")
    return [
      codexHooksSpec(codexHooksFile(folder.path), host, untilAnswered),
      codexServerSpec(at("config.toml"), host, earlier),
      skillSpec(skillFile(folder.path), texts.skill),
    ];
  return [
    cursorHooksSpec(at("hooks.json"), host),
    cursorServerSpec(at("mcp.json"), host),
    cursorAllowSpec(at("cli-config.json")),
    skillSpec(skillFile(folder.path), texts.cursor),
  ];
}
