// The parts that the canvas and the timeline share, in every state and in both looks. It is not part of
// the product. `#dark-ko`: the brightness and the language.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { Tooltips } from "../../../ui/base/Tooltip.tsx";
import { compareTexts } from "../../../ui/common/code/lines.ts";
import { DRAWN, FROM_BASE, type KitIconName } from "../../../ui/kit/icons.ts";
import {
  AgentMark,
  AgentMarks,
  agentName,
  clockTime,
  CodeLines,
  KitButton,
  KitIcon,
  Lines,
  LOOK,
  minutesCount,
  minutesPassed,
  Source,
  StateMark,
  Toggle,
  type Look,
  type StepState,
  type Who,
} from "../../../ui/kit/index.ts";
import { setLanguage, type Language } from "../../../ui/l10n/index.ts";
import { startKeys, useCommand } from "../../../ui/state/keys.ts";
import "./page.css";

const STATES: readonly StepState[] = ["todo", "doing", "waiting", "done", "stopped", "dropped"];
const SIZES = [15, 16, 17, 18, 24];
const PARTS = [undefined, 0, 0.25, 0.62, 1];
const AGENTS: readonly Who[] = ["claude-code", "codex", "cursor", "me"];
const ICONS = Object.keys({ ...FROM_BASE, ...DRAWN }) as KitIconName[];

const BEFORE = [
  'import { load } from "../io/store.mjs";',
  "",
  "// What is left of the limit of a month",
  "export function left(month) {",
  "  const limit = load().limits[month];",
  "  if (limit === null) return null;",
  "  const spent = totalOf(month);",
  "  return limit - spent;",
  "}",
  "",
  "export const names = [\"food\", 'rent', `etc`];",
  "const year = 2026;",
  "const month = 12;",
  "const day = 25;",
].join("\n");
const AFTER = BEFORE.replace(
  "  if (limit === null) return null;\n  const spent",
  "  if (limit === undefined) return 0;\n  const spent",
)
  .replace("const day = 25;", "const day = 26;")
  .replace("  return limit - spent;", "  return Math.max(0, limit - spent);");
const CHANGE = compareTexts(BEFORE, AFTER);
const DOCUMENT = compareTexts(
  "## Usage\n\n`budget limit 300000` sets the limit.\n",
  "## Usage\n\n`budget set 300000` sets the limit of each month.\n",
);
const LONG = compareTexts(
  "",
  `const note = "${"a very long sentence that does not fit in the narrow box. ".repeat(3)}";\n`,
);

