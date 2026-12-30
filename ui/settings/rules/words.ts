// What a rule always allows, in a few words (docs/desktop.md sections 7.9 and 14.4).
import type { ApprovalRule } from "../../../shared/session.ts";
import { AGENTS } from "../../base/product.ts";
import { t } from "../../l10n/index.ts";

export interface RuleWords {
  what: string;
  /** `what` is text of the project or the name of a tool, and not a sentence. */
  code: boolean;
  about: string;
}

/** The names agents give their tools that change files (host/src/approval/rules.rs, `family`). */
const EDITS = /^(?:write|edit|multiedit|notebookedit|filechange|apply_?patch)$/i;

function matched({ match, toolName }: ApprovalRule): RuleWords {
  // A rule of words covers everything that is written behind them too.
  if ("commandPrefix" in match)
    return {
      what: `${match.commandPrefix.join(" ")} …`,
      code: true,
      about: t("settings.rules.command"),
    };
  if ("readOnly" in match)
    return {
      what: t("settings.rules.readOnly"),
      code: false,
      about: t("settings.rules.command"),
    };
  if ("lemonNotes" in match)
    return { what: t("settings.rules.notes"), code: false, about: t("settings.rules.command") };
  if ("pathGlob" in match) {
    const glob = match.pathGlob;
    if (!EDITS.test(toolName))
      return { what: glob, code: true, about: t("settings.rules.uses", { tool: toolName }) };
    if (glob === "**")
      return {
        what: t("settings.rules.everyFile"),
        code: false,
        about: t("settings.rules.edits"),
      };
    const folder = /^([^*?]+\/)\*\*$/.exec(glob)?.[1];
    if (folder) return { what: folder, code: true, about: t("settings.rules.editsFolder") };
    const isOne = !/[*?]/.test(glob);
    return {
      what: glob,
      code: true,
      about: t(isOne ? "settings.rules.editsFile" : "settings.rules.editsFiles"),
    };
  }
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(toolName) ?? [];
  return server && tool
    ? { what: tool, code: true, about: t("settings.rules.toolOf", { server }) }
    : { what: toolName, code: true, about: t("settings.rules.tool") };
}

export function wordsOf(rule: ApprovalRule): RuleWords {
  const words = matched(rule);
  let { about } = words;
  if (rule.agent !== "*")
    about = t("settings.rules.agent", { what: about, agent: AGENTS[rule.agent].name });
  if (rule.session !== null) about = t("settings.rules.once", { what: about });
  return { ...words, about };
}
