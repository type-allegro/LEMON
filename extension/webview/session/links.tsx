// Where a link in the session leads (docs/extension.md section 6.4): a risk of RISK, the request of
// a notification, a decision's source, `Open episode #14`. Every one goes through `lead` of the
// session page: to a row that is loaded at once, else through the window, which loads its page.
import type { LinkTarget, TimelineTarget } from "../../src/shared/messages";
import { t } from "../l10n";
import { Control, Icon, IconButton } from "./Parts";
import type { Selected } from "./presentation";

/** The loaded event a link leads to; null when the window has to look for it. */
export function loadedEvent(want: TimelineTarget, { events }: Pick<Selected, "events">) {
  const own = events.filter(({ id, detail }) =>
    "event" in want
      ? id === want.event
      : "request" in want && detail.kind === "approval" && detail.approval === want.request,
  );
  return own.at(-1)?.id ?? null;
}

/**
 * Brings a row to the middle of its timeline, a heading to the top. `scrollIntoView` would move the
 * page around the timeline with it.
 */
export function bring(box: HTMLElement, element: HTMLElement, to: "middle" | "top"): void {
  const [around, own] = [box.getBoundingClientRect(), element.getBoundingClientRect()];
  // A row that is taller than the timeline starts at the top.
  const above = to === "top" ? 0 : Math.max(0, (around.height - own.height) / 2);
  box.scrollTop += own.top - around.top - above;
}

/** Marks an element for a moment. */
export function mark(element: HTMLElement): void {
  // Of an episode its heading: the whole of it can be longer than the window.
  const marked = element.querySelector<HTMLElement>(":scope > summary") ?? element;
  marked.classList.add("session-flash");
  setTimeout(() => marked.classList.remove("session-flash"), 1200);
}

/** The row of an event among those on the page: that of its step, else its own. */
export function rowOf(box: HTMLElement, event: number): HTMLElement | null {
  const found =
    box.querySelector<HTMLElement>(`[data-events~="${event}"]`) ??
    box.querySelector<HTMLElement>(`[data-event-id="${event}"]`);
  return found?.closest<HTMLElement>("li") ?? found;
}

/** Above the timeline: that the page of a link loads, or why the link leads nowhere. */
export function LinkNote({
  target,
  again,
  dismiss,
}: {
  target: LinkTarget;
  again: () => void;
  dismiss: () => void;
}) {
  const { state, want, reason } = target;
  if (state === "here") return null;
  const what = "event" in want ? "event" : "request" in want ? "request" : "episode";
  return (
    <div className="session-banner session-link-note" role="status" data-link={state}>
      <span>
        <Icon name={state === "loading" ? "loading codicon-modifier-spin" : "info"} />{" "}
        {state === "loading"
          ? t("session.link.loading")
          : state === "gone"
            ? t(`session.link.gone.${what}`)
            : t("session.link.failed", { reason: reason ?? "" })}
      </span>
      {state === "failed" && (
        <Control className="link" onClick={again}>
          {t("session.gap.again")}
        </Control>
      )}
      {state !== "loading" && (
        <IconButton icon="close" label={t("session.dismiss")} onClick={dismiss} />
      )}
    </div>
  );
}
