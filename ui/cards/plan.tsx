// A plan an agent asks to start with (docs/desktop.md section 7.5). The screen shows its steps; the
// card says how big it is and what it keeps. One that is only written stands here as its text.
import { useId, useMemo, useState, type ReactNode } from "react";
import type { PlanDetail } from "../../shared/app.ts";
import { AgentMark, AGENTS, Button, Icon } from "../base/index.ts";
import { fieldOf, keep } from "../common/asks/answers.ts";
import { focusWhenMade } from "../common/asks/focus.ts";
import { blocksOf, wordsOf, type Block } from "../common/asks/markdown.ts";
import { Modes } from "../common/asks/modes.tsx";
import { useKept, useScrolls } from "../common/asks/use.ts";
import { Drawn, Told } from "../common/asks/words.tsx";
import { t } from "../l10n/index.ts";
import { useData } from "../state/data.ts";
import { useView } from "../state/view.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { useTitle } from "./parts.tsx";
import { useAnswerKey, usePlace, useReply } from "./use.ts";
import { Send, Words } from "./words.tsx";

const Blocks = ({ blocks }: { blocks: readonly Block[] }): ReactNode =>
  blocks.map((block, i) => {
    if (block.kind === "code") return <pre key={i}>{block.text}</pre>;
    if (block.kind === "heading")
      return (
        <h4 key={i}>
          <Drawn words={block.words} />
        </h4>
      );
    if (block.kind === "text")
      return (
        <p key={i}>
          <Drawn words={block.words} />
        </p>
      );
    const items = block.items.map((item, place) => (
      <li key={place}>
        <Drawn words={item.words} />
        <Blocks blocks={item.blocks} />
      </li>
    ));
    return block.first === null ? (
      <ul key={i}>{items}</ul>
    ) : (
      <ol key={i} start={block.first}>
        {items}
      </ol>
    );
  });

/** A text as the agent wrote it, in a box that scrolls. `line` says above it what it is; else it is the plan. */
function Written({ text, line }: { text: string; line?: string }) {
  const id = useId();
  const box = useScrolls<HTMLDivElement>();
  const blocks = useMemo(() => blocksOf(text), [text]);
  return (
    <>
      {line !== undefined && (
        <p id={id} className="cd-text-name">
          {line}
        </p>
      )}
      <div
        ref={box}
        className="cd-text"
        role="group"
        aria-label={line === undefined ? t("ask.plan") : undefined}
        aria-labelledby={line === undefined ? undefined : id}
      >
        <div>
          <Blocks blocks={blocks} />
        </div>
      </div>
    </>
  );
}

/** What stands in the place of a plan that came without its text: that there is none, and what the agent said last. */
const Untold = ({ agent, said }: { agent: string; said: string }) => (
  <>
    <p>{t("ask.plan.none", { agent })}</p>
    {said !== "" && <Written text={said} line={t("ask.plan.last", { agent })} />}
  </>
);

/** How big it is, as far as the host knows: `4 features, 14 steps`. */
function useSize(project: string, { plan, steps }: PlanDetail): string | null {
  const features = useData(({ plans }) => {
    const shown = plans[project];
    return shown && shown.id === plan ? shown.features.length : 0;
  });
  if (steps === 0) return null;
  const counted = t("ask.size.steps", { count: steps });
  if (features === 0) return counted;
  return t("ask.size.both", {
    features: t("ask.size.features", { count: features }),
    steps: counted,
  });
}

/** What the canvas says of a plan: its size, what it keeps and who works on it. */
const Whole = ({ detail, size }: { detail: PlanDetail; size: string | null }) => (
  <>
    {size && <p>{t("card.plan.size", { size })}</p>}
    {detail.keeps.length > 0 && (
      <div className="cd-listed">
        <b>{t("card.plan.keeps")}</b>
        {detail.keeps.map((decision, i) => (
          <span key={i}>
            <Icon name="lock" />
            <span>
              <Drawn words={wordsOf(decision)} />
            </span>
          </span>
        ))}
      </div>
    )}
    {detail.agents.length > 0 && (
      <div className="cd-listed">
        <b>{t("card.plan.agents")}</b>
        {detail.agents.map((agent) => (
          <span key={agent}>
            <AgentMark agent={agent} named />
            {AGENTS[agent].name}
          </span>
        ))}
      </div>
    )}
  </>
);

