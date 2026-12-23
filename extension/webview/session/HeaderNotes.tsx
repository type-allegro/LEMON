// What the session header says about how LEMON reaches a session (docs/extension.md sections 6.4,
// 7.2, 7.3, 11.6 and 19.4): the control part of the meta line, and the notes under it.
import type { Session } from "../../src/shared/journal";
import { t, tc } from "../l10n";
import { keep } from "../words";
import { Control, Icon } from "./Parts";
import type { Send } from "./presentation";

/** The command that puts `/hooks` on the clipboard (`COPY_COMMAND` of extension/src/codexTrust.ts). */
export const COPY_HOOKS_COMMAND = "lemon.copyHooksCommand";

/**
 * The control of an agent session (section 11.6: `Driven by LEMON`, `Attached`, `Observed`) and,
 * for a session LEMON drives, where it works (section 6.4: `Direct in this folder`, `Isolated Run
 * #n`). A person or git session has neither.
 */
export function controlParts(
  session: Pick<Session, "control" | "run">,
  numbers?: Record<string, number>,
): string[] {
  const parts: string[] = [];
  if (session.control) parts.push(t(`session.control.${session.control}`));
  const run = runNumber(session.run, numbers);
  if (session.run)
    parts.push(run === null ? t("session.isolatedRun") : t("session.isolated", { run }));
  else if (session.control === "driven") parts.push(t("session.direct"));
  return parts;
}

/**
 * The number of a session's Run (`#1`). A session carries the Run's ID, which says nothing to the
 * person, so a Run whose number is not known yet is named without one.
 */
export function runNumber(
  run: string | null,
  numbers: Record<string, number> | undefined,
): number | null {
  if (run === null) return null;
  return numbers?.[run] ?? (/^\d+$/.test(run) ? Number(run) : null);
}

/** Whether the header shows the hooks-missing notice of section 19.4: a Codex session LEMON does not drive. */
export function hooksMissingShown(
  session: Pick<Session, "tool" | "control" | "hooksMissing">,
): boolean {
  return session.tool === "codex" && session.hooksMissing && session.control !== "driven";
}

/**
 * What LEMON could not read of the session (section 11.1), as sentences of one note: why the
 * connection to it was lost, lines too long to read, lines it does not know. Empty when it read
 * everything.
 */
export function unreadNote(session: Pick<Session, "unread">): string {
  const { link, long = 0, unknown = 0 } = session.unread ?? {};
  return [
    link && tc(link),
    long > 0 && t("session.unread.long", { count: long }),
    unknown > 0 && t("session.unread.unknown", { count: unknown }),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The notes under the meta line: an observed Codex session's control sentence (section 11.6), the
 * process notice that does not stop the session (`LEMON tools are not available in this session`,
 * sections 7.2 and 7.3; never the red process error), what LEMON could not read (section 11.1), and
 * the hooks-missing notice with `Copy /hooks` (section 19.4).
 */
export function HeaderNotes({ session, send }: { session: Session; send: Send }) {
  const observed = session.tool === "codex" && session.control === "observed";
  const notice = session.process?.notice ?? null;
  const hooks = hooksMissingShown(session);
  const unread = unreadNote(session);
  if (!observed && !notice && !hooks && !unread) return null;
  return (
    <div className="session-header-notes">
      {observed && (
        <p className="session-meta" data-note="observed">
          {keep(t("session.observedCodex"))}
        </p>
      )}
      {notice && (
        <p className="session-meta session-note" data-note="notice" role="status">
          <Icon name="info" />
          <span>{keep(tc(notice))}</span>
        </p>
      )}
      {unread && (
        <p className="session-meta session-note" data-note="unread" role="status">
          <Icon name="info" />
          <span>{unread}</span>
        </p>
      )}
      {hooks && (
        <p className="session-meta session-note" data-note="hooksMissing" role="status">
          <span className="session-warning">
            <Icon name="warning" />
          </span>
          <span>
            {keep(t("session.hooksMissing"))}
            <Control
              className="link"
              onClick={() => send({ type: "command", command: COPY_HOOKS_COMMAND })}
            >
              {t("session.copyHooks")}
            </Control>
          </span>
        </p>
      )}
    </div>
  );
}
