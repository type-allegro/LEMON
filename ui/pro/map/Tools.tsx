// The row of tools over the map (docs/desktop.md section 12.3): the level, the layers and the zoom.
import {
  Cut,
  IconButton,
  Icon,
  Joined,
  Rule,
  Segmented,
  Toggle,
  ToolRow,
} from "../../base/index.ts";
import type { IconName } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useCommand } from "../../state/keys.ts";
import { useFocus } from "../focus.ts";
import { setLayer } from "../state.ts";
import type { Layer } from "./calc/marks.ts";
import { ZOOM, type Level } from "./calc/view.ts";
import { eye, useEye } from "./eye.ts";
import { useLayers } from "./shown.ts";

const LEVELS: readonly Level[] = ["names", "files", "code"];
const LAYERS: readonly { id: Layer; icon: IconName }[] = [
  { id: "activity", icon: "activity" },
  { id: "changes", icon: "diff" },
  { id: "reach", icon: "reach" },
  { id: "checks", icon: "flask" },
];

function Levels() {
  const level = useEye((eyes) => (eyes?.isPlain ? "names" : (eyes?.level ?? null)));
  const { path } = useFocus();
  return (
    <Segmented
      label={t("map.levels")}
      value={level}
      choices={LEVELS.map((id) => ({ id, text: t(`map.level.${id}`) }))}
      onChoose={(id) => eye.choose(id, path)}
    />
  );
}

function Layers() {
  const layers = useLayers();
  const isPlain = useEye((eyes) => eyes?.isPlain ?? false);
  const { path } = useFocus();
  const change = (id: Layer, on: boolean) => {
    // The names alone show no layer. Whoever asks for one wants to see it at the files.
    if (isPlain) eye.choose("files", path);
    setLayer(id, on);
  };
  return LAYERS.map(({ id, icon }) => (
    <Toggle key={id} icon={icon} on={layers.has(id)} onChange={(on) => change(id, on)}>
      <Cut className="map-layer">{t(`map.layer.${id}`)}</Cut>
    </Toggle>
  ));
}

function Zoom() {
  const percent = useEye((eyes) => eyes?.percent ?? 100);
  const nearer = () => eye.step(1);
  const farther = () => eye.step(-1);
  const fit = () => eye.fit();
  useCommand("map.fit", { keys: "0", run: fit });
  useCommand("map.nearer", { keys: "+", run: nearer });
  useCommand("map.farther", { keys: "−", run: farther });
  return (
    <>
      <Joined
        label={t("map.zoom")}
        buttons={[
          {
            id: "out",
            text: <Icon name="min" size={12} />,
            label: t("map.zoom.out"),
            off: percent <= ZOOM.least * 100,
            onPress: farther,
          },
          {
            id: "own",
            text: <code>{percent}%</code>,
            label: t("map.zoom.own", { percent }),
            onPress: () => eye.toOwn(),
          },
          {
            id: "in",
            text: <Icon name="plus" size={12} />,
            label: t("map.zoom.in"),
            off: percent >= ZOOM.most * 100,
            onPress: nearer,
          },
        ]}
      />
      <IconButton icon="fit" label={t("map.fit")} keys="0" onClick={fit} />
    </>
  );
}

export const Tools = () => (
  <ToolRow label={t("map.tools")}>
    <Levels />
    <Rule />
    <Layers />
    <span className="ui-space" />
    <Zoom />
  </ToolRow>
);
