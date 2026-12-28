// Which of several versions of a file the project takes (docs/desktop.md section 7.14). Several agents
// did the same task in a copy each, and their changes of this file do not fit together.
import { useEffect, useRef } from "react";
import type { ConflictDetail } from "../../../shared/app.ts";
import type { Params } from "../../../shared/host.ts";
import { AgentMarks, AGENTS, Button, Buttons, Facts, GrowField } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { runCommand } from "../../state/keys.ts";
import { keep } from "./answers.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { useAnswer, useElsewhere, useKept, useStepName, type Answer } from "./use.ts";
import { Told } from "./words.tsx";

type Side = ConflictDetail["sides"][number];
type Choice = Pick<Params<"coderun.resolve">, "choice" | "words">;

/** What the version answers for the example the title asks about, else whose it is. */
const nameOf = ({ answer, tools }: Side): string =>
  answer ?? tools.map((tool) => AGENTS[tool].name).join(", ");

const thenOf = (checks: number | null): string =>
  checks === null
    ? t("ask.then.checks")
    : checks === 0
      ? t("ask.then.only")
      : t("ask.then.count", { count: checks });

/** The person's own answer. It goes with all versions to the agent that puts them together. */
function Own({ request, answer, onSend }: OwnProps) {
  const words = useKept("words", request);
  const { busy, off } = answer.of("words");
  return (
    <GrowField
      className="asks-own"
      label={t("ask.words.or")}
      value={words}
      onType={(next) => keep("words", request, next)}
      busy={busy}
      onSend={() => {
        if (!off && words.trim() !== "") onSend(words.trim());
      }}
    />
  );
}
interface OwnProps {
  request: string;
  answer: Answer;
  onSend: (words: string) => void;
}

export function ConflictCard({ request, detail, size, byPerson }: CardProps<ConflictDetail>) {
  const { id, title } = request;
  const { run, path, sides, checks } = detail;
  const answer = useAnswer(id);
  const step = useStepName(request);
  const isHere = useElsewhere(request) === null;
  const isPressed = useRef(byPerson && isHere);
  useEffect(() => {
    // The workbench shows the versions beside each other, once the person asks for them.
    if (isPressed.current) runCommand("compare");
    isPressed.current = false;
  }, []);
  const resolve = (button: string, choice: Choice) =>
    answer.press(button, () => answer.send("coderun.resolve", { run, path, ...choice }));
  return (
    <Frame
      request={request}
      size={size}
      byPerson={byPerson}
      title={tc(title)}
      about={step}
      refused={answer.refused}
      foot={
        size === "lite" ? (
          <Own
            request={id}
            answer={answer}
            onSend={(words) => resolve("words", { choice: "agent-merge", words })}
          />
        ) : (
          <Buttons label={t("ask.answer")}>
            <Button
              size="card"
              icon="merge"
              {...answer.of("both")}
              onClick={() => resolve("both", { choice: "agent-merge" })}
            >
              {t("ask.combine")}
            </Button>
          </Buttons>
        )
      }
    >
      <ul className="asks-choose asks-versions">
        {sides.map((side) => (
          <li key={side.agent}>
            <AgentMarks agents={side.tools} />
            <strong>{nameOf(side)}</strong>
            {side.says && (
              <p>
                <Told>{side.says}</Told>
              </p>
            )}
            <Button
              kind="answer"
              aria-label={t("ask.choose.one", { label: nameOf(side) })}
              {...answer.of(side.agent)}
              onClick={() => resolve(side.agent, { choice: { agent: side.agent } })}
            >
              {t("ask.choose")}
            </Button>
          </li>
        ))}
      </ul>
      {size === "pro" && <Facts rows={[{ name: t("ask.row.then"), value: thenOf(checks) }]} />}
    </Frame>
  );
}
