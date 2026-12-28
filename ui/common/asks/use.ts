// What the cards share: one answer on its way at a time, what was typed, and a body that scrolls.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { AGENTS } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useDecision } from "../../state/decide.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { fieldOf } from "./answers.ts";
import { goOnAfter } from "./focus.ts";

/** The answers of a card. Only the pressed button turns, the others are off until it is known. */
export function useAnswer(request: string) {
  const { send, off, busy, refused } = useDecision(request);
  const [pressed, setPressed] = useState<string | null>(null);
  const ready = useHostReady();
  const why = ready ? undefined : t("app.host.away");
  return {
    send,
    refused,
    off: off || busy,
    why,
    /** For the button of this name. */
    of: (button: string) => ({
      busy: busy && pressed === button,
      off: off || (busy && pressed !== button),
      why,
    }),
    /** Sends the answer of a button; the focus goes on when the host took it. */
    press: (button: string, sent: () => Promise<object | null>) => {
      setPressed(button);
      void sent().then((taken) => taken && goOnAfter(request));
    },
  };
}
export type Answer = ReturnType<typeof useAnswer>;

/** What the person typed in a field of a request. */
export const useKept = (...field: Parameters<typeof fieldOf>): string =>
  useView((view) => view.typed[fieldOf(...field)] ?? "");

/** The agent with its sub-agent (section 7.10), or all whose work is asked about (7.14). */
export function agentOf({ agent, agents = [agent], subagent }: AppRequest): string {
  const who = agents.map((one) => AGENTS[one].name).join(", ");
  return subagent === null
    ? who
    : t("ask.who", { agent: who, subagent: subagent || t("ask.subagent") });
}

/** The name of the step a request belongs to. */
export const useStepName = ({ project, step }: AppRequest): string | null =>
  useData(
    ({ plans }) =>
      plans[project]?.steps.find((one) => step !== null && one.id === step)?.name ?? null,
  );

/** What a request is about: its step. A result has all of the work, so it has the name that was given. */
export function useAbout(request: AppRequest): string | null {
  const step = useStepName(request);
  const { title } = request.title.args;
  return request.detail.kind === "apply" && typeof title === "string" ? title : step;
}

/** The name of the project it is of, when another one is on screen (section 5.8). */
export function useElsewhere({ project }: AppRequest): string | null {
  const shown = useView((view) => view.project);
  const name = useData(({ projects }) => projects.find(({ id }) => id === project)?.name);
  return shown === null || shown === project ? null : (name ?? t("ask.elsewhere"));
}

/** The branch the project of a request stands on. */
export const useBranch = (request: AppRequest | null): string | null =>
  useData(({ projects }) => projects.find(({ id }) => id === request?.project)?.branch ?? null);

/**
 * For a box around an element that may be higher than it. When it is, the box can have the focus, so
 * the arrow keys scroll it, and it says so in `data-scrolls`; `data-more` while there is more below.
 * Where the box cuts nothing itself, the one that `outer` selects around it scrolls it.
 */
export function useScrolls<E extends HTMLElement>(outer?: string): RefObject<E | null> {
  const box = useRef<E>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const around = outer === undefined ? null : element.closest(outer);
    const look = () => {
      const over = element.scrollHeight - element.clientHeight;
      element.toggleAttribute("data-scrolls", over > 1);
      element.toggleAttribute("data-more", over - element.scrollTop > 1);
      const isOpen = around !== null && getComputedStyle(element).overflowY === "visible";
      const isBy = isOpen && around.scrollHeight - around.clientHeight > 1;
      if (over > 1 || isBy) element.tabIndex = 0;
      else element.removeAttribute("tabindex");
    };
    const watch = new ResizeObserver(look);
    if (around) watch.observe(around);
    watch.observe(element);
    if (element.firstElementChild) watch.observe(element.firstElementChild);
    element.addEventListener("scroll", look, { passive: true });
    return () => {
      watch.disconnect();
      element.removeEventListener("scroll", look);
    };
  }, [outer]);
  return box;
}
