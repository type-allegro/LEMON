// The check command of a project (`app.checks`, docs/desktop.md section 12.2).
import { useEffect, useRef, useState } from "react";
import type { CheckCommand } from "../../shared/app.ts";
import { askHost, type Problem } from "../bridge.ts";
import { whyNot } from "../state/problem.ts";
import { useData } from "../state/data.ts";
import { useFar } from "../state/far.ts";
import { isAway, usePlace } from "../where/index.ts";

/** How long `Saved` stands there. */
export const SAID_MS = 2400;

/** Those of a project here, and of one of a paired computer by its key. */
const ownOf = (project: string): CheckCommand | undefined =>
  useData.getState().projects.find(({ id }) => id === project)?.checks;
const farOf = (project: string): CheckCommand | undefined =>
  useFar.getState().projects.find(({ key }) => key === project)?.project.checks;
const checksOf = (project: string): CheckCommand | null => ownOf(project) ?? farOf(project) ?? null;

/**
 * It is a setting: leaving its field saves it, and no button is pressed. `decide` would count that as a
 * press and then not take the one that left the field, such as a click on the next switch, for the
 * second of a double click. So it goes as the other settings of the host do
 * (ui/settings/general/wait.ts), with a `change` of its own each time.
 */
export function useChecks(project: string) {
  const own = useData(() => ownOf(project));
  const far = useFar(() => farOf(project));
  const told = own ?? far ?? null;
  const away = isAway(usePlace(project));
  /** The answer of the host, until it is told with the project. */
  const [answer, setAnswer] = useState<{ before: CheckCommand | null; now: CheckCommand } | null>(
    null,
  );
  const checks = answer && answer.before === told ? answer.now : told;
  const set = checks?.set ?? "";
  /** What the person typed and is not saved. Null for nothing. */
  const [typed, setTyped] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ command: string; problem: Problem } | null>(null);
  const [isSaved, setSaved] = useState(false);

  useEffect(() => {
    if (!isSaved) return;
    const timer = setTimeout(() => setSaved(false), SAID_MS);
    return () => clearTimeout(timer);
  }, [isSaved]);

  /** The command that is on its way, and the one that waits for its answer: only the last one counts. */
  const sending = useRef<string | null>(null);
  const next = useRef<string | null>(null);
  async function send(command: string): Promise<void> {
    for (let now: string | null = command; now !== null; now = next.current) {
      const own = now;
      sending.current = own;
      next.current = null;
      setSaved(false);
      const change = crypto.randomUUID();
      const reply = await askHost("app.checks", { project, command: own, change });
      if (!reply.ok) {
        setRefused({ command: own, problem: reply.error });
        continue;
      }
      setAnswer({ before: checksOf(project), now: reply.result });
      setRefused(null);
      setTyped((latest) => (latest?.trim() === own ? null : latest));
      setSaved(true);
    }
    sending.current = null;
  }

  function save(isLeft: boolean): void {
    // The field is left too when its computer goes away. What is typed waits in it.
    if (typed === null || checks === null || away) return;
    const command = typed.trim();
    if (sending.current !== null) {
      if (command !== (next.current ?? sending.current)) next.current = command;
      return;
    }
    if (command === set) return setTyped(null);
    // It was refused when Enter was pressed, and leaving the field does not change the answer.
    if (isLeft && refused?.command === command) return;
    void send(command);
  }
  // Settings that close take the field with them, and that is leaving it too.
  const leave = useRef(() => {});
  useEffect(() => {
    leave.current = () => save(true);
  });
  useEffect(() => () => leave.current(), []);

  return {
    /** Null while the project is not known. */
    checks,
    value: typed ?? set,
    type: (text: string) => {
      setTyped(text);
      setRefused(null);
      setSaved(false);
    },
    save,
    isSaved,
    refused: refused && whyNot(refused.problem),
  };
}
