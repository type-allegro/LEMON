// Pro: the workbench (docs/desktop.md chapter 12). This file puts the parts in their places; each of
// them reads what it shows by itself, from data/ and state.ts.
import { useEffect, type ReactNode } from "react";
import type { AppRequest } from "../../shared/app.ts";
import { Divider, Region, TabPanel, Tabs, type Tab } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { openRequests, useData } from "../state/data.ts";
import { useCommand } from "../state/keys.ts";
import { useNarrow } from "../state/narrow.ts";
import { PANELS, useFirstSize, usePanel, type PanelName } from "../state/panels.ts";
import { useView } from "../state/view.ts";
import Changes, { ChangesDialogs, Sets } from "./changes/index.tsx";
import { useCopiesInTitle } from "./copy.ts";
import {
  countOf,
  openAssumptions,
  startChanges,
  startCode,
  startRecorded,
  useChanges,
  useLedger,
} from "./data/index.ts";
import Decisions, { ChangedAfter, DecisionsDialogs } from "./decisions/index.tsx";
import MapView from "./map/index.tsx";
import { useOpenRequest } from "./focus.ts";
import { Properties, RequestsPane } from "./side/index.tsx";
import Compare, { StartDialogs } from "./start/index.tsx";
import {
  chooseSide,
  chooseTab,
  closeCompare,
  offerCompare,
  openCompare,
  openDialog,
  usePro,
  type CentreTab,
  type Pro as State,
} from "./state.ts";
import { Status } from "./status/index.tsx";
import Timeline from "./timeline/index.tsx";
import { Files } from "./tree/index.tsx";
import "./pro.css";

const startAll = () => {
  const stops = [startRecorded(), startCode(), startChanges()];
  return () => stops.forEach((stop) => stop());
};

/** A panel whose edge can be moved. It is not there while it is closed. */
function Panel({
  name,
  edge,
  children,
}: {
  name: PanelName;
  /** The side of it that is moved. */
  edge: "left" | "right" | "top";
  children: ReactNode;
}) {
  const first = useFirstSize(name);
  const size = usePanel(name);
  if (size === false) return null;
  return (
    <div
      className={`pro-panel pro-panel-${name}`}
      style={{ [edge === "top" ? "height" : "width"]: size }}
    >
      <Region label={t(`pro.${name}`)}>{children}</Region>
      <Divider
        label={t(`pro.size.${name}`)}
        side={edge}
        size={size}
        {...PANELS[name]}
        first={first}
        onResize={(next) => useView.getState().setPanel(name, next)}
      />
    </div>
  );
}

// ---- the centre and the panel at the right ---------------------------------------------------

/** The three tabs that are always there have a key each. */
const TAB_KEYS = { map: "Ctrl 1", changes: "Ctrl 2", decisions: "Ctrl 3" } as const;

function useCentreTabs(): Tab<CentreTab>[] {
  const changes = useChanges(countOf);
  const at = usePro((pro) => pro.at);
  const ledger = useLedger().data;
  const compared = usePro((pro) => pro.compared);
  return [
    { id: "map", text: t("pro.tab.map"), keys: TAB_KEYS.map, icon: "map" },
    {
      id: "changes",
      text: t("pro.tab.changes"),
      keys: TAB_KEYS.changes,
      icon: "diff",
      count: changes,
    },
    {
      id: "decisions",
      text: t("pro.tab.decisions"),
      keys: TAB_KEYS.decisions,
      icon: "ledger",
      count: openAssumptions(ledger?.decisions ?? [], at).length,
    },
    ...(compared === null
      ? []
      : [
          {
            id: "compare" as const,
            text: compared.path.split("/").at(-1)!,
            icon: "split" as const,
            onClose: closeCompare,
          },
        ]),
  ];
}

function Centre() {
  const tab = usePro((pro) => pro.tab);
  const compared = usePro((pro) => pro.compared);
  if (tab === "changes") return <Changes />;
  if (tab === "decisions") return <Decisions />;
  if (tab === "compare" && compared !== null) return <Compare {...compared} />;
  return <MapView />;
}

type SideTab = State["side"];

/** How many requests wait, as many as the panel lists: those of every project. */
const useWaiting = (): number => useData((data) => openRequests(data).length);

