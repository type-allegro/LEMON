// A plan an agent asks to start with (docs/desktop.md section 7.5). The map shows its steps; the card
// says how big it is. One that is only written stands here as its text.
import { useId, useMemo, useState, type ReactNode } from "react";
import type { AppRequest, PlanDetail } from "../../../shared/app.ts";
import { AgentMark, AGENTS, Button, Buttons, Facts } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useData, type Data } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useView } from "../../state/view.ts";
import { fieldOf, keep } from "./answers.ts";
import { focusWhenMade } from "./focus.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { blocksOf, wordsOf, type Block } from "./markdown.ts";
import { Modes } from "./modes.tsx";
import { Reason } from "./reason.tsx";
import { useAnswer, useKept, useScrolls } from "./use.ts";
import { Drawn } from "./words.tsx";

const Blocks = ({ blocks }: { blocks: readonly Block[] }): ReactNode =>
  blocks.map((block, i) => {
    if (block.kind === "code") return <pre key={i}>{block.text}</pre>;
    if (block.kind === "heading")
      return (
        <h3 key={i}>
          <Drawn words={block.words} />
        </h3>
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
        <p id={id} className="asks-text-name">
          {line}
        </p>
      )}
      <div className="asks-text">
        <div
          ref={box}
          role="group"
          aria-label={line === undefined ? t("ask.plan") : undefined}
          aria-labelledby={line === undefined ? undefined : id}
        >
          <div>
            <Blocks blocks={blocks} />
          </div>
        </div>
      </div>
    </>
  );
}

/** What stands in the place of a plan that came without its text: that there is none, and what the agent said last. */
const Untold = ({ agent, said }: { agent: string; said: string }) => (
  <>
    <p className="asks-why">{t("ask.plan.none", { agent })}</p>
    {said !== "" && <Written text={said} line={t("ask.plan.last", { agent })} />}
  </>
);

const planOf = ({ plans }: Data, { project }: AppRequest, { plan }: PlanDetail) => {
  const shown = plans[project];
  return shown && shown.id === plan ? shown : null;
};

function PlanRows({ request, detail }: { request: AppRequest; detail: PlanDetail }) {
  const features = useData((data) => planOf(data, request, detail)?.features.length ?? 0);
  const rows: { id: string; name: string; value: ReactNode }[] = [];
  if (detail.steps > 0) {
    const steps = t("ask.size.steps", { count: detail.steps });
    rows.push({
      id: "size",
      name: t("ask.row.size"),
      value:
        features > 0
          ? t("ask.size.both", { features: t("ask.size.features", { count: features }), steps })
          : steps,
    });
  }
  if (detail.agents.length > 0)
    rows.push({
      id: "agents",
      name: t("ask.row.agents"),
      value: (
        <span className="asks-team">
          {detail.agents.map((agent) => (
            <span key={agent}>
              <AgentMark agent={agent} named />
              {AGENTS[agent].name}
            </span>
          ))}
        </span>
      ),
    });
  if (detail.keeps.length > 0)
    rows.push({
      id: "kept",
      name: t("ask.row.kept"),
      value: detail.keeps.map((decision, i) => (
        <div key={i}>
          <Drawn words={wordsOf(decision)} />
        </div>
      )),
    });
  return <Facts rows={rows} />;
}

export function PlanCard({ request, detail, size, byPerson }: CardProps<PlanDetail>) {
  const { id, can, title } = request;
  const answer = useAnswer(id);
  const name = useData((data) => planOf(data, request, detail)?.title ?? null);
  const isChanging = useKept("denying", id) !== "";
  const [moved, setMoved] = useState<"field" | "button" | null>(null);
  const { send, press, of, off } = answer;

  const start = () =>
    press("allow", () => send("approval.decide", { approval: id, decision: "allow" }));
  const change = () => {
    keep("denying", id, "yes");
    setMoved("field");
  };
  const mayStart = can.includes("allow") && !isChanging;
  // The words go back with a denial (section 7.5).
  const mayChange = can.includes("deny") || can.includes("answer");
  useCommand("allow", mayStart ? { keys: "Alt A", off, run: start } : null);
  useCommand("deny", mayChange && !isChanging ? { keys: "Alt D", off, run: change } : null);

  const said = title.args.title;
  return (
    <Frame
      request={request}
      size={size}
      byPerson={byPerson}
      title={t("ask.plan.start")}
      about={name ?? (typeof said === "string" ? said : t("ask.plan"))}
      refused={answer.refused}
      foot={
        isChanging ? (
          <Reason
            request={id}
            isOpened={moved === "field"}
            text={t("ask.change")}
            hint={t("ask.change.hint")}
            needed
            answer={answer}
            onSend={(reason) =>
              press("deny", () =>
                send("approval.decide", { approval: id, decision: "deny", reason }),
              )
            }
            onBack={() => {
              useView.getState().type(fieldOf("denying", id), "");
              setMoved("button");
            }}
          />
        ) : can.length > 0 ? (
          <Buttons label={t("ask.answer")}>
            {mayStart && (
              <Button kind="answer" size="card" keys="Alt A" {...of("allow")} onClick={start}>
                {t("ask.start")}
              </Button>
            )}
            {mayChange && (
              <Button
                ref={moved === "button" ? focusWhenMade : undefined}
                size="card"
                keys="Alt D"
                {...of("deny")}
                onClick={change}
              >
                {t("ask.change")}
              </Button>
            )}
            <Modes
              request={request}
              answer={answer}
              what="start"
              size="card"
              className="asks-mode"
            />
          </Buttons>
        ) : null
      }
    >
      {detail.steps === 0 && detail.text ? (
        <Written text={detail.text} />
      ) : (
        <>
          {detail.steps === 0 && (
            <Untold agent={AGENTS[request.agent].name} said={detail.lastMessage?.trim() ?? ""} />
          )}
          <PlanRows request={request} detail={detail} />
        </>
      )}
    </Frame>
  );
}
