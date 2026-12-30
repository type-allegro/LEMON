// The answers in the two rows (SPEC.md 8.4 and chapter 9). Each sends what the card of the request sends,
// once. Only what the request can be answered with is there.
import { useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { isEscape } from "../../base/index.ts";
import { names } from "../../base/names.ts";
import { Refused } from "../../canvas/two/parts.tsx";
import { NARROWEST, ruleOf, Ruling, type RuleChoice } from "../../cards/tool.tsx";
import { useAnswerKey, usePlace, useReply } from "../../cards/use.ts";
import { keep } from "../../common/asks/answers.ts";
import { focusWhenMade } from "../../common/asks/focus.ts";
import { allowedIn, buttonOf, modesOf, modeText } from "../../common/asks/modes.tsx";
import { useKept } from "../../common/asks/use.ts";
import { KitButton, LOOK, type KitButtonKind } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import type { Asked } from "./use.ts";

/** The names of the answers. That of a permission mode has the mode in it. */
type Name = "allow" | "pass" | "always" | "deny" | ReturnType<typeof buttonOf>;

export interface Answers {
  asked: Asked;
  isDanger: boolean;
  /** It waits for the person, here and now. */
  isOpen: boolean;
  /** The words of the denial, and their field. */
  words: string;
  field: RefObject<HTMLInputElement | null>;
  /** What is chosen while the person looks at what `Always allow` asks. */
  rule: RuleChoice | null;
  setRule: (choice: RuleChoice | null) => void;
  allow: () => void;
  /** Allows it with a permission mode that Claude Code suggests. */
  allowIn: (mode: string) => void;
  pass: () => void;
  always: () => void;
  deny: () => void;
  /** For the button of an answer. */
  of: (button: Name) => { busy: boolean; isStill: boolean; off: boolean; why: string | undefined };
  /** Why the host did not take the last answer, and which one it was. */
  refused: { by: Name; why: string } | null;
}

/** Inside a `CardPlace`, which says whether the view stands still. `onTaken`: the host took an answer. */
export function useAnswers(
  asked: Asked,
  field: RefObject<HTMLInputElement | null>,
  isOpen: boolean,
  onTaken: () => void,
): Answers {
  const { request, detail } = asked;
  const { id, can, offers } = request;
  const reply = useReply(id);
  const { isStill } = usePlace();
  const words = useKept("reason", id);
  const [chosen, setRule] = useState<RuleChoice | null>(null);
  const [pressed, setPressed] = useState<Name | null>(null);
  const isDanger = detail.risk.some(({ severity }) => severity === "danger");
  const rule = isOpen && mayAlways(asked, isDanger) ? chosen : null;

  type Decision = Parameters<typeof reply.send<"approval.decide">>[1];
  const send = (button: Name, decision: Decision) => {
    if (!isOpen || reply.off) return;
    setPressed(button);
    reply.press(button, async () => {
      const taken = await reply.send("approval.decide", decision);
      if (taken) onTaken();
      return taken;
    });
  };
  const allow = () => send("allow", { approval: id, decision: "allow" });
  const deny = () => {
    const reason = words.trim();
    send("deny", { approval: id, decision: "deny", ...(reason !== "" && { reason }) });
  };
  const always = () => {
    const asked = rule === null ? undefined : ruleOf(offers, rule);
    if (asked) send("always", { approval: id, decision: "allowAlways", rule: asked });
  };

  const off = !isOpen || reply.off;
  // Nobody allows with a key what cannot be undone.
  useAnswerKey(
    "allow",
    can.includes("allow") && !isDanger && rule === null ? { keys: "Alt A", off, run: allow } : null,
  );
  useAnswerKey(
    "deny",
    can.includes("deny")
      ? { keys: "Alt D", off: !isOpen, run: () => field.current?.focus() }
      : null,
  );
  return {
    ...{ asked, isDanger, isOpen, words, field, rule, setRule, allow, always, deny },
    allowIn: (mode) => send(buttonOf(mode), allowedIn(id, mode)),
    pass: () => send("pass", { approval: id, decision: "terminal" }),
    of: (button) => {
      const { busy, off, why } = reply.of(button);
      // In the first moment a button does nothing and looks as it will: it would flicker.
      return { busy, isStill, why, off: !isOpen || (off && isStill && !busy) };
    },
    refused:
      pressed !== null && reply.refused !== null ? { by: pressed, why: reply.refused } : null,
  };
}

/** Nothing that cannot be undone is allowed for good. */
const mayAlways = ({ request: { can, offers } }: Asked, isDanger: boolean): boolean =>
  can.includes("always") && offers.length > 0 && !isDanger;

function Answer({
  answers,
  name,
  children,
  ...native
}: {
  answers: Answers;
  name: Name;
  kind?: KitButtonKind;
  keys?: string;
  className?: string;
  ref?: (element: HTMLElement | null) => void;
  onClick: () => void;
  children: ReactNode;
}) {
  const { busy, isStill, off, why } = answers.of(name);
  return (
    <KitButton
      {...native}
      off={off}
      aria-busy={busy || undefined}
      // It keeps the focus while its answer is on its way, and a second press counts for nothing.
      aria-disabled={busy || !isStill || undefined}
      aria-description={off ? why : undefined}
    >
      {busy && <i className="ui-turning" />}
      {children}
    </KitButton>
  );
}

/** It stands below the buttons, which keep their place. */
const Why = ({ answers, of }: { answers: Answers; of: readonly Name[] }) =>
  answers.refused !== null &&
  of.includes(answers.refused.by) && (
    <Refused className="tl-ask-refused">{answers.refused.why}</Refused>
  );

/** What `Always allow` asks, in the place of the answers. */
function Rules({ answers, onBack }: { answers: Answers; onBack: () => void }) {
  const { request } = answers.asked;
  const project = useData(
    ({ projects }) => projects.find(({ id }) => id === request.project)?.name ?? "",
  );
  return (
    <div className={names("cd", LOOK.timeline, "tl-ask-rules")}>
      <Ruling
        offers={request.offers}
        chosen={answers.rule ?? NARROWEST}
        project={project}
        onChoose={answers.setRule}
        onBack={onBack}
      />
      <div className="tl-ask-buttons">
        <Answer answers={answers} name="always" kind="yellow" onClick={answers.always}>
          {t("card.always")}
        </Answer>
        {/* The focus is not on the button that allows for good. */}
        <KitButton ref={focusWhenMade} off={answers.of("always").busy} onClick={onBack}>
          {t("card.back")}
        </KitButton>
      </div>
    </div>
  );
}

/** The answers of the first row. */
export function Allowing({ answers }: { answers: Answers }) {
  const { asked, isDanger, rule, setRule } = answers;
  const { can } = asked.request;
  /** The person came back from the rules, so the focus is on the button that had opened them. */
  const [isBack, setBack] = useState(false);
  if (rule !== null)
    return (
      <>
        <Rules
          answers={answers}
          onBack={() => {
            setRule(null);
            setBack(true);
          }}
        />
        <Why answers={answers} of={["always"]} />
      </>
    );
  const kind = isDanger ? "plain" : "yellow";
  const modes = modesOf(asked.request);
  return (
    <>
      <div className="tl-ask-buttons">
        {can.includes("allow") && (
          <Answer
            {...{ answers, kind }}
            name="allow"
            keys={isDanger ? undefined : "Alt A"}
            onClick={answers.allow}
          >
            {t("ask.allow")}
          </Answer>
        )}
        {can.includes("pass") && (
          <Answer {...{ answers, kind }} name="pass" onClick={answers.pass}>
            {t("ask.cursor")}
          </Answer>
        )}
        {mayAlways(asked, isDanger) && (
          <Answer
            answers={answers}
            name="always"
            ref={isBack ? focusWhenMade : undefined}
            onClick={() => setRule(NARROWEST)}
          >
            {t("card.always")}
          </Answer>
        )}
        {modes.map((mode) => (
          <Answer
            key={mode}
            answers={answers}
            name={buttonOf(mode)}
            className="tl-ask-mode"
            onClick={() => answers.allowIn(mode)}
          >
            {modeText("allow", mode)}
          </Answer>
        ))}
      </div>
      {can.includes("pass") && <p className="tl-ask-note">{t("ask.cursor.note")}</p>}
      <Why answers={answers} of={["allow", "pass", "always", ...modes.map(buttonOf)]} />
    </>
  );
}

/** The answer of the second row, with the field for its reason. */
export function Denying({ answers, onLeave }: { answers: Answers; onLeave: () => void }) {
  const { asked, isDanger, isOpen, words, field, deny } = answers;
  const { id, can } = asked.request;
  if (!can.includes("deny")) return null;
  const press = (event: KeyboardEvent) => {
    if (!isEscape(event)) return;
    event.preventDefault();
    event.stopPropagation();
    // The words stay for the next time.
    onLeave();
  };
  return (
    <>
      <form
        className="tl-ask-buttons"
        onSubmit={(event) => {
          event.preventDefault();
          deny();
        }}
      >
        <Answer
          answers={answers}
          name="deny"
          kind={isDanger ? "main" : "plain"}
          keys="Alt D"
          onClick={deny}
        >
          {t("ask.deny")}
        </Answer>
        <input
          ref={field}
          type="text"
          aria-label={t("card.deny.label")}
          placeholder={t("time.ask.reason")}
          value={words}
          disabled={!isOpen}
          readOnly={answers.of("deny").busy}
          onChange={({ target }) => keep("reason", id, target.value)}
          onKeyDown={press}
        />
      </form>
      <Why answers={answers} of={["deny"]} />
    </>
  );
}
