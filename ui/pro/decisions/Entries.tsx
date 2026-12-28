// The table of decisions (docs/desktop.md section 12.9). A click on a row selects its decision, one
// on a file selects the file.
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  AgentMark,
  Fold,
  Icon,
  names,
  None,
  PaneHead,
  ShowLoaded,
  Table,
  tip,
  useArrows,
  type Column,
} from "../../base/index.ts";
import { shortNames } from "../../common/asks/names.ts";
import { t } from "../../l10n/index.ts";
import { useLedger } from "../data/index.ts";
import { selectDecision, selectFile, usePro } from "../state.ts";
import { isAgent, ledgerOf, type Entry } from "./ledger.ts";
import { Said, useWhen } from "./Said.tsx";

/** The picture of who it comes from. */
function FromMark({ entry }: { entry: Entry }) {
  const { actor } = entry.decision;
  if (entry.from === "person") return <Icon name="pencil" size={13} />;
  return isAgent(actor) ? <AgentMark agent={actor} /> : null;
}

/** The properties name every file. */
const FILES = 3;

function Files({ paths }: { paths: readonly string[] }) {
  const short = shortNames(paths);
  return (
    <>
      {paths.slice(0, FILES).flatMap((path, i) => [
        i > 0 && " ",
        // Beside the row for the pointer. From the keyboard the arrow at the right goes to it.
        <button
          key={path}
          type="button"
          tabIndex={-1}
          className="decisions-file"
          {...tip(path)}
          onClick={() => selectFile(path)}
        >
          <code>{short[i]}</code>
        </button>,
      ])}
      {paths.length > FILES && <span className="decisions-more"> +{paths.length - FILES}</span>}
    </>
  );
}

const State = ({ state }: Pick<Entry, "state">) => (
  <span className={names("decisions-mark", state === "open" && "decisions-open")}>
    <Icon
      name={state === "open" ? "radio" : state === "settled" ? "check" : "history"}
      size={13}
      weight={2}
    />
    <span>{t(`decisions.state.${state}`)}</span>
  </span>
);

const keyOf = ({ decision }: Entry) => String(decision.id);

function Entries({ label, entries }: { label: string; entries: readonly Entry[] }) {
  const chosen = usePro(({ selected }) =>
    selected?.kind === "decision" ? String(selected.id) : null,
  );
  const when = useWhen();
  const columns: Column<Entry>[] = [
    {
      ...{ id: "state", title: t("decisions.state"), width: 92 },
      cell: ({ state }) => <State state={state} />,
    },
    {
      ...{ id: "text", title: t("decisions.text") },
      cell: (entry) => (
        <button
          type="button"
          data-row=""
          className="decisions-text"
          aria-current={keyOf(entry) === chosen || undefined}
          onClick={() => selectDecision(entry.decision.id)}
        >
          <span data-tip-cut="">
            <Said>{entry.decision.value}</Said>
          </span>
        </button>
      ),
    },
    {
      ...{ id: "from", title: t("decisions.from"), width: 158 },
      cell: (entry) => (
        <span className="decisions-from">
          <FromMark entry={entry} />
          {t(`decisions.from.${entry.from}`)}
        </span>
      ),
    },
    {
      ...{ id: "used", title: t("decisions.used"), width: 174 },
      cell: ({ decision }) => <Files paths={decision.paths} />,
    },
    {
      ...{ id: "when", title: t("decisions.when"), width: 76 },
      cell: (entry) => <code>{when(entry.when)}</code>,
    },
  ];
  return <Table label={label} columns={columns} rows={entries} rowKey={keyOf} chosen={chosen} />;
}

/** The whole row is the place to press for its button, and the arrows go to the files beside it. */
function press(event: MouseEvent) {
  const target = event.target as Element;
  if (target.closest("button")) return;
  target.closest("tr")?.querySelector<HTMLElement>("[data-row]")?.click();
}
function across(event: KeyboardEvent) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  const row = (event.target as Element).closest("tbody tr");
  if (step === undefined || !row) return;
  const buttons = [...row.querySelectorAll("button")];
  const next = buttons[buttons.indexOf(event.target as HTMLButtonElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

export function DecisionTable() {
  const at = usePro((pro) => pro.at);
  const chosen = usePro(({ selected }) => (selected?.kind === "decision" ? selected.id : null));
  const loaded = useLedger();
  const [opened, setOpened] = useState(false);
  const arrows = useArrows<HTMLDivElement>();
  const { current, former } = ledgerOf(loaded.data?.decisions ?? [], at);
  // One that was opened from the decision that replaced it is seen here too.
  const isOpen = opened || former.some(({ decision }) => decision.id === chosen);
  const nothing = t(at === null ? "decisions.none" : "decisions.noneThen");
  return (
    <section aria-label={t("decisions.title")}>
      <PaneHead title={t("decisions.title")} note={current.length || undefined} />
      <ShowLoaded of={loaded} empty={nothing}>
        {() => (
          <div
            {...arrows}
            onClick={press}
            onKeyDown={(event) => {
              arrows.onKeyDown(event);
              across(event);
            }}
          >
            {current.length > 0 ? (
              <Entries label={t("decisions.title")} entries={current} />
            ) : (
              <None>{nothing}</None>
            )}
            {former.length > 0 && (
              <Fold
                title={t("decisions.former")}
                end={former.length}
                open={isOpen}
                onOpen={setOpened}
              >
                <Entries label={t("decisions.former")} entries={former} />
              </Fold>
            )}
          </div>
        )}
      </ShowLoaded>
    </section>
  );
}
