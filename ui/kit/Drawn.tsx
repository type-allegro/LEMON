// A picture in a square of 24 from the elements of its shape, as the icons of the reference are drawn:
// lines in the colour of the words around it.
import type { Shape } from "./icons.ts";

export interface DrawnProps {
  shape: Shape;
  size: number;
  weight: number;
  className: string;
  /** Its name, for a picture that stands alone. Without one it is only seen. */
  label?: string;
}

export const Drawn = ({ shape, size, weight, className, label }: DrawnProps) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={weight}
    strokeLinecap="round"
    strokeLinejoin="round"
    {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
  >
    {shape.map(([Element, attributes], i) => (
      <Element key={i} {...attributes} />
    ))}
  </svg>
);
