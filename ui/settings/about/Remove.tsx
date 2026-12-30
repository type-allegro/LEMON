// `Remove LEMON…` (docs/desktop.md section 14.12): the question stands in the page, and LEMON ends
// once its uninstaller runs.
import { useEffect, useId, useRef, useState, type Ref } from "react";
import { create } from "zustand";
import type { Removal } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { act, type Problem } from "../../bridge.ts";
import { AGENTS, announce, Button, Checkbox, Cut } from "../../base/index.ts";
import { useWorks } from "../../common/notices/works.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { sizeText } from "../records/sizes.ts";
import { Refusal } from "../Setting.tsx";

interface Asked {
  /** What would go. Null while nothing is asked. */
  removal: Removal | null;
  /** The records go too. */
  records: boolean;
  isGoing: boolean;
  problem: Problem | null;
}
const NOTHING: Asked = { removal: null, records: false, isGoing: false, problem: null };

/** A removal that was begun goes on while another page of the settings is open. */
const useAsked = create<Asked>(() => NOTHING);
const forget = () => useAsked.setState(NOTHING);
export const useIsRemoving = (): boolean => useAsked(({ isGoing }) => isGoing);

async function remove(): Promise<void> {
  const { records, isGoing } = useAsked.getState();
  if (isGoing) return;
  useAsked.setState({ isGoing: true, problem: null });
  announce(t("settings.remove.going"));
  const reply = await act({ do: "remove", records });
  // The window closes by itself now.
  if (!reply.ok) useAsked.setState({ isGoing: false, problem: reply.error });
}

const namesOf = (agents: readonly Tool[]): string =>
  new Intl.ListFormat(currentLanguage()).format(agents.map((agent) => AGENTS[agent].name));

function Question({ removal, ref }: { removal: Removal; ref: Ref<HTMLDivElement> }) {
  const { program, agents, records } = removal;
  const { records: isAll, isGoing, problem } = useAsked();
  const works = useWorks();
  const id = useId();
  useEffect(() => {
    // It was refused for work that the page did not know of yet, or that is over now.
    if (works > 0) useAsked.setState({ problem: null });
  }, [works]);
  const kept = works > 0 ? t("settings.remove.works", { count: works }) : undefined;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-labelledby={`${id}-ask`}
      aria-describedby={`${id}-what`}
      className="settings-removal"
    >
      <b id={`${id}-ask`}>{t("settings.remove.ask")}</b>
      <div id={`${id}-what`}>
        <p>{t("settings.remove.program")}</p>
        <ul>
          {program.map((path) => (
            <li key={path}>
              <Cut>
                <code>{path}</code>
              </Cut>
            </li>
          ))}
        </ul>
        {agents.length > 0 && <p>{t("settings.remove.agents", { agents: namesOf(agents) })}</p>}
      </div>
      <Checkbox on={isAll} off={isGoing} onChange={(all) => useAsked.setState({ records: all })}>
        {t("settings.remove.records")}
        <small>
          <Cut>
            <code>{records.path}</code>
          </Cut>{" "}
          <span>{sizeText(records.bytes)}</span>
        </small>
      </Checkbox>
      <div role="status">{kept && !isGoing && <p>{kept}</p>}</div>
      <Refusal>{problem && whyNot(problem)}</Refusal>
      <div className="settings-removal-buttons">
        <Button off={isGoing} onClick={forget}>
          {t("settings.data.keep")}
        </Button>
        <Button
          kind="danger"
          busy={isGoing}
          off={kept !== undefined && !isGoing}
          why={kept}
          onClick={() => void remove()}
        >
          {t(isGoing ? "settings.remove.going" : "settings.remove.do")}
        </Button>
      </div>
    </div>
  );
}

export function Remove() {
  const removal = useAsked((asked) => asked.removal);
  const [isReading, setReading] = useState(false);
  const [refused, setRefused] = useState<Problem | null>(null);
  const isAsked = removal?.can === true;
  const show = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const isHere = useRef(false);
  const was = useRef(isAsked);
  useEffect(() => {
    if (was.current !== isAsked) (isAsked ? question : show).current?.focus();
    was.current = isAsked;
  }, [isAsked]);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
      if (!useAsked.getState().isGoing) forget();
    };
  }, []);
  const ask = async () => {
    // The sentence of a LEMON that cannot be removed goes with the next press.
    if (removal) return forget();
    setReading(true);
    const reply = await act({ do: "removal" });
    if (!isHere.current) return;
    setReading(false);
    setRefused(reply.ok ? null : reply.error);
    if (reply.ok) useAsked.setState({ ...NOTHING, removal: reply.result });
  };
  if (isAsked) return <Question ref={question} removal={removal} />;
  return (
    <div className="settings-remove">
      <Button
        ref={show}
        kind="quiet"
        busy={isReading}
        aria-expanded={removal !== null}
        onClick={() => void ask()}
      >
        {t("settings.remove")}
      </Button>
      <div role="status">{removal?.why && <p>{tc(removal.why)}</p>}</div>
      <Refusal>{refused && whyNot(refused)}</Refusal>
    </div>
  );
}
