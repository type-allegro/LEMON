// The approval card above the composer (docs/extension.md section 8.5, `session-live-*.png` and
// `remote-connected-*.png`): who asks for what, how long it waits, the agent's reason, the files or
// the command, the risk, and Approve (alt+a), Deny (alt+d), Always allow with its menu. The session
// window mounts it and forwards alt+a and alt+d with `approveMessage` and `denyMessage`.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { saidOf } from "../../src/shared/does";
import type { Approval } from "../../src/shared/session";
import { keyLabel, t, tc } from "../l10n";
import { RiskChips } from "../risk/RiskChips";
import { keep } from "../words";
import {
  alwaysMenuPlace,
  covers,
  type MenuLayer,
  type ApprovalMessage,
  alwaysLabel,
  approveMessage,
  asks,
  denyMessage,
  prefill,
  relativeCwd,
  ruleMessage,
  waited,
  whyNoRule,
} from "./model";
import { RuleForm } from "./RuleForm";
import "./approval.css";

export interface ApprovalCardProps {
  approval: Approval;
  /** The host clock now, in Unix milliseconds: `Waiting 0:42` counts from `approval.requested`. */
  now: number;
  /** The text in the composer: it goes with Deny as the reason. */
  composerText?: string;
  /**
   * Whether the composer under the card writes a message to this session, which goes with Deny:
   * only then does the card say so (N5-P2-2). In `New task` or `Isolated Run` the text is a task.
   */
  reasonBelow?: boolean;
  /** The root of the session's workspace: the working directory is shown relative to it (N5-P2-5). */
  root?: string;
  onMessage: (message: ApprovalMessage) => void;
  /** Desktop does not answer: Approve, Deny, Always allow and its menu are off (section 15.4). */
  disabled?: boolean;
  /** Replaces the desktop note, such as the note of an answer sent as the link dropped. */
  note?: ReactNode;
  /** Requests of the session that wait besides this one, and how to look at the next. */
  more?: number;
  onNext?: () => void;
  /** The worktree of the session, by its folder's name, when it is a Run's. */
  worktree?: string;
  /** Opens the rule form: `Always allow…` of the notification (section 6.7). */
  ruleOpen?: boolean;
}

/** `1 more request waits in this session.` with `Show next`, on both cards. */
export function MoreRequests({ more, onNext }: { more: number; onNext?: () => void }) {
  if (more <= 0) return null;
  return (
    <p className="ap-note ap-more-requests">
      {t("approval.more", { count: more })}
      {onNext ? (
        <button type="button" className="ap-link" onClick={onNext}>
          {t("approval.next")}
        </button>
      ) : null}
    </p>
  );
}

/**
 * Whether the page can show a popover in the top layer. The webview always can; an engine that
 * cannot (jsdom) would only hide a `popover` element, so the menu stays a fixed box there.
 */
function canLayer(): boolean {
  return typeof HTMLElement.prototype.showPopover === "function";
}

/**
 * Where the `⌄` menu `menu` opens in the window (alwaysMenuPlace), from the box of its split button
 * `split`: its whole size, measured as if no height were held, and the window without its
 * scrollbars. A layout engine that measures nothing (jsdom) gives the boxes alone.
 */
function placeMenu(menu: HTMLElement, split: HTMLElement): MenuLayer {
  const box = menu.getBoundingClientRect();
  const view = document.documentElement;
  return alwaysMenuPlace(
    split.getBoundingClientRect(),
    {
      width: menu.offsetWidth || box.width,
      // The items' whole height, whatever height is held, and the borders.
      height: menu.scrollHeight
        ? menu.scrollHeight + menu.offsetHeight - menu.clientHeight
        : box.height,
    },
    {
      width: view.clientWidth || window.innerWidth,
      height: view.clientHeight || window.innerHeight,
    },
    getComputedStyle(split).direction === "rtl",
  );
}

/**
 * A button's label with its key as a key chip, in the order of the language (`Approve Alt+A`): the
 * accessible name stays the label and the key (P1-1, lemon.css .btn .kbd).
 */
