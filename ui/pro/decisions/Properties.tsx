// The chosen decision (docs/desktop.md section 12.9). Only `Right` and the person's own words make an
// assumption the person's; whatever else happens in the project changes nothing here.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Decision } from "../../../shared/journal.ts";
import {
  AgentMarks,
  AGENTS,
  Button,
  Buttons,
  GrowField,
  Icon,
  isEnter,
  isEscape,
  None,
  Section,
  ShowLoaded,
  Subject,
} from "../../base/index.ts";
import { Told } from "../../common/asks/words.tsx";
import { t } from "../../l10n/index.ts";
import { Refusal } from "../../settings/Setting.tsx";
import { useDecision } from "../../state/decide.ts";
import { useTyped } from "../../state/view.ts";
import { useLedger, useRecorded, useTaskName } from "../data/index.ts";
import { selectDecision, selectFile, selectTask, usePro } from "../state.ts";
import { eventOf, trackKeyOf, trackOf, type Timeline } from "../timeline/calc/index.ts";
import { changeable, isAgent, ledgerOf, type Entry } from "./ledger.ts";
import { Said, useMoment } from "./Said.tsx";

function useNote({ decision, from }: Entry): string {
  const said = useMoment();
  const { actor, created, confirmed } = decision;
  const agent = isAgent(actor) ? AGENTS[actor].name : null;
  if (from === "person") return t("decisions.decided", { when: said(created) });
  if (from === "confirmed") {
    const when = said(confirmed ?? created);
    return agent ? t("decisions.confirmedBy", { agent, when }) : t("decisions.confirmed", { when });
  }
  const when = said(created);
  return agent ? t("decisions.assumedBy", { agent, when }) : t("decisions.assumed", { when });
}

/** The person's own words for it. What was typed stays until it is sent or taken back. */
function Words({
  decision,
  onSent,
  onBack,
}: {
  decision: Decision;
  onSent: () => void;
  onBack: () => void;
}) {
  const key = `decision:${decision.id}:replace`;
  const [typed, type] = useTyped(key);
  const [text, setText] = useState(() => typed || decision.value);
  const { send, off, busy, refused } = useDecision(key);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const change = async () => {
    if (busy || off) return;
    const value = text.trim();
    if (value === "" || value === decision.value.trim()) return field.current?.focus();
    const { id, workspace } = decision;
    if (!(await send("journal.decide", { workspace, action: "replace", id, value }))) return;
    type("");
    onSent();
  };
  const back = () => {
    type("");
    onBack();
  };
  const press = (event: KeyboardEvent) => {
    if (isEscape(event)) {
      event.preventDefault();
      event.stopPropagation();
      back();
    } else if (isEnter(event) && !event.shiftKey) {
      event.preventDefault();
      void change();
    }
  };
  return (
    <div className="decisions-words">
      <GrowField
        ref={field}
        label={t("decisions.words")}
        value={text}
        maxLength={8000}
        onType={(next) => {
          setText(next);
          type(next);
        }}
        onKeyDown={press}
        lines={2}
      />
      <Buttons>
        <Button kind="main" busy={busy} off={off} onClick={() => void change()}>
          {t("decisions.save")}
        </Button>
        <Button off={busy} onClick={back}>
          {t("ask.back")}
        </Button>
      </Buttons>
      <Refusal>{refused}</Refusal>
    </div>
  );
}

interface Decided {
  onConfirmed: () => void;
  onChanged: () => void;
}

function Head({ entry, onConfirmed, onChanged }: { entry: Entry } & Decided) {
  const { decision } = entry;
  const now = usePro((pro) => pro.at === null);
  const [typed] = useTyped(`decision:${decision.id}:replace`);
  const [isChanging, setChanging] = useState(typed !== "");
  const button = useRef<HTMLButtonElement>(null);
  const { send, off, busy, refused } = useDecision(`decision:${decision.id}:confirm`);
  const can = changeable(decision.status);
  const confirm = async () => {
    const { id, workspace } = decision;
    if (await send("journal.decide", { workspace, action: "confirm", id })) onConfirmed();
  };
  const note = useNote(entry);
  return (
    <>
      <Subject title={<Said>{decision.value}</Said>} note={note}>
        {now && !isChanging && (can.confirm || can.change) && (
          <>
            {can.confirm && (
              <Button kind="main" icon="check" busy={busy} off={off} onClick={() => void confirm()}>
                {t("decisions.right")}
              </Button>
            )}
            {can.change && (
              <Button
                ref={button}
                off={busy}
                // After `Right` it stands in that place: the second press of a double click is not for it.
                onClick={({ detail }) => detail < 2 && setChanging(true)}
              >
                {t("decisions.change")}
              </Button>
            )}
          </>
        )}
      </Subject>
      {now && isChanging && can.change && (
        <Words
          decision={decision}
          onSent={onChanged}
          onBack={() => {
            setChanging(false);
            // The button is there again with the next drawing.
            requestAnimationFrame(() => button.current?.focus());
          }}
        />
      )}
      <Refusal>{refused}</Refusal>
    </>
  );
}

