// The small parts of a card, as the reference draws them.
import { Maximize2 } from "lucide-react";
import type { ReactNode } from "react";
import type { AppRequest } from "../../shared/app.ts";
import { Counts, duration, names, tip, useNow } from "../base/index.ts";
import { focusWhenMade } from "../common/asks/focus.ts";
import { useBranch } from "../common/asks/use.ts";
import { Told } from "../common/asks/words.tsx";
import { t, tc } from "../l10n/index.ts";
import { KitIcon } from "../kit/KitIcon.tsx";
import type { Look } from "../kit/look.ts";

/** What a request asks, on its card and in its row. */
export function useTitle(request: AppRequest): string {
  const branch = useBranch(request);
  if (request.kind === "plan") return t("ask.plan.start");
  if (request.kind !== "apply" || (request.detail.kind === "apply" && request.detail.rest))
    return tc(request.title);
  return branch === null ? t("ask.apply.project") : t("ask.apply.to", { branch });
}

/** The number a request has on its card, on its step and on its clip. */
export const Pin = ({ number }: { number: number }) => (
  <em className="cd-pin">
    <span className="ui-unseen">{t("card.number", { number })}</span>
    <span aria-hidden="true">{number}</span>
  </em>
);

const MINUTE = 60_000;

/** How long a request waits: `4분째` in the canvas, `4분` at the end of a line of the timeline. */
export function Since({ at, look }: { at: number; look: Look }) {
  const text = useNow((now) => {
    const waited = Math.max(0, now - at);
    if (waited < MINUTE) return t("card.now");
    return look === "canvas" ? t("card.since", { time: duration(waited) }) : duration(waited);
  });
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}

/** Opens a page with more of the request. */
export const Larger = ({ label, onPress }: { label: string; onPress: () => void }) => (
  <button type="button" className="cd-larger" aria-label={label} {...tip(label)} onClick={onPress}>
    <Maximize2 size={14} strokeWidth={1.75} aria-hidden="true" />
  </button>
);

/** Puts a card back into the line it was opened from. */
export const Fold = ({ onPress }: { onPress: () => void }) => {
  const label = t("parts.dialog.close");
  return (
    <button
      type="button"
      className="cd-larger cd-fold"
      aria-label={label}
      {...tip(label)}
      onClick={onPress}
    >
      <KitIcon name="chevron-up" size={15} />
    </button>
  );
};

/** Where a value comes from: the words of the agent, or a check that ran. */
export const Source = ({ of }: { of: "says" | "verified" }) => (
  <em className={names("cd-source", `cd-source-${of}`)}>{t(`card.${of}`)}</em>
);

/** A press at the foot of a card that is no answer by itself. */
export const Link = ({
  children,
  onPress,
  open,
  isFocused = false,
  off,
  why,
}: {
  children: ReactNode;
  onPress: () => void;
  /** For one that shows and hides something. */
  open?: boolean;
  /** What it had opened was closed a moment ago. */
  isFocused?: boolean;
  off?: boolean;
  why?: string;
}) => (
  <button
    ref={isFocused ? focusWhenMade : undefined}
    type="button"
    className="cd-link"
    aria-expanded={open}
    aria-description={off ? why : undefined}
    disabled={off}
    onClick={onPress}
  >
    {children}
  </button>
);

export interface Fact {
  id: string;
  name: string;
  value: ReactNode;
}

/** What is known about a request, name by name. */
export const Known = ({ rows }: { rows: readonly (Fact | false | null)[] }) => {
  const all = rows.filter((row) => row !== null && row !== false);
  if (all.length === 0) return null;
  return (
    <dl className="cd-known">
      {all.map(({ id, name, value }) => (
        <div key={id}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
};

/** Where a rule counts, one of two: a press on one chooses it and answers nothing. */
export const Scope = ({
  everywhere,
  onChoose,
}: {
  everywhere: boolean;
  onChoose: (everywhere: boolean) => void;
}) => (
  <div className="cd-scope" role="group" aria-label={t("card.always.scope")}>
    {[false, true].map((one) => (
      <button
        key={String(one)}
        type="button"
        aria-pressed={one === everywhere}
        onClick={() => onChoose(one)}
      >
        {t(one ? "card.always.everywhere" : "card.always.here")}
      </button>
    ))}
  </div>
);

export interface PickProps {
  /** The mark of whose answer it is. */
  mark?: ReactNode;
  title: ReactNode;
  about?: ReactNode;
  busy: boolean;
  off: boolean;
  why?: string;
  onPress: () => void;
}

/** One answer of several that weigh the same: a press on it is the answer. */
export const Pick = ({ mark, title, about, busy, off, why, onPress }: PickProps) => (
  <button
    type="button"
    className={names("cd-pick", mark !== undefined && "cd-pick-marked")}
    disabled={off}
    aria-description={off ? why : undefined}
    aria-busy={busy || undefined}
    aria-disabled={busy || undefined}
    onClick={busy ? undefined : onPress}
  >
    {busy ? <i className="ui-turning" /> : mark}
    <b>{title}</b>
    {about && <span>{about}</span>}
  </button>
);

export interface FilesProps {
  files: readonly { path: string; added: number; removed: number; reason?: string | null }[];
}

/** The files of a request with their numbers and why each was changed. */
export const Files = ({ files }: FilesProps) => (
  <ul className="cd-files">
    {files.map(({ path, added, removed, reason }) => (
      <li key={path}>
        <code>{path}</code>
        <Counts added={added} removed={removed} />
        {reason && (
          <small>
            <Told>{reason}</Told>
          </small>
        )}
      </li>
    ))}
  </ul>
);
