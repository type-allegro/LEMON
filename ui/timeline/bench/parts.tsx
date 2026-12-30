// The small parts the columns of the workbench share.
import type { ReactNode } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";

export interface PanelTab<T extends string> {
  id: T;
  text: string;
  /** Something in it waits for the person while another one is shown. */
  dot?: boolean;
}

/**
 * The tabs over a column. The arrow keys belong to the line of now also while the focus is here
 * (SPEC.md chapter 13), so each tab is reached with Tab.
 */
export function PanelTabs<T extends string>({
  name,
  label,
  value,
  tabs,
  onChoose,
  children,
}: {
  name: string;
  label: string;
  value: T;
  tabs: readonly PanelTab<T>[];
  onChoose: (id: T) => void;
  children?: ReactNode;
}) {
  return (
    <div className="tl-ptab">
      <div className="tl-ptab-row" role="tablist" aria-label={label}>
        {tabs.map(({ id, text, dot = false }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${name}-tab-${id}`}
            className={names("tl-ptab-one", id === value && "tl-ptab-on")}
            aria-selected={id === value}
            aria-controls={id === value ? `${name}-panel` : undefined}
            onClick={() => onChoose(id)}
          >
            {text}
            {dot && <i className="tl-dot" />}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/** What the chosen tab shows. */
export const panelOf = (name: string, tab: string) => ({
  role: "tabpanel",
  id: `${name}-panel`,
  "aria-labelledby": `${name}-tab-${tab}`,
});

/** A button that is an icon alone. */
export const IconButton = ({
  label,
  keys,
  className,
  off,
  onPress,
  children,
}: {
  label: string;
  keys?: string;
  className: string;
  off?: boolean;
  onPress: () => void;
  children: ReactNode;
}) => (
  <button
    type="button"
    className={className}
    aria-label={label}
    disabled={off}
    {...tip(label, keys)}
    onClick={onPress}
  >
    {children}
  </button>
);
