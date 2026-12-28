// The map of the code in the middle of Pro (docs/desktop.md section 12.3), and what stands there
// while there is nothing to draw (chapter 14).
import type { FlowGraph } from "../../../shared/flow.ts";
import { ShowLoaded } from "../../base/index.ts";
import { Calling } from "../../common/calling/index.tsx";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import type { Loaded } from "../../state/loaded.ts";
import { readCodeAgain, useChanges, useCode, usePastOf, useRecorded } from "../data/index.ts";
import { Canvas } from "./Canvas.tsx";
import { useEye } from "./eye.ts";
import { Tools } from "./Tools.tsx";
import "./map.css";

/** How far the index is. The map below it shows what is known. */
function Reading({ done, total }: { done: number; total: number }) {
  const text = total > 0 ? t("map.reading", { done, total }) : t("map.reading.start");
  return (
    <div className="map-reading">
      {text}
      <progress aria-label={text} value={total > 0 ? done : undefined} max={total || undefined} />
    </div>
  );
}

const Nothing = ({ title, note }: { title: string; note?: string }) => (
  <div className="map-nothing">
    <b>{title}</b>
    {note !== undefined && <p>{note}</p>}
  </div>
);

/** The level Code has a sheet for each change, and there is none. */
function NoCode() {
  const isCode = useEye((eyes) => eyes?.level === "code");
  const isEmpty = useChanges(({ files, state }) => state === "ready" && files.length === 0);
  return isCode && isEmpty && <Nothing title={t("map.code.none")} />;
}

function Project({ project, graph }: { project: string; graph: FlowGraph }) {
  const hadOthers = usePastOf(({ gone }) => gone.length > 0) ?? false;
  const { nodes, others = [], indexing } = graph;
  const isEmpty = nodes.length === 0 && others.length === 0 && !hadOthers;
  if (isEmpty && !indexing)
    return (
      <div className="map-still">
        <Nothing title={t("map.empty")} note={t("map.empty.note")} />
      </div>
    );
  return (
    <div className="map">
      <Tools />
      <div className="map-stage">
        <Canvas key={project} project={project} graph={graph} />
        <NoCode />
        {indexing && <Reading {...indexing} />}
      </div>
    </div>
  );
}

export default function MapView() {
  const project = useRecorded((recorded) => recorded.project);
  const { graph, problem } = useCode();
  // While the host never came a call brings nothing here: the line at the top says why (14.1).
  const isKnown = useData((data) => data.state === "ready");
  if (project === null) return <div className="map-still">{isKnown && <Calling />}</div>;
  const of: Loaded<FlowGraph> & { again: () => void } = {
    state: graph ? "ready" : problem ? "failed" : "loading",
    data: graph,
    problem,
    asking: false,
    again: readCodeAgain,
  };
  return (
    <ShowLoaded of={of} empty={null}>
      {(known) => <Project project={project} graph={known} />}
    </ShowLoaded>
  );
}
