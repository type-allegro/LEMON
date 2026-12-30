// The head of the panel and of the sheet: what it holds, how much of it, and the ways to the next one.
import type { ReactNode, Ref } from "react";
import { tip } from "../../base/index.ts";
import { KitIcon, type KitIconName } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";

export interface HeadProps {
  title: string;
  /** What stands in the yellow mark behind the title; null for nothing. */
  count: ReactNode;
  children?: ReactNode;
}

export const Head = ({ title, count, children }: HeadProps) => (
  <header className="cv-head">
    <h2>{title}</h2>
    {count !== null && <i className="cv-count">{count}</i>}
    <span className="cv-tools">{children}</span>
  </header>
);

interface ToolProps {
  label: string;
  icon: KitIconName;
  size?: number;
  onPress: () => void;
  ref?: Ref<HTMLButtonElement>;
}

export const Tool = ({ label, icon, size = 17, onPress, ref }: ToolProps) => (
  <button ref={ref} type="button" aria-label={label} {...tip(label)} onClick={onPress}>
    <KitIcon name={icon} size={size} />
  </button>
);

/** To the request before and after the one that is open. */
export const Turns = ({ onTurn }: { onTurn: (by: 1 | -1) => void }) => (
  <>
    <Tool label={t("side.before")} icon="chevron-left" onPress={() => onTurn(-1)} />
    <Tool label={t("side.next")} icon="chevron-right" onPress={() => onTurn(1)} />
  </>
);
