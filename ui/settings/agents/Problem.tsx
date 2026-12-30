// A settings file of an agent that could not be written, with what repairs it (docs/inside.md section
// 10, `Repairs (37)`; docs/desktop.md 4.8). It stands on the page of the agents and in the first setup.
import { useEffect, useRef } from "react";
import type { Tool } from "../../../shared/journal.ts";
import { AgentMark, Button, Cut, type ButtonProps } from "../../base/index.ts";
import { problemText, repairText, type FileProblem, type Repair } from "./agent.ts";
import { connect, makeWritable, say, useConnecting } from "./connecting.ts";
import { openFile, useOpened } from "./opened.ts";
import "./agents.css";

const REPAIRS: Record<Repair, (agent: Tool, path: string) => Promise<unknown>> = {
  again: (agent, path) => connect([agent], path),
  writable: makeWritable,
  open: openFile,
};

export interface ProblemProps {
  agent: Tool;
  problem: FileProblem;
  /** With the mark of its agent, where the files of several stand in one list. */
  marked?: boolean;
  kind?: ButtonProps["kind"];
  /** The file was tried again. When it was written, the line is gone and its button with it. */
  onTried?: () => void;
}

/** Why a file could not be read or written, and what repairs it (docs/inside.md section 10). */
export function Problem({ agent, problem, marked = false, kind, onTried }: ProblemProps) {
  const doing = useConnecting((state) => state.doing);
  const button = useRef<HTMLButtonElement>(null);
  const { path, repair } = problem;
  const mine = doing?.path === path && doing.agents.includes(agent);
  useEffect(() => {
    // The person came back from this file, to the button that opened it.
    const { left } = useOpened.getState();
    if (left?.agent !== agent || left.path !== path || !button.current) return;
    useOpened.setState({ left: null });
    button.current.focus();
  }, [agent, path]);
  const press = async (what: Repair) => {
    await REPAIRS[what](agent, path);
    if (what === "open") return;
    say(agent);
    onTried?.();
  };
  return (
    <li className="agent-problem">
      {marked && <AgentMark agent={agent} />}
      <Cut>
        <code>{path}</code>
      </Cut>
      <p>{problemText(problem)}</p>
      {repair && (
        <Button
          ref={button}
          kind={kind}
          aria-label={repairText(repair, path).label}
          busy={mine}
          off={doing !== null && !mine}
          onClick={() => void press(repair)}
        >
          {repairText(repair, path).text}
        </Button>
      )}
    </li>
  );
}
