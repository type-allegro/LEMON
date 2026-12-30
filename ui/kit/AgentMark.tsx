// The marks of the agents and of the person (`Ag`, `Ags` and `agName` of the reference). The outlines
// of the agents are those of ui/base/product.ts, which every place shows.
import { names } from "../base/names.ts";
import { AGENTS } from "../base/product.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import type { Tool } from "../../shared/journal.ts";
import { Drawn } from "./Drawn.tsx";
import { DRAWN } from "./icons.ts";
import "./kit.css";

/** An agent, or the person. */
export type Who = Tool | "me";

/** The name of each agent where there is little room. */
const SHORT: Record<Tool, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  cursor: "Cursor",
};

/** `Claude`, or `Claude Code` where `long`; the person is `You`. */
export function agentName(agent: Who, long = false): string {
  if (agent === "me") return t("kit.agent.me");
  return long ? AGENTS[agent].name : SHORT[agent];
}

export interface AgentMarkProps {
  agent: Who;
  size?: number;
  /** In the colour of the words around it, also the mark of Claude. */
  mono?: boolean;
  /** Its name stands beside it: the mark has none of its own. */
  named?: boolean;
  className?: string;
}

export function AgentMark({
  agent,
  size = 16,
  mono = false,
  named = false,
  className,
}: AgentMarkProps) {
  useLanguage();
  const label = named ? undefined : agentName(agent);
  if (agent === "me")
    return (
      <Drawn
        shape={DRAWN["user-round"]}
        size={size}
        weight={1.9}
        className={names("kit-ico", "kit-ag", className)}
        label={label}
      />
    );
  const { box, d } = AGENTS[agent];
  return (
    <svg
      className={names("kit-ag", `kit-ag-${agent}`, mono && "kit-ag-mono", className)}
      width={size}
      height={size}
      viewBox={box}
      fill="currentColor"
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <path d={d} />
    </svg>
  );
}

export interface AgentMarksProps extends Omit<AgentMarkProps, "agent"> {
  agents: readonly Who[];
}

/** The marks of all who work on something, side by side. */
export const AgentMarks = ({ agents, className, ...mark }: AgentMarksProps) => (
  <span className={names("kit-ags", className)}>
    {agents.map((agent) => (
      <AgentMark key={agent} agent={agent} {...mark} />
    ))}
  </span>
);