function WithKey({ label, command }: { label: string; command: string }) {
  const key = keyLabel(command);
  if (!key) return <>{label}</>;
  const pieces = t("approval.withKey", { label: "{label}", key: "{key}" }).split(
    /(\{label\}|\{key\})/,
  );
  return (
    <>
      {pieces.map((piece, index) =>
        piece === "{label}" ? (
          <span key={index}>{label}</span>
        ) : piece === "{key}" ? (
          <kbd key={index}>{key}</kbd>
        ) : (
          piece
        ),
      )}
    </>
  );
}

/**
 * The card's heading with the command in code type (`session-live-*.png`): the command is said
 * once, here. A command of several lines shows its first line; the Command row holds the rest.
 */
function AsksHeading({ approval, text }: { approval: Approval; text: string }) {
  const command = approval.kind === "command" ? approval.detail.command : undefined;
  const at = command ? text.indexOf(command) : -1;
  if (!command || at < 0) return <>{keep(text)}</>;
  const [first = ""] = command.split("\n");
  return (
    <>
      {text.slice(0, at)}
      <code className="ap-asks-command">{keep(first === command ? command : `${first} …`)}</code>
      {text.slice(at + command.length)}
    </>
  );
}

function DiffLines({ diff }: { diff: string }) {
  const lines = diff.replace(/\n$/, "").split("\n");
  return (
    <pre className="ap-diff" data-scroll="both" aria-label={t("approval.diff")}>
      {lines.map((line, i) => {
        const kind =
          line.startsWith("+++") || line.startsWith("---")
            ? "head"
            : line.startsWith("+")
              ? "add"
              : line.startsWith("-")
                ? "del"
                : line.startsWith("@@")
                  ? "hunk"
                  : "same";
        return (
          <span key={i} className={`ap-diff-${kind}`}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

export function ApprovalCard({
  approval,
  now,
  composerText,
  reasonBelow = true,
  root,
  onMessage,
  disabled = false,
  note,
  more = 0,
  onNext,
  ruleOpen = false,
  worktree,
}: ApprovalCardProps) {
  const id = useId();
  const card = useRef<HTMLElement>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(ruleOpen);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [layer, setLayer] = useState<MenuLayer | null>(null);
  // While desktop does not answer the menu is closed, and stays closed once it answers again.
  const open = menuOpen && !disabled;
  const files = approval.detail.files ?? [];
  const desktop = approval.host !== "local";
  const typed = (composerText ?? "").trim() !== "";
  const prefilled = prefill(approval, null);
  // Without a rule that answers this request the next time the card offers none (section 8.4).
  const noRule = whyNoRule(approval);
  const said = saidOf(approval);
  const asked = asks(approval, tc);
  // Where the command runs, from the root of the session's tree: nothing at the root itself
  // (N5-P2-5), but the worktree of a Run by its letter, `in worktree b`.
  const cwd = relativeCwd(approval.detail.cwd, root);
  const folder =
    worktree && approval.detail.cwd && cwd !== approval.detail.cwd
      ? t("approval.cwdWorktree", { worktree: cwd ? `${worktree}/${cwd}` : worktree })
      : cwd
        ? t("approval.cwd", { cwd })
        : null;
  // The heading says a one-line command; only a longer one keeps a row of its own.
  const commandRow =
    approval.detail.command !== undefined &&
    (approval.kind !== "command" ||
      approval.detail.command.includes("\n") ||
      !asked.includes(approval.detail.command));

  useEffect(() => {
    if (disabled) setMenuOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (ruleOpen) setEditing(true);
  }, [ruleOpen]);
  // The form takes the place of the control that opened it, and the focus with it.
  useEffect(() => {
    if (editing)
      card.current?.querySelector<HTMLElement>(".ap-rule input, .ap-rule select")?.focus();
  }, [editing]);

  // Before the menu is painted: it goes into the top layer, a manual popover, and is placed in the
  // window from its split button; it follows the button while the window scrolls or resizes. It
  // leaves the top layer as it leaves the page (closing takes it out of the markup), so a press
  // outside leaves the focus where the press put it.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    // The parent is the split button: Always allow and its `⌄`.
    const split = menu?.parentElement;
    if (!open || !menu || !split) return;
    if (menu.hasAttribute("popover") && !menu.matches(":popover-open")) menu.showPopover();
    const follow = (event?: Event) => {
      // Its own items scrolling under a held height move nothing.
      if (event?.target instanceof Node && menu.contains(event.target)) return;
      setLayer(placeMenu(menu, split));
    };
    follow();
    window.addEventListener("resize", follow);
    document.addEventListener("scroll", follow, true);
    return () => {
      window.removeEventListener("resize", follow);
      document.removeEventListener("scroll", follow, true);
      setLayer(null);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    // A press outside the menu and its `⌄` closes it; the focus stays where the press put it.
    const outside = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) || moreRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  /** Closes the menu and gives the focus back to `⌄`, as a menu does. */
  const closeMenu = () => {
    setMenuOpen(false);
    moreRef.current?.focus();
  };

  // Beside the buttons, where the eye already is: what Deny sends, while the composer under the
  // card writes to this session (N5-P2-2), or where a desktop answer goes.
  const asideText = desktop ? "approval.desktop" : reasonBelow ? "approval.typedReason" : null;
  const aside = (
    <div className="ap-aside">
      {note ?? (asideText ? <p className="ap-note">{t(asideText)}</p> : null)}
    </div>
  );

  // While desktop does not answer nothing leaves the card, whatever reaches a handler (15.4).
  const send = (message: ApprovalMessage) => {
    if (!disabled) onMessage(message);
  };
  const choose = (message: ApprovalMessage) => {
    setMenuOpen(false);
    send(message);
  };

  return (
    <section
      className="ap-card"
      ref={card}
      aria-labelledby={`${id}-asks`}
      data-approval={approval.id}
      data-state={approval.state}
    >
      <header className="ap-head">
        <span className="codicon codicon-shield ap-icon" aria-hidden="true" />
        <h3 id={`${id}-asks`} className="ap-asks ap-asks-request">
          <AsksHeading approval={approval} text={asked} />
        </h3>
        <p className="ap-waiting">
          {t("approval.waitingPaused", { time: waited(now - approval.requested) })}
        </p>
      </header>
      {folder ? (
        <p className="ap-cwd" title={approval.detail.cwd}>
          {folder}
        </p>
      ) : null}
      <MoreRequests more={more} onNext={onNext} />

      {approval.detail.reason ? (
        <div className="ap-row">
          <span className="ap-label">{t("approval.reason")}</span>
          <p className="ap-reason">
            {keep(approval.detail.reason.text)}
            {/* Agent claim, gray with the dashed outline and $(comment) (section 9.1). */}
            <span className="ap-badge ap-claim" data-tool={approval.tool}>
              <span className="codicon codicon-comment" aria-hidden="true" />
              {t("approval.claim")}
            </span>
          </p>
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className="ap-row">
          <span className="ap-label">{t("approval.files")}</span>
          <div className="ap-files-line">
            <ul className="ap-files">
              {files.map((file) => (
                <li key={file.path}>
                  <span className="codicon codicon-file" aria-hidden="true" />
                  <span className="ap-path">{file.path}</span>
                  <span className="ap-lines">
                    {t("approval.lines", { added: file.added, removed: file.removed })}
                  </span>
                </li>
              ))}
            </ul>
            {approval.detail.diff ? (
              <button
                type="button"
                className="ap-link"
                aria-expanded={diffOpen}
                onClick={() => setDiffOpen((open) => !open)}
              >
                {diffOpen ? t("approval.hideDiff") : t("approval.showDiff")}
              </button>
            ) : null}
          </div>
          {diffOpen && approval.detail.diff ? <DiffLines diff={approval.detail.diff} /> : null}
        </div>
      ) : commandRow && approval.detail.command ? (
        <div className="ap-row">
          <span className="ap-label">{t("approval.command")}</span>
          <code className="ap-command">{keep(approval.detail.command)}</code>
        </div>
      ) : approval.detail.input !== undefined ? (
        <div className="ap-row">
          <span className="ap-label">{t("approval.input")}</span>
          <code className="ap-command">{JSON.stringify(approval.detail.input)}</code>
        </div>
      ) : null}

      <div className="ap-row">
        <span className="ap-label">{t("approval.risk")}</span>
        <div id={`${id}-risk`} className="ap-said">
          <RiskChips signals={approval.risk} />
          {said.does.length > 0 ? (
            <span className="ap-does">{keep(said.does.map(tc).join(" · "))}</span>
          ) : null}
          {said.none ? <span className="ap-none">{tc(said.none)}</span> : null}
        </div>
      </div>

      {editing ? (
        <RuleForm
          draft={prefilled}
          tool={approval.tool}
          session={approval.session}
          saveLabel={t("approval.rule.save")}
          why={noRule}
          asked={`${id}-risk`}
          onCancel={() => setEditing(false)}
          onSave={(draft) => {
            setEditing(false);
            send(ruleMessage(approval, { ...draft, risk: prefilled.risk }));
          }}
        />
      ) : (
        <div className="ap-actions">
          <button
            type="button"
            className="ap-primary"
            disabled={disabled}
            onClick={() => send(approveMessage(approval))}
          >
            <span className="codicon codicon-check" aria-hidden="true" />
            <WithKey label={t("approval.approve")} command="approve" />
          </button>
          <button
            type="button"
            className="ap-secondary"
            disabled={disabled}
            onClick={() => send(denyMessage(approval, composerText))}
          >
            <span className="codicon codicon-circle-slash" aria-hidden="true" />
            <WithKey label={t("approval.deny")} command="deny" />
          </button>
          <div className="ap-split">
            {noRule === null ? (
              <button
                type="button"
                className="ap-secondary"
                title={covers(prefilled.match) ?? undefined}
                disabled={disabled}
                onClick={() => send(ruleMessage(approval, prefilled))}
              >
                {alwaysLabel(approval)}
              </button>
            ) : null}
            <button
              type="button"
              className={noRule === null ? "ap-secondary ap-more" : "ap-secondary"}
              ref={moreRef}
              aria-label={t("approval.menu")}
              title={t("approval.menu")}
              aria-describedby={noRule === null ? undefined : `${id}-no-rule`}
              aria-haspopup="menu"
              aria-expanded={open}
              disabled={disabled}
              onClick={() => {
                if (!disabled) setMenuOpen((shown) => !shown);
              }}
            >
              {noRule === null ? null : t("approval.menu")}
              <span className="codicon codicon-chevron-down" aria-hidden="true" />
            </button>
            {/* A layer in the top layer, placed from the split button under the `⌄` that opened it
                (N3-P2-9); in the split button's markup, so the keys and the reading order stay. */}
            {open ? (
              <div
                className="ap-menu"
                data-scroll
                role="menu"
                popover={canLayer() ? "manual" : undefined}
                ref={menuRef}
                data-side={layer?.side}
                data-align={layer?.align}
                style={
                  layer
                    ? {
                        top: layer.top,
                        left: layer.left,
                        maxHeight: layer.maxHeight ?? undefined,
                      }
                    : undefined
                }
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    closeMenu();
                    return;
                  }
                  // The arrows, Home and End move between the items; the focus stays on them.
                  const items = Array.from(
                    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
                  );
                  const at = items.indexOf(document.activeElement as HTMLButtonElement);
                  const next =
                    e.key === "ArrowDown"
                      ? (at + 1) % items.length
                      : e.key === "ArrowUp"
                        ? (at - 1 + items.length) % items.length
                        : e.key === "Home"
                          ? 0
                          : e.key === "End"
                            ? items.length - 1
                            : null;
                  if (next === null) return;
                  e.preventDefault();
                  items[next]?.focus();
                }}
              >
                {noRule === null ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      choose(ruleMessage(approval, prefill(approval, approval.session)))
                    }
                  >
                    {t("approval.menu.session")}
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setEditing(true);
                  }}
                >
                  {t("approval.menu.editRule")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => choose(approveMessage(approval))}
                >
                  {t("approval.menu.once")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => choose(denyMessage(approval, composerText, "denyStop"))}
                >
                  {t("approval.menu.denyStop")}
                </button>
              </div>
            ) : null}
          </div>
          {aside}
        </div>
      )}
      {!editing && noRule !== null ? (
        <p id={`${id}-no-rule`} className="ap-note">
          {noRule}
        </p>
      ) : null}

      {/* While the rule form stands in for Approve and Deny there is no Deny for a typed message to
          go with, so the card does not say it does (N4-P2-16); where a desktop answer goes, or the
          note of an answer sent as the link dropped, still applies to `Save rule and approve`. */}
      {editing && (desktop || note) ? aside : null}
      {!editing && typed && reasonBelow && (desktop || note) ? (
        <p className="ap-note">{t("approval.typedReason")}</p>
      ) : null}
    </section>
  );
}
