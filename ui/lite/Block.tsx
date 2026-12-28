// The blocks of the map (docs/desktop.md 11.2, 11.4 and 11.5). A block says what it is about; where
// it stands and how far it is filled is written by the stage.
import { memo, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import type { AppRequest } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Feature, PlanStep } from "../../shared/plan.ts";
import { Icon } from "../base/Icon.tsx";
import { AgentMark, AgentMarks } from "../base/Logo.tsx";
import { names } from "../base/names.ts";
import { duration, useNow } from "../base/now.ts";
import { AGENTS } from "../base/product.ts";
import { Cut } from "../base/Tooltip.tsx";
import { useBranch } from "../common/asks/use.ts";
import { formatNumber, t, tc, type Key } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { asksFor } from "./asks.ts";
import { MapContext, usePart } from "./context.ts";
import type { Deed, Instruction } from "./instructions.ts";
import { isLong } from "./letters.ts";
import type { Look } from "./map/shape.ts";
import { agentsOf } from "./model.ts";
import { More } from "./More.tsx";
import { PART } from "./stage.ts";
import { Who, type WhoProps } from "./Who.tsx";
import "./Block.css";

const DOES: Record<Deed, Key> = {
  read: "lite.does.read",
  edit: "lite.does.edit",
  check: "lite.does.check",
  run: "lite.does.run",
};

/** What is asked for or being done for an instruction, in one line. */
export const nowOf = ({ asked, does }: Instruction, branch: string | null): string | null =>
  asked ? asksFor(asked, branch) : does && t(DOES[does]);

/** The state in words, for a screen reader. Everyone else sees it. */
export function stateOf(look: Look, part: number | null, stopped = false): string {
  if (look !== "doing") return t(`lite.state.${look}`);
  // That it stopped stands on the block itself. It is not in progress any more.
  if (stopped) return part === null ? "" : formatNumber(part, { style: "percent" });
  return part === null ? t("lite.state.doing") : t("lite.state.share", { part });
}

export interface FaceProps {
  id: string;
  name: string;
  look: Look;
  /** 0 to 1; null when nobody said how far it is. */
  part: number | null;
  later?: boolean;
  stopped?: boolean;
  opened?: boolean;
  /** What is being done, one line. */
  now?: string | null;
  /** Who works on it. */
  who?: WhoProps | false;
  /** Who finished it: shown where several did (`by`), always said to a screen reader. */
  by?: Tool | null;
  finished?: readonly Tool[];
  /** A step can be opened. An instruction has nothing more to say. */
  onPress?: (id: string) => void;
  children?: ReactNode;
}

/** One sentence for who hears it (15.4). What is seen stands below each other, with nothing between. */
const sentence = (...parts: (string | null | undefined | false)[]): string =>
  parts.filter(Boolean).join(", ");

/**
 * The state for who hears it, and the name of the button it stands in: `says` and since when. The
 * minutes go on in here, so that they draw no block (17).
 */
function Said({ state, says, since }: { state: string; says: string; since: number | null }) {
  const own = useRef<HTMLSpanElement>(null);
  const all = useNow((now) => sentence(says, since !== null && duration(Math.max(0, now - since))));
  useLayoutEffect(() => {
    own.current!.parentElement!.ariaLabel = all;
  }, [all]);
  return (
    <span ref={own} className="ui-unseen">
      {state}
    </span>
  );
}

/** What one block looks like. */
function Face(props: FaceProps) {
  const { id, name, look, part, later, stopped, opened, now, who, by, onPress, children } = props;
  const agents = (who ? who.agents : (props.finished ?? [])).map((agent) => AGENTS[agent].name);
  const state = stateOf(look, part, stopped);
  // Below an opened block stands who works on it, and is read there.
  const isWhole = !opened && Boolean(who);
  const says = isWhole
    ? sentence(name, state, now, ...agents, stopped && t("lite.stopped"))
    : sentence(name, state, ...(who ? [] : agents));
  const long = isLong(name, look !== "done" ? "plain" : by ? "mark" : "check") && !opened;
  const face = useRef<HTMLButtonElement>(null);
  // A name that needs more than its two lines is whole at the pointer and at the focus.
  useLayoutEffect(() => {
    const { dataset, firstElementChild: title } = face.current!;
    if (long && title!.scrollHeight > title!.clientHeight + 1) dataset.tip = name;
    else delete dataset.tip;
  }, [long, name]);
  const others = (props.finished ?? []).filter((agent) => agent !== by);
  return (
    <div
      ref={usePart(PART.block(id))}
      data-block={id}
      className={names(
        "lite-block",
        `lite-${look}`,
        later && "lite-later",
        stopped && "lite-stopped",
        opened && "lite-opened",
        (long || (!now && Boolean(who))) && "lite-middle",
        long && "lite-long",
        by && "lite-by",
      )}
    >
      <button
        ref={face}
        type="button"
        tabIndex={-1}
        className="lite-face"
        aria-expanded={onPress ? opened === true : undefined}
        onClick={onPress && (() => onPress(id))}
      >
        <b className="lite-name">{name}</b>
        <Said
          state={sentence(state, ...others.map((agent) => AGENTS[agent].name))}
          says={says}
          since={isWhole && who && !stopped ? who.since : null}
        />
        {!opened && now && <Cut className="lite-now">{now}</Cut>}
        {!opened && who && <Who {...who} />}
        {!opened && by && (
          <span className="lite-mark">
            <AgentMark agent={by} />
          </span>
        )}
        {!opened && look === "done" && <Icon name="check" size={14} weight={2.2} />}
      </button>
      {children}
    </div>
  );
}