function Sheet({ look }: { look: Look }) {
  const [pressed, setPressed] = useState({ main: 0, yellow: 0, dark: 0, plain: 0, off: 0 });
  const [on, setOn] = useState(true);
  const [other, setOther] = useState(false);
  const press = (name: keyof typeof pressed) => () =>
    setPressed((all) => ({ ...all, [name]: all[name] + 1 }));
  // The keys of a button are offered by the screen it stands on.
  const keys = look === "canvas" ? "Alt A" : "Alt D";
  useCommand(`kit.${look}`, { keys, run: press("main") });
  const at = new Date(2026, 11, 25, 14, 31).getTime();
  return (
    <section
      className={`sheet ${LOOK[look]}`}
      data-look={look}
      data-pressed={JSON.stringify(pressed)}
    >
      <h2>Marks of the states</h2>
      {STATES.map((state) => (
        <div key={state} className="sheet-row kit-of-claude-code">
          <span className="sheet-state">{state}</span>
          {SIZES.map((size) => (
            <StateMark key={size} state={state} size={size} color="var(--a)" part={0.62} />
          ))}
          {state === "doing" &&
            PARTS.map((part, i) => <StateMark key={i} state={state} size={24} part={part} />)}
        </div>
      ))}

      <h2>Marks of the agents</h2>
      <div className="sheet-row">
        {AGENTS.map((agent) => (
          <span key={agent} className="sheet-row">
            {[13, 16, 24, 30].map((size) => (
              <AgentMark key={size} agent={agent} size={size} />
            ))}
            <AgentMark agent={agent} size={16} mono />
          </span>
        ))}
        <AgentMarks agents={["claude-code", "codex", "cursor"]} />
      </div>
      <div className="sheet-row">
        {AGENTS.map((agent) => (
          <span key={agent} className="sheet-name">
            <AgentMark agent={agent} size={15} named />
            {agentName(agent)}
          </span>
        ))}
      </div>
      {/* The colour of an agent for what stands inside: the ring takes it. */}
      <div className="sheet-row">
        {AGENTS.map((agent) => (
          <span key={agent} className={`sheet-name kit-of-${agent}`} data-of={agent}>
            <StateMark state="doing" size={18} color="var(--a)" part={0.62} />
            {agent === "me" ? agentName(agent) : agentName(agent, true)}
          </span>
        ))}
      </div>
      {look === "timeline" && (
        <div className="sheet-row">
          {AGENTS.slice(0, 3).map((agent) => (
            <span key={agent} className={`sheet-chip kit-of-${agent}`}>
              <AgentMark agent={agent} size={14} mono />
              {agentName(agent)}
            </span>
          ))}
          {AGENTS.slice(0, 3).map((agent) => (
            <span key={agent} className={`sheet-tile kit-of-${agent}`}>
              <AgentMark agent={agent} size={14} mono />
              {agentName(agent)}
            </span>
          ))}
        </div>
      )}

      <h2>Icons</h2>
      <div className="sheet-icons">
        {ICONS.map((name) => (
          <span key={name} title={name}>
            <KitIcon name={name} />
          </span>
        ))}
      </div>

      <h2>Where a number comes from</h2>
      <div className="sheet-row">
        <Source kind="estimate" />
        <Source kind="said" />
        <Source kind="confirmed" />
      </div>

      <h2>Counts of lines and words of time</h2>
      <div className="sheet-row">
        <Lines added={12} removed={3} />
        <Lines added={4} removed={0} />
        <Lines added={0} removed={7} />
        <span data-time="clock">{clockTime(at)}</span>
        <span data-time="passed">{minutesPassed(3.9)}</span>
        <span data-time="count">{minutesCount(5)}</span>
      </div>

      <h2>Buttons</h2>
      <div className="sheet-row">
        <KitButton kind="main" keys={keys} data-try="main" onClick={press("main")}>
          Allow once
        </KitButton>
        <KitButton kind="yellow" data-try="yellow" onClick={press("yellow")}>
          Yellow
        </KitButton>
        <KitButton kind="dark" data-try="dark" onClick={press("dark")}>
          Dark
        </KitButton>
        <KitButton data-try="plain" onClick={press("plain")}>
          <KitIcon name="corner-up-left" />
          Plain
        </KitButton>
      </div>
      <div className="sheet-row">
        <KitButton small kind="main" keys="Alt M">
          Small
        </KitButton>
        <KitButton small kind="yellow">
          Small yellow
        </KitButton>
        <KitButton small kind="dark">
          Small dark
        </KitButton>
        <KitButton small>Small plain</KitButton>
      </div>
      <div className="sheet-row">
        <KitButton off kind="main" data-try="off" onClick={press("off")}>
          Off
        </KitButton>
        <KitButton off>Off plain</KitButton>
      </div>

      <h2>Toggles</h2>
      <div className="sheet-row">
        <Toggle on={on} onChange={setOn} label={`First ${look}`} />
        <Toggle on={other} onChange={setOther} label={`Second ${look}`} />
        <Toggle on onChange={() => {}} off label={`Third ${look}`} />
        <Toggle on={false} onChange={() => {}} off label={`Fourth ${look}`} />
      </div>

      <h2>Lines of code</h2>
      <CodeLines lines={CHANGE} context={1} className="sheet-code" />
      <CodeLines lines={CHANGE} context={1} max={4} numbers={false} className="sheet-code" />
      <CodeLines lines={DOCUMENT} plain className="sheet-code" />
      <div className="sheet-narrow" data-long="">
        <CodeLines lines={LONG} />
      </div>
    </section>
  );
}

const [theme = "light", language = "en"] = location.hash.slice(1).split("-");
document.documentElement.dataset.theme = theme;
setLanguage(language as Language);
startKeys();
await loadFonts();
createRoot(document.getElementById("root") as HTMLElement).render(
  <>
    <main className="sheets">
      <Sheet look="canvas" />
      <Sheet look="timeline" />
    </main>
    <Tooltips />
  </>,
);
