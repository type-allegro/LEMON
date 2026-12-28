import type { FocusEvent } from "react";

/**
 * For the `onFocus` of what is larger than its control, or scrolls in a box of its own: the browser
 * is content when a part of it is seen. With the keys all of it comes into view (section 15.4).
 */
export const bringIn = ({ currentTarget, target }: FocusEvent<HTMLElement>): void => {
  if (target.matches(":focus-visible"))
    currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
};
