// `Add a rule` (docs/inside.md section 6): a rule the person makes without a request. What was typed
// goes to the host as it is, and the host says what is wrong with it.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ApprovalRule } from "../../../shared/session.ts";
import { Button, isComposed, RadioList, Segmented, TextField } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useDecision } from "../../state/decide.ts";

type Kind = "command" | "path";
const KINDS = ["command", "path"] as const satisfies readonly Kind[];
/** What a program reads is written the same in every language. */
const EXAMPLES: Record<Kind, string> = { command: "npm test", path: "src/" };

export function Add({
  project,
  onAdded,
  onCancel,
}: {
  /** Where the rule can count beside all projects. */
  project: { id: string; name: string } | null;
  onAdded: (rules: readonly ApprovalRule[]) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<Kind>("command");
  const [text, setText] = useState("");
  const [scope, setScope] = useState<"here" | "everywhere">("here");
  /** What the last refusal is about: that of a command says nothing about a path. */
  const [asked, setAsked] = useState<Kind>("command");
  // Each rule that is made here is a decision of its own.
  const [key] = useState(() => `rule:new:${crypto.randomUUID()}`);
  const { send, off, busy, refused } = useDecision(key);
  const heading = useId();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const problem = asked === kind ? refused : null;

  useEffect(() => field.current?.focus(), []);
  // The field that had the focus is off now, and the button says why.
  useLayoutEffect(() => {
    if (busy) button.current?.focus();
  }, [busy]);
  useEffect(() => {
    if (refused !== null) field.current?.focus();
  }, [refused]);

  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = () => !busy && onCancel();
  });
  useEffect(() => {
    // Before the dialog around it hears the key: Escape closes this part alone.
    const pressed = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isComposed(event)) return;
      if (!(event.target instanceof Node) || !box.current?.contains(event.target)) return;
      event.preventDefault();
      cancel.current();
    };
    window.addEventListener("keydown", pressed, { capture: true });
    return () => window.removeEventListener("keydown", pressed, { capture: true });
  }, []);

  const add = async () => {
    if (off || busy) return;
    if (text === "") return field.current?.focus();
    setAsked(kind);
    const taken = await send("rule.add", {
      project: scope === "here" && project ? project.id : null,
      what: kind === "command" ? { command: text } : { path: text },
    });
    if (taken) onAdded(taken.answer.rules);
  };

  const label = t(`settings.rules.kind.${kind}`);
  return (
    <div ref={box} className="settings-rule" role="group" aria-labelledby={heading}>
      <b id={heading}>{t("settings.rules.add")}</b>
      <Segmented
        label={t("settings.rules.what")}
        value={kind}
        choices={KINDS.map((id) => ({ id, text: t(`settings.rules.kind.${id}`), off: busy }))}
        onChoose={setKind}
      />
      <div>
        <TextField
          ref={field}
          label={label}
          hint={EXAMPLES[kind]}
          value={text}
          onType={setText}
          onSend={() => void add()}
          disabled={busy}
          aria-describedby={`${heading}-about`}
          problem={problem ?? undefined}
        />
        <p id={`${heading}-about`}>{t(`settings.rules.about.${kind}`)}</p>
      </div>
      {project ? (
        <RadioList
          label={t("card.always.scope")}
          value={scope}
          choices={[
            { id: "here", text: t("card.always.here"), note: project.name, off: busy },
            { id: "everywhere", text: t("card.always.everywhere"), off: busy },
          ]}
          onChoose={setScope}
        />
      ) : (
        <p>{t("card.always.everywhere")}</p>
      )}
      <div className="settings-rule-buttons">
        <Button ref={button} kind="main" off={off} busy={busy} onClick={() => void add()}>
          {t(busy ? "settings.rules.adding" : "settings.rules.addIt")}
        </Button>
        <Button off={busy} onClick={onCancel}>
          {t("settings.data.keep")}
        </Button>
      </div>
    </div>
  );
}
