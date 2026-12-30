// The box before a feature that says whether it is applied (`tick` of the reference). Each screen
// draws it with a class of its own.
import { KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";

export interface TickProps {
  className: string;
  name: string;
  on: boolean;
  off: boolean;
  onChange: (on: boolean) => void;
}

export const Tick = ({ className, name, on, off, onChange }: TickProps) => (
  <button
    type="button"
    role="checkbox"
    className={className}
    aria-checked={on}
    aria-label={t("apply.page.tick", { name })}
    disabled={off}
    onClick={() => onChange(!on)}
  >
    {on && <KitIcon name="check" size={13} weight={3} />}
  </button>
);
