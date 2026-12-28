import { Button, type ButtonProps } from "./Button.tsx";
import { Menu } from "./Menu.tsx";
import type { IconName } from "./Icon.tsx";

export interface SelectProps<T extends string> {
  /** What is chosen here, for a screen reader. */
  label: string;
  value: T | null;
  choices: readonly { id: T; text: string; icon?: IconName; off?: boolean }[];
  onChoose: (id: T) => void;
  /** Shown while nothing is chosen. */
  none?: string;
  size?: ButtonProps["size"];
  off?: boolean;
}

/** One of several from a menu. The button shows the chosen one. */
export function Select<T extends string>({
  label,
  value,
  choices,
  onChoose,
  none = "",
  size,
  off,
}: SelectProps<T>) {
  const text = choices.find((choice) => choice.id === value)?.text ?? none;
  return (
    <Menu
      label={label}
      rows={choices.map((choice) => ({
        ...choice,
        chosen: choice.id === value,
        onChoose: () => onChoose(choice.id),
      }))}
    >
      <Button menu size={size} off={off} aria-label={`${label}: ${text}`}>
        {text}
      </Button>
    </Menu>
  );
}
