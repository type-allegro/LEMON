// An icon of the reference by its name there (`Ico`). It stands beside words or in a button that has a
// name, so it has none of its own.
import { Icon } from "../base/Icon.tsx";
import { names } from "../base/names.ts";
import { Drawn } from "./Drawn.tsx";
import { DRAWN, FROM_BASE, type KitIconName } from "./icons.ts";
import "./kit.css";

export type { KitIconName };

export interface KitIconProps {
  name: KitIconName;
  size?: number;
  /** The width of its lines. */
  weight?: number;
  className?: string;
}

const isFromBase = (name: KitIconName): name is keyof typeof FROM_BASE => name in FROM_BASE;

export function KitIcon({ name, size = 16, weight = 1.75, className }: KitIconProps) {
  const all = names("kit-ico", className);
  if (isFromBase(name))
    return <Icon name={FROM_BASE[name]} size={size} weight={weight} className={all} />;
  return <Drawn shape={DRAWN[name]} size={size} weight={weight} className={all} />;
}
