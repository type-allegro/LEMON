// Which of several versions of a file the project takes (docs/desktop.md section 7.14): several agents
// did the same task in a copy each, and their changes of this file do not fit together.
import { useState } from "react";
import type { ConflictDetail } from "../../shared/app.ts";
import type { Params } from "../../shared/host.ts";
import { AgentMarks, AGENTS, Button } from "../base/index.ts";
import { keep } from "../common/asks/answers.ts";
import { useKept } from "../common/asks/use.ts";
import { Told } from "../common/asks/words.tsx";
import { asDays } from "../kit/days.ts";
import { t } from "../l10n/index.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { Known, Link, Pick, useTitle } from "./parts.tsx";
import { useBehind, useBrief, usePlace, useReply, useWay } from "./use.ts";
import { Send, Words } from "./words.tsx";

type Side = ConflictDetail["sides"][number];
type Choice = Omit<Params<"coderun.resolve">, "run" | "path" | "command">;

const agentsOf = ({ tools }: Side): string => tools.map((tool) => AGENTS[tool].name).join(", ");

const thenOf = (checks: number | null): string =>
  checks === null
    ? t("ask.then.checks")
    : checks === 0
      ? t("ask.then.only")
      : t("ask.then.count", { count: checks });

export function ConflictCard({ request, detail, number, byPerson }: CardProps<ConflictDetail>) {
  const { id } = request;
  const { run, path, sides, checks } = detail;
  const { look, wide } = usePlace();
  const reply = useReply(id);
  const title = useTitle(request);
  const behind = useBehind(request);
  const brief = useBrief(request);
  const toCompare = useWay(look === "canvas" ? "compare" : null, request);
  const words = useKept("words", id);
  // Words that were left half written are there again with the card.
  const [isOwn, setOwn] = useState(words !== "");
  const [moved, setMoved] = useState<"field" | "link" | null>(null);
  const resolve = (button: string, choice: Choice) =>
    reply.press(button, () => reply.send("coderun.resolve", { run, path, ...choice }));

  const common = { request, number, byPerson, refused: reply.refused };
  if (isOwn) {
    const own = words.trim();
    // Without words the agent puts them together as it thinks best.
    const send = () => {
      if (!reply.off)
        resolve("words", { choice: "agent-merge", ...(own !== "" && { words: own }) });
    };
    const back = () => {
      setOwn(false);
      setMoved("link");
    };
    return (
      <Frame
        {...common}
        isMain={false}
        title={t("card.own")}
        answers={
          <Send reply={reply} name="words" onSend={send} onBack={back}>
            {t(own === "" ? "ask.combine" : "parts.field.send")}
          </Send>
        }
      >
        <p>{t("card.own.text")}</p>
        <Words
          words={words}
          onType={(next) => keep("words", id, next)}
          label={t("card.own.label")}
          isOpened={moved === "field"}
          // Enter in an empty field is no answer: only the button says what goes without words.
          onSend={() => own !== "" && send()}
          onBack={back}
        />
      </Frame>
    );
  }
  // The timeline names the agents above their answers. Without an answer the words of the agent are
  // all there is to choose by, and they need the larger buttons.
  const isNamed = look === "timeline" && !wide && sides.every(({ answer }) => answer !== null);
  const isLow = brief === "low";
  // The answers as the block of the step says them.
  const said = asDays(sides.map(({ answer }) => answer));
  const take = ({ agent }: Side) => resolve(agent, { choice: { agent } });
  return (
    <Frame
      {...common}
      title={title}
      brief={brief}
      answers={
        (isNamed || isLow) &&
        sides.map((side, i) => (
          <Button
            key={side.agent}
            kind="answer"
            aria-describedby={isLow ? undefined : `${id}:${side.agent}`}
            {...reply.of(side.agent)}
            onClick={() => take(side)}
          >
            {/* The low card has no room for whose answer it is: the page beside it says it. */}
            {isLow && side.answer !== null && <span className="ui-unseen">{agentsOf(side)}: </span>}
            {said[i] ?? agentsOf(side)}
          </Button>
        ))
      }
      links={
        <>
          {toCompare && <Link onPress={toCompare}>{t("card.compare")}</Link>}
          <Link
            isFocused={moved === "link"}
            onPress={() => {
              setOwn(true);
              setMoved("field");
            }}
          >
            {t("card.own")}
          </Link>
        </>
      }
    >
      {isNamed ? (
        <div className="cd-sides">
          {sides.map((side) => (
            <span key={side.agent} id={`${id}:${side.agent}`}>
              {agentsOf(side)}
            </span>
          ))}
        </div>
      ) : (
        <div className="cd-picks cd-picks-two" role="group" aria-label={t("ask.answer")}>
          {sides.map((side, i) => (
            <Pick
              key={side.agent}
              mark={<AgentMarks agents={side.tools} />}
              title={said[i] ?? agentsOf(side)}
              about={side.says && <Told>{side.says}</Told>}
              {...reply.of(side.agent)}
              onPress={() => take(side)}
            />
          ))}
        </div>
      )}
      {wide && (
        <Known
          rows={[
            { id: "file", name: t("card.row.file"), value: path },
            { id: "then", name: t("ask.row.then"), value: thenOf(checks) },
            behind.length > 0 && {
              id: "behind",
              name: t("card.row.waiting"),
              value: behind.join(", "),
            },
          ]}
        />
      )}
    </Frame>
  );
}
