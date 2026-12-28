// The two small pictures of the first setup: the same window at the same moment in Lite and in Pro,
// drawn at 640 by 480 and shown smaller. They are pictures: nothing in them is read or pressed, and
// the project in them is made up and is nobody's.
import { memo, type CSSProperties, type ReactNode } from "react";
import type { Mode } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AgentMark, AGENTS, Icon, Logo, names, Word } from "../../base/index.ts";
import { t, type Key } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import "./picture.css";

const PROJECT = "expense-cli";
const COMMAND = "npm install date-fns@4";
const README = "README";

type Place = readonly [x: number, y: number, width: number, height: number];
const at = ([left, top, width, height]: Place): CSSProperties => ({ left, top, width, height });

const Box = ({
  place,
  className,
  children,
}: {
  place: Place;
  className: string;
  children?: ReactNode;
}) => (
  <div className={className} style={at(place)}>
    {children}
  </div>
);

const Bar = ({ mode }: { mode: Mode }) => (
  <Box place={[0, 0, 640, 28]} className="picture-bar">
    <Logo size={15} />
    <b>{PROJECT}</b>
    <span>
      {(["lite", "pro"] as const).map((one) => (
        <i key={one} data-on={one === mode || undefined}>
          <Word mode={one} height={8.8} />
        </i>
      ))}
    </span>
  </Box>
);

const Roads = ({ ahead, walked = [] }: { ahead: readonly string[]; walked?: string[] }) => (
  <svg width="640" height="480" viewBox="0 0 640 480">
    {ahead.map((d) => (
      <path key={d} d={d} />
    ))}
    {walked.map((d) => (
      <path key={d} className="picture-walked" d={d} />
    ))}
  </svg>
);

const Asks = ({ x, height }: { x: number; height: number }) => (
  <Box place={[x, 28, 640 - x, height]} className="picture-asks">
    <p>
      <AgentMark agent="claude-code" size={13} />
      {AGENTS["claude-code"].name}
    </p>
    <b>{t("setup.picture.asks")}</b>
    <code>{COMMAND}</code>
    <div>
      <u>{t("setup.picture.allow")}</u>
      <s>{t("setup.picture.deny")}</s>
    </div>
  </Box>
);

// ---- Lite -----------------------------------------------------------------------------------

interface Block {
  place: readonly [x: number, y: number, width: number];
  text: Key;
  state: "done" | "doing" | "todo" | "wait";
  agent?: Tool;
}

const BLOCKS: readonly Block[] = [
  { place: [36, 136, 112], text: "setup.picture.step.left", state: "done" },
  { place: [164, 136, 124], text: "setup.picture.step.warn", state: "done" },
  {
    place: [164, 196, 124],
    text: "setup.picture.step.months",
    state: "wait",
    agent: "claude-code",
  },
  { place: [312, 136, 112], text: "setup.picture.step.limit", state: "todo" },
  { place: [36, 302, 112], text: "setup.picture.step.dates", state: "done" },
  { place: [164, 293, 124], text: "setup.picture.step.pick", state: "doing", agent: "codex" },
  { place: [312, 302, 112], text: "setup.picture.step.merge", state: "todo" },
  { place: [36, 396, 112], text: "setup.picture.step.slow", state: "done" },
  { place: [164, 387, 124], text: "setup.picture.step.time", state: "doing", agent: "codex" },
  { place: [312, 396, 112], text: "setup.picture.step.sums", state: "todo" },
];

const Step = ({ place: [x, y, width], text, state, agent }: Block) => (
  <Box
    place={[x, y, width, agent ? 46 : 28]}
    className={names("picture-step", `picture-step-${state}`)}
  >
    <b>{t(text)}</b>
    {state === "done" && <Icon name="check" size={12} weight={2.4} />}
    {agent && (
      <p>
        <AgentMark agent={agent} size={13} />
        {state === "wait" ? t("setup.picture.waiting") : AGENTS[agent].name}
      </p>
    )}
  </Box>
);

const LITE_AHEAD = [
  "M288 150H312",
  "M288 219H300V150H312",
  "M288 316H312",
  "M288 410H312",
  "M424 150H452",
  "M424 316H452",
  "M424 410H452",
];
const LITE_WALKED = [
  "M22 88V410H36",
  "M22 150H36",
  "M22 316H36",
  "M148 150H164",
  "M156 150V219H164",
  "M148 316H164",
  "M148 410H164",
];
const PERCENT = 54;

export const LitePicture = memo(function LitePicture() {
  useLanguage();
  return (
    <span className="picture">
      <Box place={[0, 28, 640, 452]} className="picture-map" />
      <Roads ahead={LITE_AHEAD} walked={LITE_WALKED} />
      <Box place={[22, 44, 120, 30]} className="picture-percent">
        {PERCENT}
        <i>%</i>
      </Box>
      <Box place={[22, 84, 118, 4]} className="picture-progress">
        <i />
      </Box>
      {BLOCKS.map((block) => (
        <Step key={block.text} {...block} />
      ))}
      <Asks x={452} height={452} />
      <Bar mode="lite" />
    </span>
  );
});

// ---- Pro ------------------------------------------------------------------------------------

interface Leaf {
  name: string;
  depth: number;
  git?: "M" | "A";
  agent?: Tool;
}

