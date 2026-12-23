// Buttons of a row that wraps (docs/extension.md section 6.10; design audit 8, P2-24).
import { Children, cloneElement, Fragment, isValidElement, type ReactNode } from "react";

/** The children as they are drawn, those of a fragment too; each keeps a key of its own. */
function drawn(children: ReactNode, inside = ""): ReactNode[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [child];
    const key = `${inside}${child.key}`;
    return child.type === Fragment
      ? drawn(child.props.children, key)
      : cloneElement(child, { key });
  });
}

/**
 * The controls of a row in two groups: the last `last` of them, and those before. Where the row is
 * too short it breaks between the groups, so the last button never stands alone in a row of its own.
 * A group longer than the whole row wraps inside.
 */
export function ButtonGroups({ last = 2, children }: { last?: number; children: ReactNode }) {
  const controls = drawn(children);
  const before = controls.slice(0, -last);
  return (
    <>
      {before.length > 0 && (
        <span key="before" className="lm-together">
          {before}
        </span>
      )}
      {controls.length > 0 && (
        <span key="last" className="lm-together">
          {controls.slice(-last)}
        </span>
      )}
    </>
  );
}
