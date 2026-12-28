import type { Mode } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import { AGENTS, LOGO, MODE_NAMES, NAME, WORDS } from "./product.ts";
import "./Logo.css";

/** The logo. It stands beside the name or the project, so it has no name of its own. */
export const Logo = ({ size = 18 }: { size?: number }) => (
  <svg className="ui-logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path d={LOGO.board} />
    <path className="ui-logo-peel" d={LOGO.peel} />
  </svg>
);

export const ProductName = () => <b className="ui-name">{NAME}</b>;

/** `Lite` or `Pro` as drawn. `height` is that of its capital letter; small sizes have a cut of their own. */
export function Word({ mode, height = 9.9 }: { mode: Mode; height?: number }) {
  const { x, width, d } = WORDS[mode][height < 16 ? "small" : "large"];
  return (
    <svg
      className="ui-word"
      role="img"
      aria-label={MODE_NAMES[mode]}
      width={((width * height) / 100).toFixed(2)}
      height={height}
      viewBox={`${x} 0 ${width} 100`}
    >
      <path d={d} />
    </svg>
  );
}

export interface AgentMarkProps {
  agent: Tool;
  /** Larger than the marks in a text. */
  size?: number;
  /** The name of the agent stands beside it. */
  named?: boolean;
}

/** The mark of an agent, with its name for a screen reader. */
export function AgentMark({ agent, size, named = false }: AgentMarkProps) {
  const { name, box, d } = AGENTS[agent];
  return (
    <svg
      className={`ui-mark ui-mark-${agent}`}
      viewBox={box}
      width={size}
      height={size}
      style={size === undefined ? undefined : { width: size, height: size }}
      {...(named ? { "aria-hidden": true } : { role: "img", "aria-label": name })}
    >
      <path d={d} />
    </svg>
  );
}

export interface AgentMarksProps extends Omit<AgentMarkProps, "agent"> {
  agents: readonly Tool[];
}

/** The marks of all who work on something, side by side. */
export const AgentMarks = ({ agents, ...mark }: AgentMarksProps) => (
  <span className="ui-marks">
    {agents.map((agent) => (
      <AgentMark key={agent} agent={agent} {...mark} />
    ))}
  </span>
);