function useSideTabs(): Tab<SideTab>[] {
  return [
    { id: "requests", text: t("pro.tab.requests"), waiting: useWaiting() },
    { id: "properties", text: t("pro.tab.properties") },
  ];
}

const Side = ({ side }: { side: SideTab }) =>
  side === "requests" ? <RequestsPane /> : <Properties />;

function WideSide() {
  const at = usePro((pro) => pro.at);
  const side = usePro((pro) => pro.side);
  const tabs = useSideTabs();
  if (at !== null) return <ChangedAfter at={at} />;
  return (
    <>
      <Tabs name="pro-side" label={t("pro.side")} value={side} tabs={tabs} onChoose={chooseSide} />
      <TabPanel name="pro-side" id={side}>
        <Side side={side} />
      </TabPanel>
    </>
  );
}

function Wide() {
  const tab = usePro((pro) => pro.tab);
  const tabs = useCentreTabs();
  return (
    <div className="pro-work">
      <Panel name="files" edge="right">
        {tab === "changes" ? <Sets /> : <Files />}
      </Panel>
      <Region label={t("pro.centre")} className="pro-centre">
        <Tabs name="pro" label={t("pro.centre")} value={tab} tabs={tabs} onChoose={chooseTab} />
        <TabPanel name="pro" id={tab}>
          <Centre />
        </TabPanel>
      </Region>
      <Panel name="side" edge="left">
        <WideSide />
      </Panel>
    </div>
  );
}

/** One thing at a time: the tabs of the centre and of the panel at the right stand in one row. */
function Narrow() {
  const { front, side, tab, at } = usePro();
  const [requests, properties] = useSideTabs();
  const centre = useCentreTabs();
  const shown = front === "side" ? side : tab;
  const tabs = [requests!, ...(side === "properties" ? [properties!] : []), ...centre];
  return (
    <Region label={t("pro.centre")} className="pro-work pro-centre">
      <Tabs<SideTab | CentreTab>
        name="pro"
        label={t("pro.centre")}
        value={shown}
        tabs={tabs}
        onChoose={(id) =>
          id === "requests" || id === "properties" ? chooseSide(id) : chooseTab(id)
        }
      />
      <TabPanel name="pro" id={shown}>
        {front === "centre" ? (
          <Centre />
        ) : at !== null ? (
          <ChangedAfter at={at} />
        ) : (
          <Side side={side} />
        )}
      </TabPanel>
    </Region>
  );
}

// ---- the whole --------------------------------------------------------------------------------

/** The dialog of `Apply` for the request on screen, else for the oldest that waits. */
function useApplyCommand(): void {
  const run = useOpenRequest((request) => request.via === "run")?.id ?? null;
  useCommand("apply", run === null ? null : { run: () => openDialog({ kind: "apply", run }) });
}

function useTabCommands(): void {
  useCommand("tab.map", { keys: TAB_KEYS.map, run: () => chooseTab("map") });
  useCommand("tab.changes", { keys: TAB_KEYS.changes, run: () => chooseTab("changes") });
  useCommand("tab.decisions", { keys: TAB_KEYS.decisions, run: () => chooseTab("decisions") });
}

const NO_FILE = { run: null, path: null };
const fileOf = (request: AppRequest | null) =>
  request?.detail.kind === "conflict" ? request.detail : NO_FILE;

/**
 * Two versions of a file beside each other (7.14): a tab has them while the card is open that asks
 * which one counts, and the command opens them as long as such a request waits.
 */
function useCompareCommand(): void {
  const { run, path } = fileOf(useOpenRequest());
  useEffect(() => {
    if (run !== null) offerCompare({ run, path });
  }, [run, path]);
  const waits = fileOf(useOpenRequest((request) => request.kind === "conflict"));
  useCommand("compare", waits.run === null ? null : { run: () => openCompare(waits) });
}

export default function Pro() {
  const narrow = useNarrow();
  useEffect(startAll, []);
  useTabCommands();
  useApplyCommand();
  useCompareCommand();
  useCopiesInTitle();
  return (
    <div className="pro" data-narrow={narrow || undefined}>
      {narrow ? <Narrow /> : <Wide />}
      <Panel name="timeline" edge="top">
        <Timeline />
      </Panel>
      <Status />
      <ChangesDialogs />
      <DecisionsDialogs />
      <StartDialogs />
    </div>
  );
}
