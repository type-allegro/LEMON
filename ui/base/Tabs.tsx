import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { t } from "../l10n/index.ts";
import { spokenKeys } from "../state/keys.ts";
import { bringIn } from "./bring.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { Count } from "./Pane.tsx";
import "./Tabs.css";

export interface Tab<T extends string> {
  id: T;
  text: string;
  icon?: IconName;
  /** They show it from everywhere, for a person who hears them. */
  keys?: string;
  /** How many things it has, in grey. */
  count?: number;
  /** How many things wait for the person, in yellow. */
  waiting?: number;
  /** Closes it, for the last tab of a row: a button behind it and the key Delete. */
  onClose?: () => void;
}

export interface TabsProps<T extends string> {
  /** The name of the row, and the beginning of the IDs that tie a tab to its panel. */
  name: string;
  label: string;
  value: T;
  tabs: readonly Tab<T>[];
  onChoose: (id: T) => void;
  /** Stands at the end of the row. */
  children?: ReactNode;
}

const tabId = (name: string, id: string) => `${name}-tab-${id}`;
const panelId = (name: string, id: string) => `${name}-panel-${id}`;

/** The arrow keys, Home and End go from tab to tab and show it; Tab goes on into the panel. */
export function Tabs<T extends string>({
  name,
  label,
  value,
  tabs,
  onChoose,
  children,
}: TabsProps<T>) {
  const row = useRef<HTMLDivElement>(null);
  const last = tabs.at(-1);
  // In a row that is too long for its room the chosen tab is in sight.
  useEffect(() => {
    const chosen = row.current?.querySelector('[aria-selected="true"]');
    chosen?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [value]);
  const move = (event: KeyboardEvent) => {
    if (event.key === "Delete" && last?.id === value) last.onClose?.();
    const at = tabs.findIndex((tab) => tab.id === value);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length];
    if (!next) return;
    onChoose(next.id);
    row.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(name, next.id))}`)?.focus();
  };
  return (
    <div className="ui-tabs">
      <div className="ui-tabs-room">
        <div ref={row} className="ui-tabs-row" role="tablist" aria-label={label} onKeyDown={move}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={tabId(name, tab.id)}
              className="ui-tab"
              data-closes={tab.onClose ? "" : undefined}
              aria-selected={tab.id === value}
              aria-controls={tab.id === value ? panelId(name, tab.id) : undefined}
              aria-keyshortcuts={spokenKeys(tab.keys)}
              tabIndex={tab.id === value ? 0 : -1}
              onClick={() => onChoose(tab.id)}
            >
              {tab.icon && <Icon name={tab.icon} size={13} />}
              {tab.text}
              {tab.count ? <em>{tab.count}</em> : null}
              {tab.waiting ? <Count waiting>{tab.waiting}</Count> : null}
            </button>
          ))}
        </div>
        {last?.onClose && (
          <button
            type="button"
            className="ui-tab-close"
            data-on={last.id === value || undefined}
            aria-label={t("parts.tab.close", { name: last.text })}
            onFocus={bringIn}
            onClick={last.onClose}
          >
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

/** What the chosen tab shows. */
export const TabPanel = ({
  name,
  id,
  children,
  className = "ui-tab-panel",
}: {
  name: string;
  id: string;
  children: ReactNode;
  className?: string;
}) => (
  <div
    role="tabpanel"
    id={panelId(name, id)}
    aria-labelledby={tabId(name, id)}
    className={className}
  >
    {children}
  </div>
);
