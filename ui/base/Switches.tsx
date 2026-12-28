// Controls that show which of a few things is chosen.
import { useId, type ReactNode } from "react";
import { spokenKeys } from "../state/keys.ts";
import { bringIn } from "./bring.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { names } from "./names.ts";
import "./Switches.css";

export interface Choice<T extends string> {
  id: T;
  text: ReactNode;
  /** Its name when `text` is a picture. */
  label?: string;
  /** A second line under it, in a list. */
  note?: ReactNode;
  off?: boolean;
  /** Why it is off (15.3), for a person who hears it. */
  why?: string;
}

interface ChoiceProps<T extends string> {
  /** What is chosen here, for a screen reader. */
  label: string;
  value: T | null;
  choices: readonly Choice<T>[];
  onChoose: (id: T) => void;
}

/** One of a few, side by side. The arrow keys go from one to the next, as in a radio group. */
export function Segmented<T extends string>({
  label,
  value,
  choices,
  onChoose,
  cells,
  keys,
}: ChoiceProps<T> & {
  /** Every cell as wide as this. */
  cells?: number;
  /** They go on to the next one from everywhere. */
  keys?: string;
}) {
  const group = useId();
  return (
    <div className="ui-segmented" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <label
          key={choice.id}
          className={names("ui-segment", cells !== undefined && "ui-segment-fixed")}
          style={cells === undefined ? undefined : { width: cells }}
        >
          <input
            type="radio"
            name={group}
            checked={choice.id === value}
            disabled={choice.off}
            aria-label={choice.label}
            aria-description={choice.off ? choice.why : undefined}
            aria-keyshortcuts={spokenKeys(keys)}
            onChange={() => onChoose(choice.id)}
          />
          {choice.text}
        </label>
      ))}
    </div>
  );
}

/** Buttons that belong together in one frame, such as − 100% +. */
export const Joined = ({
  label,
  buttons,
}: {
  label: string;
  buttons: readonly {
    id: string;
    text: ReactNode;
    label?: string;
    off?: boolean;
    onPress: () => void;
  }[];
}) => (
  <div className="ui-segmented" role="group" aria-label={label}>
    {buttons.map(({ id, text, label: name, off, onPress }) => (
      <button
        key={id}
        type="button"
        className="ui-segment ui-segment-button"
        aria-label={name}
        disabled={off}
        onClick={onPress}
      >
        {text}
      </button>
    ))}
  </div>
);

/** One of several, each in a line of its own. */
export function RadioList<T extends string>({ label, value, choices, onChoose }: ChoiceProps<T>) {
  const group = useId();
  return (
    <div className="ui-choices" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <label key={choice.id} className="ui-choice" onFocus={bringIn}>
          <input
            type="radio"
            className="ui-radio"
            name={group}
            checked={choice.id === value}
            disabled={choice.off}
            onChange={() => onChoose(choice.id)}
          />
          <span>
            {choice.text}
            {choice.note && <small>{choice.note}</small>}
          </span>
        </label>
      ))}
    </div>
  );
}

interface OnOffProps {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The text beside it. Without one, give `label`. */
  children?: ReactNode;
  label?: string;
  off?: boolean;
}

export const Checkbox = ({ on, onChange, children, label, off }: OnOffProps) => (
  <label className="ui-choice" onFocus={bringIn}>
    <span className="ui-check">
      <input
        type="checkbox"
        checked={on}
        disabled={off}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
      <Icon name="check" size={13} weight={2.6} />
    </span>
    {children && <span>{children}</span>}
  </label>
);

/** For a setting that works at once. */
export const Switch = ({ on, onChange, children, label, off }: OnOffProps) => (
  <label className="ui-choice">
    {children && <span>{children}</span>}
    <input
      type="checkbox"
      role="switch"
      className="ui-switch"
      checked={on}
      disabled={off}
      aria-label={label}
      onChange={(event) => onChange(event.target.checked)}
    />
  </label>
);

export interface ToggleProps {
  on: boolean;
  onChange: (on: boolean) => void;
  icon?: IconName;
  children: ReactNode;
  off?: boolean;
}

/** One layer or filter in a row of tools, on or off by itself. */
export const Toggle = ({ on, onChange, icon, children, off }: ToggleProps) => (
  <button
    type="button"
    className="ui-toggle"
    aria-pressed={on}
    disabled={off}
    onClick={() => onChange(!on)}
  >
    {icon && <Icon name={icon} size={13} />}
    {children}
  </button>
);
