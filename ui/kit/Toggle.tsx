// A switch that is on or off (`Toggle` of the reference).
import { names } from "../base/names.ts";
import "./kit.css";

export interface ToggleProps {
  on: boolean;
  onChange: (on: boolean) => void;
  /** Its name: what it switches. */
  label: string;
  off?: boolean;
  className?: string;
}

export const Toggle = ({ on, onChange, label, off = false, className }: ToggleProps) => (
  <button
    type="button"
    className={names("kit-toggle", className)}
    role="switch"
    aria-checked={on}
    aria-label={label}
    disabled={off}
    onClick={() => onChange(!on)}
  />
);
