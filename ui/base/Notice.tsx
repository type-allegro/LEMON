import { useEffect, type ReactNode } from "react";
import type { Tool } from "../../shared/journal.ts";
import { t } from "../l10n/index.ts";
import { announce } from "./Announcer.tsx";
import { IconButton } from "./Button.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { AgentMark } from "./Logo.tsx";
import "./Notice.css";

export interface NoticeProps {
  children: ReactNode;
  icon?: IconName;
  /** The mark of the agent it is about, in the place of the icon. */
  agent?: Tool;
  /** Something is being tried. */
  turning?: boolean;
  /** What to do about it. A narrow window has no room for it, so the button has to say it too. */
  note?: ReactNode;
  /** What nothing else says: why it is so, or where to type the words of the button. A narrow window has it on lines of its own. */
  why?: string;
  /** What the person can do about it. */
  actions?: ReactNode;
  /** With it, a cross at the end takes the line away. */
  onClose?: () => void;
}

/** One line over the whole width about the window itself. It is never yellow: no agent waits here. */
export const Notice = ({
  children,
  icon,
  agent,
  turning = false,
  note,
  why,
  actions,
  onClose,
}: NoticeProps) => (
  <section className="ui-notice" data-region="" tabIndex={-1} aria-label={t("app.notice")}>
    {turning ? (
      <i className="ui-turning" />
    ) : agent ? (
      <AgentMark agent={agent} size={14} />
    ) : (
      icon && <Icon name={icon} />
    )}
    <b>{children}</b>
    {note && <p>{note}</p>}
    {why && <p className="ui-notice-why">{why}</p>}
    {actions}
    {onClose && (
      <IconButton className="ui-notice-close" icon="x" label={t("app.hide")} onClick={onClose} />
    )}
  </section>
);

/**
 * Tells a screen reader a line that came by itself, once for each `about`. A live region that comes
 * together with its text is not read by every screen reader, so the one of the window says it.
 */
export function useTold(about: string, text: string): void {
  // The text is another one when the language changes, and that is no news.
  useEffect(() => announce(text), [about]);
}

/** A notice that comes by itself. `about` is what it says, whatever the language. */
export function ToldNotice({
  about,
  children,
  ...notice
}: Omit<NoticeProps, "children"> & { about: string; children: string }) {
  useTold(about, notice.why ? `${children} ${notice.why}` : children);
  return <Notice {...notice}>{children}</Notice>;
}