const TREE: readonly Leaf[] = [
  { name: "src", depth: 0 },
  { name: "commands", depth: 1 },
  { name: "add.mjs", depth: 2, git: "M" },
  { name: "import.mjs", depth: 2 },
  { name: "list.mjs", depth: 2 },
  { name: "core", depth: 1 },
  { name: "dates.mjs", depth: 2 },
  { name: "io", depth: 1 },
  { name: "csv.mjs", depth: 2, agent: "codex" },
  { name: "store.mjs", depth: 2, git: "M" },
  { name: "budget.mjs", depth: 1, git: "A", agent: "claude-code" },
  { name: "test", depth: 0 },
  { name: "README.md", depth: 0, git: "M" },
];

interface Row {
  name: string;
  count?: string;
  /** This agent waits for an answer about it. */
  waits?: Tool;
}

const Folder = ({
  place: [x, y, width],
  name,
  rows,
}: {
  place: readonly [x: number, y: number, width: number];
  name?: string;
  rows: readonly Row[];
}) => {
  const height = rows.reduce((sum, row) => sum + (row.waits ? 34 : 17), name ? 19 : 2);
  return (
    <Box place={[x, y, width, height]} className="picture-folder">
      {name && <header>{name}</header>}
      {rows.map((row) => (
        <p key={row.name} data-waits={row.waits && ""}>
          {row.name}
          {row.count && <em data-less={row.count.startsWith("−") || undefined}>{row.count}</em>}
          {row.waits && (
            <span>
              <AgentMark agent={row.waits} size={11} />
              {t("setup.picture.waiting")}
            </span>
          )}
        </p>
      ))}
    </Box>
  );
};

const TRACKS: readonly { agent: Tool; name?: string; text?: Key }[] = [
  { agent: "claude-code", text: "setup.picture.track.limits" },
  { agent: "codex", text: "setup.picture.track.dates" },
  { agent: "codex", text: "setup.picture.track.speed" },
  { agent: "cursor", name: README },
];

interface Clip {
  x: number;
  width: number;
  y: number;
  /** Whose work it is; nobody's while an answer is waited for. */
  agent?: Tool;
  low?: boolean;
}

const CLIPS: readonly Clip[] = [
  { x: 190, width: 90, y: 381, agent: "claude-code", low: true },
  { x: 281, width: 210, y: 381, agent: "claude-code" },
  { x: 492, width: 60, y: 381 },
  { x: 126, width: 70, y: 407, agent: "codex", low: true },
  { x: 197, width: 250, y: 407, agent: "codex" },
  { x: 448, width: 50, y: 407, agent: "codex", low: true },
  { x: 499, width: 53, y: 407 },
  { x: 240, width: 80, y: 433, agent: "codex", low: true },
  { x: 321, width: 231, y: 433, agent: "codex" },
  { x: 430, width: 122, y: 459, agent: "cursor" },
];

const TIMES = ["14:15", "14:20", "14:25"];

export const ProPicture = memo(function ProPicture() {
  useLanguage();
  return (
    <span className="picture">
      <Box place={[0, 28, 124, 326]} className="picture-tree">
        {TREE.map(({ name, depth, git, agent }) => (
          <p
            key={name}
            data-folder={name.includes(".") ? undefined : ""}
            style={{ paddingLeft: 8 + depth * 9 }}
          >
            {name}
            {agent && <AgentMark agent={agent} size={11} />}
            {git && <i data-git={git}>{git}</i>}
          </p>
        ))}
      </Box>
      <Box place={[125, 28, 326, 326]} className="picture-map" />
      <Roads
        ahead={["M232 122H340V76H350", "M340 122V244H350"]}
        walked={["M232 99H244V72H254", "M332 72H340V210H350"]}
      />
      <Folder
        place={[138, 72, 94]}
        name="commands"
        rows={[
          { name: "add.mjs", count: "+5" },
          { name: "import.mjs" },
          { name: "list.mjs" },
          { name: "report.mjs" },
        ]}
      />
      <Folder place={[254, 54, 78]} rows={[{ name: "budget.mjs", waits: "claude-code" }]} />
      <Folder
        place={[350, 50, 90]}
        name="core"
        rows={[{ name: "dates.mjs" }, { name: "money.mjs" }]}
      />
      <Folder
        place={[350, 184, 90]}
        name="io"
        rows={[
          { name: "csv.mjs", waits: "codex" },
          { name: "store.mjs", count: "+9" },
        ]}
      />
      <Folder place={[138, 268, 94]} name="test" rows={[{ name: "52/52" }]} />
      <Folder place={[254, 268, 78]} rows={[{ name: README, count: "−9" }]} />
      <Asks x={452} height={326} />
      <Box place={[0, 355, 640, 125]} className="picture-timeline">
        <header>
          <b>{t("setup.picture.timeline")}</b>
          {TIMES.map((time) => (
            <span key={time}>{time}</span>
          ))}
        </header>
      </Box>
      {TRACKS.map(({ agent, name, text }, i) => (
        <Box key={text ?? name} place={[0, 377 + i * 26, 124, 26]} className="picture-track">
          <AgentMark agent={agent} size={11} />
          {text ? t(text) : name}
        </Box>
      ))}
      {CLIPS.map(({ x, width, y, agent, low }) => (
        <div
          key={`${x} ${y}`}
          className={names("picture-clip", low && "picture-clip-low")}
          data-agent={agent}
          style={at([x, y, width, 17])}
        />
      ))}
      <Box place={[552, 371, 1.5, 109]} className="picture-now" />
      <Bar mode="pro" />
    </span>
  );
});
