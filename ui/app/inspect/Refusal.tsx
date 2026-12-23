/** The host's sentence for a refused change, placed next to the control that caused it. */
export function Refusal({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="inspect-refusal" role="alert">
      {message}
    </p>
  );
}
