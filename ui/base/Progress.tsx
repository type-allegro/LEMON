import { formatNumber } from "../l10n/index.ts";
import "./Progress.css";

interface ProgressProps {
  /** What it is the progress of. */
  label: string;
  /** From 0 to 1. */
  part: number;
}

const spoken = (label: string, part: number) =>
  ({
    role: "progressbar",
    "aria-label": label,
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": Math.round(part * 100),
    "aria-valuetext": formatNumber(part, { style: "percent" }),
  }) as const;

const inside = (part: number) => Math.max(0, Math.min(1, part));

/** The line under the percentage. It is as wide as its place. */
export const ProgressBar = ({ label, part }: ProgressProps) => (
  <div {...spoken(label, inside(part))} className="ui-bar">
    <i style={{ width: `${inside(part) * 100}%` }} />
  </div>
);

export function ProgressRing({ label, part, size = 16 }: ProgressProps & { size?: number }) {
  const width = Math.max(2, size / 8);
  const radius = (size - width) / 2;
  const round = 2 * Math.PI * radius;
  const middle = size / 2;
  return (
    <svg {...spoken(label, inside(part))} className="ui-ring" width={size} height={size}>
      <circle cx={middle} cy={middle} r={radius} strokeWidth={width} />
      <circle
        className="ui-ring-done"
        cx={middle}
        cy={middle}
        r={radius}
        strokeWidth={width}
        strokeDasharray={`${inside(part) * round} ${round}`}
      />
    </svg>
  );
}
