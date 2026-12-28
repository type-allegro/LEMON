// What every card has: its head, a body that scrolls, and the answers below it, always in view.
import { useEffect, useId, useRef, type ReactNode } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import { AgentMark, AgentMarks, Cut, Elapsed, Icon } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { codeInside } from "./names.ts";
import { isByKeys } from "../../state/focus.ts";
import { agentOf, useElsewhere, useScrolls } from "./use.ts";

export type Size = "lite" | "pro";

export interface CardProps<D = AppRequest["detail"]> {
  request: AppRequest;
  detail: D;
  size: Size;
  /** The person opened it with a press, so the focus goes with it. */
  byPerson: boolean;
}

/** A sentence of the host, its names in the letters of a program. */
export const Sentence = ({ said }: { said: Coded }) =>
  codeInside(said).map(({ code, text }, i) => (code ? <code key={i}>{text}</code> : text));

/** The project of a request that is not of the one on screen. */
export function Elsewhere({ request }: { request: AppRequest }) {
  const project = useElsewhere(request);
  if (project === null) return null;
  return (
    <span className="asks-project">
      <Icon name="folder" />
      <span className="ui-unseen">{t("ask.project")}</span>
      <Cut>{project}</Cut>
    </span>
  );
}

/** Who asks: in Lite the step the agent works on, else its name. Several are named all. */
export function Who({ request, about }: { request: AppRequest; about: string | null }) {
  const isNamed = about === null || request.subagent !== null;
  return (
    <>
      <Elsewhere request={request} />
      {request.agents ? (
        <AgentMarks agents={request.agents} named={isNamed} />
      ) : (
        <AgentMark agent={request.agent} named={isNamed} />
      )}
      <Cut>{isNamed ? agentOf(request) : about}</Cut>
    </>
  );
}

export interface FrameProps extends Pick<CardProps, "request" | "size" | "byPerson"> {
  title: ReactNode;
  /** What it belongs to, such as a step or a plan. Lite says it in the place of the agent. */
  about: string | null;
  children?: ReactNode;
  /** The fields and the buttons. */
  foot?: ReactNode;
  /** Why the host did not take the last answer, in its own words. */
  refused: string | null;
  /** The buttons say their keys. Lite has no room for them. */
  hasKeys?: boolean;
}

const showWhole = (target: EventTarget) => {
  if (target instanceof Element) target.scrollIntoView({ block: "nearest" });
};

export function Frame({
  request,
  size,
  byPerson,
  title,
  about,
  children,
  foot,
  refused,
  hasKeys = false,
}: FrameProps) {
  const name = useId();
  const card = useRef<HTMLElement>(null);
  const body = useScrolls<HTMLDivElement>(".asks");
  const isPressed = useRef(byPerson);
  useEffect(() => {
    if (isPressed.current) card.current?.focus();
    isPressed.current = false;
  }, []);
  // How much of a low panel its buttons take, so that what gets the focus comes to stand above them.
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    const watch = new ResizeObserver(() => {
      const buttons = element.querySelector<HTMLElement>(":scope > .asks-foot > .ui-buttons");
      element.style.setProperty("--asks-buttons", `${buttons?.offsetHeight ?? 0}px`);
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const why = useRef<HTMLParagraphElement>(null);
  // In a low panel it stands below what is asked, and the button that was pressed stays in view.
  useEffect(() => {
    if (refused) why.current?.scrollIntoView({ block: "nearest" });
  }, [refused]);
  return (
    <article
      ref={card}
      className="asks-card"
      data-request={request.id}
      data-keys={hasKeys || undefined}
      tabIndex={-1}
      aria-labelledby={name}
    >
      <div ref={body} className="asks-body" role="group" aria-labelledby={name}>
        <div className="asks-inside">
          <header className="asks-head">
            {size === "pro" && <Icon name="down" size={12} weight={2} />}
            <h2 id={name}>{title}</h2>
            <Elapsed since={request.at} waiting />
            <p className="asks-who">
              <Who request={request} about={size === "lite" ? about : null} />
            </p>
          </header>
          {children}
        </div>
      </div>
      {(foot || refused) && (
        // A field grows as it is typed in: in a low panel it would grow behind the buttons. The
        // browser shows only the caret of the one that gets the focus.
        <div
          className="asks-foot"
          onInput={({ target }) => showWhole(target)}
          onFocus={({ target }) => isByKeys() && showWhole(target)}
        >
          {refused && (
            <p ref={why} className="asks-refused" role="alert">
              <Icon name="warn" size={14} />
              {refused}
            </p>
          )}
          {foot}
        </div>
      )}
    </article>
  );
}
