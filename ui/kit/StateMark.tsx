// The mark of the state of a step (`LM.Sti` of the reference, SPEC.md chapter 5). The shape says the
// state, not only the colour.
import type { CSSProperties } from "react";
import { names } from "../base/names.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { ringOf } from "./ring.ts";
import "./kit.css";

/**
 * `undone`: to do again, because an undo set it back (docs/inside.md section 6). `limit`: its
 * conversation is at a usage limit (section 10).
 */
export type StepState =
  "todo" | "undone" | "doing" | "limit" | "waiting" | "done" | "stopped" | "dropped";

export interface StateMarkProps {
  state: StepState;
  /** In pixels. The screens use 15, 16, 17, 18 and 24. */
  size?: number;
  /** The colour of the mark; without one that of the words around it. A waiting mark is yellow. */
  color?: string;
  /** For a step that is being done: how much of it is done, from 0 to 1. */
  part?: number;
  /** The colour of the tick on a done mark; without one the ground of the screen (`--sticheck`). */
  tick?: string;
  className?: string;
}

export function StateMark({
  state,
  size = 16,
  color = "currentColor",
  part,
  tick,
  className,
}: StateMarkProps) {
  useLanguage();
  const middle = size / 2;
  const radius = middle - 1.5;
  const frame = {
    className: names("kit-sti", className),
    width: size,
    height: size,
    viewBox: `0 0 ${size} ${size}`,
    role: "img",
    "aria-label": t(`kit.state.${state}`),
    "data-state": state,
    style: tick === undefined ? undefined : ({ "--sticheck": tick } as CSSProperties),
  };
  switch (state) {
    case "done":
      return (
        <svg {...frame}>
          <circle cx={middle} cy={middle} r={middle - 0.5} fill={color} />
          <path
            d={`M${size * 0.29} ${size * 0.52}L${size * 0.44} ${size * 0.67}L${size * 0.72} ${size * 0.35}`}
            fill="none"
            stroke="var(--sticheck, var(--bg))"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "doing": {
      const ring = ringOf(size, part);
      return (
        <svg {...frame}>
          <circle
            cx={middle}
            cy={middle}
            r={radius}
            fill="none"
            stroke="var(--cardb)"
            strokeWidth="2.6"
          />
          <circle
            className="kit-sti-ring"
            cx={middle}
            cy={middle}
            r={ring.radius}
            fill="none"
            stroke={color}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeDasharray={`${ring.drawn} ${ring.around}`}
            transform={`rotate(-90 ${middle} ${middle})`}
          />
        </svg>
      );
    }
    case "limit":
      // A clock: it goes on at a time. Nothing in it is yellow or red.
      return (
        <svg {...frame}>
          <circle
            cx={middle}
            cy={middle}
            r={middle - 1}
            fill="none"
            stroke={color}
            strokeWidth="1.5"
          />
          <path
            d={`M${middle} ${size * 0.27}V${middle}L${size * 0.66} ${size * 0.62}`}
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "waiting":
      return (
        <svg {...frame}>
          <rect
            className="kit-sti-wait"
            x="0.5"
            y="0.5"
            width={size - 1}
            height={size - 1}
            rx="4"
          />
          <path
            className="kit-sti-bang"
            d={`M${middle} ${size * 0.24}V${size * 0.56}`}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <circle className="kit-sti-dot" cx={middle} cy={size * 0.76} r="1.35" />
        </svg>
      );
    case "stopped":
      return (
        <svg {...frame}>
          <rect
            x="1.5"
            y="1.5"
            width={size - 3}
            height={size - 3}
            rx="2"
            fill="none"
            stroke="var(--red)"
            strokeWidth="2.2"
          />
          <path
            d={`M${size * 0.34} ${size * 0.34}L${size * 0.66} ${size * 0.66}M${size * 0.66} ${size * 0.34}L${size * 0.34} ${size * 0.66}`}
            stroke="var(--red)"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "dropped":
      return (
        <svg {...frame}>
          <circle cx={middle} cy={middle} r={radius} fill="none" stroke={color} strokeWidth="1.6" />
          <path
            d={`M${size * 0.3} ${middle}H${size * 0.7}`}
            stroke={color}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
    case "undone": {
      // Whole, as it was done once, with the arrow of an undo. One that nobody began is of dashes.
      const [turn, reach] = [size * 0.12, size * 0.25];
      return (
        <svg {...frame}>
          <circle
            cx={middle}
            cy={middle}
            r={middle - 1}
            fill="none"
            stroke={color}
            strokeWidth="1.5"
          />
          <path
            d={`M${size * 0.3} ${size * 0.44}H${size * 0.58}a${turn} ${turn} 0 0 1 0 ${reach}H${size * 0.45}M${size * 0.43} ${size * 0.3}L${size * 0.29} ${size * 0.44}L${size * 0.43} ${size * 0.58}`}
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }
    case "todo":
      return (
        <svg {...frame}>
          <circle
            cx={middle}
            cy={middle}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth="1.6"
            strokeDasharray="2.6 2.6"
          />
        </svg>
      );
  }
}