/** The track in which it was assumed. */
function taskOf(model: Timeline, event: number | null): string | null {
  const made = event === null ? null : eventOf(model, event);
  return made && trackKeyOf(made, new Set(model.plan?.steps.map(({ id }) => id)));
}

function Task({ task }: { task: string }) {
  const name = useTaskName(task);
  // As one text, so that news of other tasks draw nothing here.
  const agents = useRecorded(({ model }) =>
    [
      ...new Set(
        trackOf(model, task)
          ?.lanes.map(({ who }) => who)
          .filter(isAgent),
      ),
    ].join(" "),
  );
  return (
    <button type="button" className="decisions-link" onClick={() => selectTask(task)}>
      <AgentMarks agents={agents.split(" ").filter(isAgent)} />
      <span>{name}</span>
    </button>
  );
}

const Other = ({ decision }: { decision: Decision }) => (
  <button type="button" className="decisions-link" onClick={() => selectDecision(decision.id)}>
    <Icon name="ledger" size={13} />
    <span>
      <Said>{decision.value}</Said>
    </span>
  </button>
);

function Shown({ entry, all, ...decided }: { entry: Entry; all: readonly Decision[] } & Decided) {
  const { decision } = entry;
  const task = useRecorded(({ model }) => taskOf(model, decision.event));
  const of = (id: number | null) => all.find((one) => one.id === id);
  const before = of(decision.supersedes);
  const after = of(decision.replacedBy);
  return (
    <>
      <Head entry={entry} {...decided} />
      {decision.rationale && (
        <Section title={t(decision.actor === "person" ? "decisions.reason" : "decisions.why")}>
          <p className="decisions-why">
            <Told>{decision.rationale}</Told>
          </p>
        </Section>
      )}
      {decision.paths.length > 0 && (
        <Section title={t("decisions.used")}>
          {decision.paths.map((path) => (
            <button
              key={path}
              type="button"
              className="decisions-link"
              onClick={() => selectFile(path)}
            >
              <Icon name="file" size={13} weight={1.6} />
              <code>{path}</code>
            </button>
          ))}
        </Section>
      )}
      {task !== null && (
        <Section title={t("decisions.task")}>
          <Task task={task} />
        </Section>
      )}
      {before && (
        <Section title={t("decisions.before")}>
          <Other decision={before} />
        </Section>
      )}
      {after && (
        <Section title={t("decisions.after")}>
          <Other decision={after} />
        </Section>
      )}
    </>
  );
}

export function DecisionProperties({ decision: id }: { decision: number }) {
  const at = usePro((pro) => pro.at);
  const loaded = useLedger();
  const all = loaded.data?.decisions ?? [];
  // The person's own words make a new decision. The one on screen goes on to it once it is there.
  const [awaited, setAwaited] = useState<number | null>(null);
  const next = all.find((one) => one.id === awaited)?.replacedBy ?? null;
  useEffect(() => {
    if (awaited === null || next === null) return;
    setAwaited(null);
    if (awaited === id) selectDecision(next);
  }, [awaited, next, id]);

  const { current, former } = ledgerOf(all, at);
  const entry = [...current, ...former].find(({ decision }) => decision.id === id);
  return (
    <div className="decisions-properties">
      <ShowLoaded of={loaded} empty="">
        {() =>
          entry ? (
            <Shown
              key={id}
              entry={entry}
              all={all}
              onConfirmed={loaded.again}
              onChanged={() => {
                setAwaited(id);
                loaded.again();
              }}
            />
          ) : (
            <None>{t("decisions.gone")}</None>
          )
        }
      </ShowLoaded>
    </div>
  );
}
