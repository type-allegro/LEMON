import type { ButtonHTMLAttributes } from "react";

/**
 * What a control that is off says. It stays a stop of the keyboard (aria-disabled, not disabled),
 * its reason is its accessible description, and the tooltip repeats it for the pointer.
 */
export function offProps(reason: string | null | undefined) {
  return reason
    ? ({ "aria-disabled": true, "aria-description": reason, title: reason } as const)
    : ({} as const);
}

/**
 * A button that is off for a reason stays in the Tab order, does nothing when activated and gives
 * the reason as its description. A button without a reason is a plain button.
 */
export function ReasonButton({
  reason,
  children,
  onClick,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> & { reason?: string | null }) {
  if (!reason)
    return (
      <button {...rest} onClick={onClick}>
        {children}
      </button>
    );
  return (
    <button
      {...rest}
      {...offProps(reason)}
      onClick={(e) => {
        // Nothing runs and no form is submitted.
        e.preventDefault();
      }}
    >
      {children}
    </button>
  );
}