export interface StepBlockProps {
  step: PlanStep;
  look: Look;
  later: boolean;
  stopped: boolean;
  opened: boolean;
  by: Tool | null;
  /** What waits on it. */
  request: AppRequest | null;
}

/** A step of the plan. It is drawn again only when something of it changed. */
export const StepBlock = memo(function StepBlock(props: StepBlockProps) {
  const { step, look, later, stopped, opened, by, request } = props;
  useLanguage();
  const { press } = useContext(MapContext);
  const agents = agentsOf(step.owners);
  const waits = look === "waiting" ? request : null;
  const branch = useBranch(waits);
  const works = look === "doing" || look === "waiting";
  const all = waits && agents.length === 0 ? [waits.agent] : agents;
  // What it was doing when it asked says less. Which version to keep the step says itself.
  const saysItself = waits?.kind === "conflict" && waits.where !== "terminal" && step.now !== null;
  const now = waits && !saysItself ? asksFor(waits, branch) : step.now;
  const since = waits ? waits.at : step.started;
  return (
    <Face
      id={step.id}
      name={step.name}
      look={look}
      part={step.part}
      later={later}
      stopped={stopped}
      opened={opened}
      now={works ? now : null}
      by={by}
      finished={look === "done" ? agents : undefined}
      who={works && { agents: all, since, waiting: waits !== null, stopped }}
      onPress={press}
    >
      {opened && (
        <More step={step} look={look} now={works ? now : null}>
          {(works || (look === "done" && agents.length > 0)) && (
            <Who
              all
              agents={all}
              since={since}
              until={look === "done" ? step.ended : null}
              waiting={waits !== null}
              stopped={stopped}
            />
          )}
        </More>
      )}
    </Face>
  );
});

/** A feature from afar. A press goes to its steps. */
export const FeatureBlock = memo(function FeatureBlock({
  feature,
  look,
  later,
  stopped,
  agents,
}: {
  feature: Feature;
  look: Look;
  later: boolean;
  stopped: boolean;
  /** The agents at work, one word: a list would be another one each time. */
  agents: string;
}) {
  useLanguage();
  const { press } = useContext(MapContext);
  const { id, name, percent } = feature;
  const works = look === "doing" || look === "waiting";
  const tools = (agents === "" ? [] : agents.split(" ")) as Tool[];
  const share = formatNumber(percent / 100, { style: "percent" });
  const state = stopped ? t("lite.stopped") : stateOf(look, null);
  return (
    <div
      ref={usePart(PART.block(id))}
      data-block={id}
      className={names(
        "lite-block lite-feature",
        `lite-${look}`,
        later && "lite-later",
        stopped && "lite-stopped",
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        className="lite-face"
        aria-label={sentence(
          ...[name, state, works && share],
          ...tools.map((tool) => AGENTS[tool].name),
        )}
        onClick={() => press(id)}
      >
        <Cut className="lite-name">{name}</Cut>
        <span className="ui-unseen">{state}</span>
        {works && (
          <span className="lite-at">
            {tools.length > 0 && <AgentMarks agents={tools} />}
            {share}
          </span>
        )}
        {look === "done" && <Icon name="check" size={14} weight={2.2} />}
      </button>
    </div>
  );
});

/** What the person asked for in a conversation without a plan (8.7). */
export const InstructionBlock = memo(function InstructionBlock({ of }: { of: Instruction }) {
  useLanguage();
  const { id, state, share, owners, text, since, asked, stopped } = of;
  const branch = useBranch(asked);
  return (
    <Face
      id={id}
      name={tc(text)}
      look={state}
      part={state === "done" ? 1 : share}
      stopped={stopped}
      now={nowOf(of, branch)}
      who={
        state !== "done" && {
          ...{ agents: agentsOf(owners), since, waiting: state === "waiting", stopped },
        }
      }
      finished={state === "done" ? agentsOf(owners) : undefined}
    />
  );
});