/** What the timeline has a line for: the decisions, or the size of a plan that keeps none. */
function Brief({ detail: { keeps }, size }: { detail: PlanDetail; size: string | null }) {
  if (keeps.length === 0)
    return size && <p className="cd-brief">{t("card.plan.size", { size })}</p>;
  return (
    <p className="cd-brief">
      {t("card.plan.keeping", { count: keeps.length })}: <Told>{keeps.join(", ")}</Told>
    </p>
  );
}

export function PlanCard({ request, detail, number, byPerson }: CardProps<PlanDetail>) {
  const { id, can, agent } = request;
  const { look, wide, isFirst } = usePlace();
  const reply = useReply(id);
  const { send, press, of, off } = reply;
  const title = useTitle(request);
  const size = useSize(request.project, detail);
  const words = useKept("reason", id);
  const isReturning = useKept("denying", id) !== "";
  const [moved, setMoved] = useState<"field" | "button" | null>(null);

  const start = () =>
    press("allow", () => send("approval.decide", { approval: id, decision: "allow" }));
  const open = () => {
    keep("denying", id, "yes");
    setMoved("field");
  };
  const mayStart = can.includes("allow");
  // The words go back with a denial (section 7.5).
  const mayReturn = can.includes("deny") || can.includes("answer");
  useAnswerKey("allow", mayStart && !isReturning ? { keys: "Alt A", off, run: start } : null);
  useAnswerKey("deny", mayReturn && !isReturning ? { keys: "Alt D", off, run: open } : null);

  const common = { request, number, byPerson, refused: reply.refused };
  if (isReturning) {
    const reason = words.trim();
    const sendBack = () => {
      if (off || reason === "") return;
      press("deny", () => send("approval.decide", { approval: id, decision: "deny", reason }));
    };
    const back = () => {
      useView.getState().type(fieldOf("denying", id), "");
      setMoved("button");
    };
    return (
      <Frame
        {...common}
        isMain={false}
        title={t("card.plan.return")}
        answers={
          <Send reply={reply} name="deny" isEmpty={reason === ""} onSend={sendBack} onBack={back}>
            {t("parts.field.send")}
          </Send>
        }
      >
        <p>{t("card.plan.text")}</p>
        <Words
          words={words}
          onType={(next) => keep("reason", id, next)}
          label={t("card.plan.label")}
          hint={t("ask.change.hint")}
          lines={4}
          isOpened={moved === "field"}
          onSend={sendBack}
          onBack={back}
        />
      </Frame>
    );
  }
  const isWritten = detail.steps === 0;
  const isDown = look === "canvas";
  const modes = <Modes request={request} answer={reply} what="start" className="cd-mode" />;
  return (
    <Frame
      {...common}
      title={title}
      isDown={isDown}
      hasKeys={wide}
      answers={
        can.length > 0 && (
          <>
            {mayStart && (
              <Button
                kind="answer"
                keys={isFirst ? "Alt A" : undefined}
                {...of("allow")}
                onClick={start}
              >
                {t("card.plan.start")}
              </Button>
            )}
            {/* Below each other they stand by the start; in a row they take the line below it. */}
            {isDown && modes}
            {mayReturn && (
              <Button
                ref={moved === "button" ? focusWhenMade : undefined}
                keys={isFirst ? "Alt D" : undefined}
                {...of("deny")}
                onClick={open}
              >
                {t("card.plan.return")}
              </Button>
            )}
            {!isDown && modes}
          </>
        )
      }
    >
      {isWritten &&
        (detail.text ? (
          <Written text={detail.text} />
        ) : (
          <Untold agent={AGENTS[agent].name} said={detail.lastMessage?.trim() ?? ""} />
        ))}
      {look === "canvas" ? (
        <Whole detail={detail} size={size} />
      ) : (
        <Brief detail={detail} size={size} />
      )}
    </Frame>
  );
}
