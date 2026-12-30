import { useId, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import type { Call, Reach } from "../../shared/app.ts";
import { announce } from "../base/Announcer.tsx";
import { GrowField, isEnter } from "../base/Field.tsx";
import { names } from "../base/names.ts";
import { agentName, KitButton, LOOK, type Look } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { holdsCtrl } from "../state/keys.ts";
import { useTyped, useView } from "../state/view.ts";
import { isAway, whereText } from "../where/index.ts";
import { useSend } from "./send.ts";
import { whyNever } from "./standing.ts";
import "./say.css";

export interface ComposerProps {
  /** The conversation the message is for. */
  call: Call;
  look: Look;
  /** An earlier moment of the project is on screen: nothing is sent into it. */
  isPast?: boolean;
  /** What stands at the right of the line below the field, such as the `Controls`. */
  end?: ReactNode;
  /** The field, for who puts the focus there. Null where there is none. */
  field?: Ref<HTMLTextAreaElement>;
}

/** As many characters as the host takes. */
const MOST = 20_000;
const SEND = "Ctrl Enter";

/** What a message does now, where the person would not expect it. */
function lineOf({ agent, reach }: Call, way: Exclude<Reach["send"], "never"> | null) {
  if (way === "tool") return t("say.tool", { agent: agentName(agent, true) });
  if (way === "turn") return t("say.turn");
  return way === "takes" && reach.by !== "lemon" ? t("say.takes") : null;
}

/**
 * The field that sends a conversation a message, with the line that says what a message does now
 * (`Call.reach`). It takes the width of the place it stands in. What is typed is kept for each
 * conversation, on whatever screen it was typed.
 */
export function Composer({ call, look, isPast = false, end, field }: ComposerProps) {
  useLanguage();
  const kept = `say:${call.id}`;
  const [text, type] = useTyped(kept);
  const { way, isPaused, isReady, place, busy, refused, send, forget } = useSend(call);
  // While its computer is away nothing is sent, and the line below says so in the place of any other.
  const away = place !== null && isAway(place) ? whereText(place) : null;
  const box = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(field, () => box.current as HTMLTextAreaElement);
  const lineId = useId();

  if (way === null || isPast)
    return (
      <div className={names("say", LOOK[look])} data-say={call.id}>
        <div className="say-foot">
          <p className="say-never">{isPast ? t("say.past") : (away ?? whyNever(call))}</p>
          {end}
        </div>
      </div>
    );

  const isEmpty = text.trim() === "";
  const off = !isReady || (isEmpty && !isPaused);
  async function press() {
    if (busy || off) return;
    // The button goes off with the words, and the person goes on in the field.
    box.current?.focus();
    if (!(await send(text))) return;
    // What was typed since then is of the next message.
    const now = useView.getState().typed[kept] ?? "";
    if (now.startsWith(text)) type(now.slice(text.length));
    if (!isEmpty) announce(t("say.sent"));
  }
  const line = away ?? lineOf(call, way);
  return (
    <div
      className={names("say", LOOK[look])}
      data-say={call.id}
      data-away={away === null ? undefined : ""}
    >
      {refused !== null && (
        <p className="say-refused" role="alert">
          {refused}
        </p>
      )}
      <div className="say-row">
        <GrowField
          ref={box}
          className="say-field"
          label={t("say.to", { agent: agentName(call.agent, true) })}
          hint={t("say.message")}
          value={text}
          onType={(next) => {
            type(next);
            if (next === "") forget();
          }}
          maxLength={MOST}
          // The caret and the words stay where they are: the computer can be there again in a moment.
          readOnly={away !== null}
          aria-describedby={line === null ? undefined : lineId}
          onKeyDown={(event) => {
            if (!holdsCtrl(event) || !isEnter(event)) return;
            event.preventDefault();
            void press();
          }}
        />
        <KitButton
          kind="dark"
          className="say-send"
          keys={SEND}
          off={off}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          onClick={() => void press()}
        >
          {t(isPaused ? "say.continue" : "say.send")}
        </KitButton>
      </div>
      {(line !== null || end) && (
        <div className="say-foot">
          {line !== null && <p id={lineId}>{line}</p>}
          {end}
        </div>
      )}
    </div>
  );
}
