// The line below what is being done: who works on it and since when (docs/desktop.md 11.2).
import type { Tool } from "../../shared/journal.ts";
import { AgentMark, AgentMarks } from "../base/Logo.tsx";
import { AGENTS } from "../base/product.ts";
import { Elapsed } from "../base/Time.tsx";
import { t } from "../l10n/index.ts";

export interface WhoProps {
  agents: readonly Tool[];
  since: number | null;
  until?: number | null;
  waiting?: boolean;
  /** Everyone who worked on it has left. */
  stopped?: boolean;
  /** Names all of them. A block has room for one. */
  all?: boolean;
}

export function Who({ agents, since, until, waiting, stopped, all }: WhoProps) {
  const names = agents.map((agent) => AGENTS[agent].name);
  const says = waiting ? t("lite.waiting") : all || names.length === 1 ? names.join(", ") : "";
  const isNamed = !waiting && says !== "";
  return (
    <span className="lite-who">
      {isNamed ? (
        <span className="ui-marks">
          {agents.map((agent) => (
            <AgentMark key={agent} agent={agent} named />
          ))}
        </span>
      ) : (
        agents.length > 0 && <AgentMarks agents={agents} />
      )}
      {says}
      <span className="lite-time">
        {stopped
          ? t("lite.stopped")
          : since !== null && <Elapsed since={since} until={until} waiting={waiting} />}
      </span>
    </span>
  );
}
