// The permission modes Claude Code suggests with a request (docs/desktop.md sections 7.3 and 7.13): each
// is an answer of its own, which allows this once and has Claude Code work in the mode from then on.
import type { AppRequest, CardDecision } from "../../../shared/app.ts";
import { Button, type ButtonProps } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import type { Answer } from "./use.ts";

/** The mode in which Claude Code does not ask for edits: its name alone does not say so. */
const EDITS = "acceptEdits";

/** What is allowed: a request, or the start of a plan. */
type What = "allow" | "start";

/** The modes a request offers: none where it cannot be allowed here, and none of an older host. */
export const modesOf = ({ can, modes = [] }: Pick<AppRequest, "can" | "modes">): string[] =>
  can.includes("allow") ? [...new Set(modes)] : [];

/** What the answer says. A name is shown as Claude Code gives it. */
export const modeText = (what: What, mode: string): string =>
  mode === EDITS ? t(`ask.${what}.edits`) : t(`ask.${what}.mode`, { mode });

/** The name of its button, for the one that turns. */
export const buttonOf = (mode: string) => `mode:${mode}` as const;

/** What it sends. */
export const allowedIn = (approval: string, mode: string): Omit<CardDecision, "change"> => ({
  approval,
  decision: "allow",
  mode,
});

/** The answers of a card with a mode. None is the main one, and none has a key. */
export const Modes = ({
  request,
  answer: { of, press, send },
  what,
  ...look
}: {
  request: AppRequest;
  answer: Pick<Answer, "of" | "press" | "send">;
  what: What;
} & Pick<ButtonProps, "size" | "className">) =>
  modesOf(request).map((mode) => (
    <Button
      key={mode}
      {...look}
      {...of(buttonOf(mode))}
      onClick={() =>
        press(buttonOf(mode), () => send("approval.decide", allowedIn(request.id, mode)))
      }
    >
      {modeText(what, mode)}
    </Button>
  ));
