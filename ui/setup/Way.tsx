import { Icon, Word } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { useView } from "../state/view.ts";

export type Step = "mode" | "agents";

const STEPS = ["mode", "agents", "open"] as const;
const TEXT = {
  mode: "app.mode",
  agents: "setup.step.agents",
  open: "setup.step.open",
} as const;

/** The way through: blocks on a line in Lite, the rows of a docked list in Pro. */
export function Way({ now }: { now: Step }) {
  const mode = useView((view) => view.mode);
  const at = STEPS.indexOf(now);
  return (
    <div className="setup-way">
      <h2 className={mode === "lite" ? "ui-unseen" : undefined}>{t("setup.way")}</h2>
      {mode === "lite" && <Roads at={at} />}
      <ol>
        {STEPS.map((step, i) => (
          <li
            key={step}
            data-state={i < at ? "done" : i === at ? "doing" : "todo"}
            aria-current={i === at ? "step" : undefined}
          >
            <b>{t(TEXT[step])}</b>
            {i < at && (
              <>
                {step === "mode" && (
                  <em>
                    <Word mode={mode} />
                  </em>
                )}
                <span className="ui-unseen">{t("setup.step.done")}</span>
                <Icon name="check" weight={2.2} />
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Where the blocks stand (setup.css): the first one, their size, and from one to the next. */
const BLOCK = { x: 40, y: 36, width: 180, height: 44, step: 74 };
/** Where the box with the question begins. */
const BOX = 264;

/** The lines between the blocks, and the one from the block of now to its question. */
function Roads({ at }: { at: number }) {
  const top = (i: number) => BLOCK.y + i * BLOCK.step;
  const x = BLOCK.x + 28;
  return (
    <svg className="setup-roads" width={BOX} height={top(STEPS.length)} aria-hidden="true">
      {STEPS.slice(1).map((step, i) => (
        <path
          key={step}
          className={i < at ? "setup-walked" : undefined}
          d={`M${x} ${top(i) + BLOCK.height}V${top(i + 1)}`}
        />
      ))}
      <path
        className="setup-walked"
        d={`M${BLOCK.x + BLOCK.width} ${top(at) + BLOCK.height / 2}H${BOX}`}
      />
    </svg>
  );
}
