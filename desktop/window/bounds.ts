// Where the window opens (docs/desktop.md section 10.3). Pure.

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Without a place the system chooses one. */
export interface Opening {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export const LEAST = { width: 480, height: 640 };
export const FIRST = { width: 1440, height: 900 };
/** The first setup (docs/desktop.md chapter 13). */
export const SETUP = { width: 1120, height: 700 };
/** How much of the title bar has to be on a screen for the person to reach the window. */
const REACH = 64;

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const within = (value: number, least: number, most: number) =>
  Math.round(Math.max(least, Math.min(value, Math.max(least, most))));

/** The middle of `screen`, for a window without a place. */
export const middleOf = ({ width, height }: Opening, screen: Area): Area => ({
  x: Math.round(screen.x + Math.max(0, screen.width - width) / 2),
  y: Math.round(screen.y + Math.max(0, screen.height - height) / 2),
  width,
  height,
});

/** `saved` is what window.json holds; `screens` are the areas without task bars, the main one first. */
export function openingBounds(saved: unknown, screens: readonly Area[]): Opening {
  const { x, y, width, height, maximized } = (
    typeof saved === "object" && saved !== null ? saved : {}
  ) as Record<string, unknown>;
  const placed = isNumber(x) && isNumber(y) ? { x, y } : null;
  const wide = isNumber(width) ? width : FIRST.width;
  const screen =
    placed &&
    screens.find(
      (area) =>
        placed.x < area.x + area.width - REACH &&
        placed.x + wide > area.x + REACH &&
        placed.y >= area.y - 8 &&
        placed.y < area.y + area.height - REACH,
    );
  const size = screen ?? screens[0] ?? { ...FIRST, x: 0, y: 0 };
  return {
    ...(screen && placed ? { x: Math.round(placed.x), y: Math.round(placed.y) } : {}),
    width: within(wide, LEAST.width, size.width),
    height: within(isNumber(height) ? height : FIRST.height, LEAST.height, size.height),
    maximized: maximized === true,
  };
}
