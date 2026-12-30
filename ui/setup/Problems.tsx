// What the last press could not do (docs/desktop.md chapter 13): each file with its reason, and with
// what repairs it as on the page of the agents (4.8). The others stay connected.
import { useEffect, useRef, type RefObject } from "react";
import type { AgentState } from "../../shared/bridge.ts";
import { t } from "../l10n/index.ts";
import { useConnecting } from "../settings/agents/connecting.ts";
import { Problem } from "../settings/agents/Problem.tsx";

interface ProblemsProps {
  agents: readonly AgentState[];
  /** The main button of the step: the way on when no file is left to repair. */
  onward: RefObject<HTMLButtonElement | null>;
}

const isLost = () => document.activeElement === document.body;

export function Problems({ agents, onward }: ProblemsProps) {
  const failed = useConnecting((state) => state.failed);
  const refused = useConnecting((state) => state.refused);
  const box = useRef<HTMLDivElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  /** The button that had the focus last, then those below it, then those above it. */
  const turn = useRef<HTMLElement[]>([]);
  const buttons = () => [...(box.current?.querySelectorAll<HTMLElement>("li button") ?? [])];
  useEffect(() => {
    // The file was written, and the button is gone with its line.
    const [last, ...others] = turn.current;
    if (!last || last.isConnected || !isLost()) return;
    // One that is gone too, or off, does not take the focus.
    for (const next of [...others, ...buttons(), onward.current]) {
      next?.focus();
      if (!isLost()) return;
    }
  }, [failed, onward]);
  // A small window scrolls as a whole: what went wrong must not stand below its end.
  useEffect(() => {
    if (!refused && failed.length === 0) return;
    // At a file of the list the person sees it. A refusal stands above them all.
    const isThere = box.current?.contains(document.activeElement);
    (isThere ? said : box).current?.scrollIntoView({ block: "nearest" });
    // The button that was pressed stands below them and still has the focus, which is seen (15.4).
    if (document.activeElement === onward.current)
      onward.current?.scrollIntoView({ block: "nearest" });
  }, [failed, refused, onward]);
  const connected = agents.some((agent) => agent.connected !== "no");
  return (
    <div ref={box} role="alert" className="setup-problems">
      {refused && (
        <p ref={said} className="setup-refusal">
          {refused.message}
        </p>
      )}
      {failed.length > 0 && (
        <>
          <p>
            <b>{t("setup.agents.failed", { count: failed.length })}</b>{" "}
            {connected && t("setup.agents.others")}
          </p>
          <ul
            onFocus={({ target }) => {
              const all = buttons();
              const at = all.indexOf(target);
              turn.current = [...all.slice(at), ...all.slice(0, at)];
            }}
          >
            {/* In the order of the agents: what is tried again is the last one of the store. */}
            {agents.flatMap(({ agent }) =>
              failed
                .filter((one) => one.agent === agent)
                .map((problem) => (
                  <Problem
                    key={`${agent} ${problem.path}`}
                    agent={agent}
                    problem={problem}
                    marked
                    kind="quiet"
                  />
                )),
            )}
          </ul>
        </>
      )}
    </div>
  );
}
