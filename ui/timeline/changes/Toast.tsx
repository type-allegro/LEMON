// The line that says what was just done, with a way back where there is one (SPEC.md chapter 5). It
// goes by itself. One at a time: the next one takes its place.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import "./toast.css";

const SHOWN_MS = 4200;

interface Said {
  id: number;
  text: string;
  way: ReactNode;
}

/** `way` is a `ToastButton`, also one that finds out first whether there is a way back. */
export type Say = (text: string, way?: ReactNode) => void;

export function useToast(): [toast: ReactNode, say: Say] {
  const [said, setSaid] = useState<Said | null>(null);
  const say = useCallback<Say>(
    (text, way = null) => setSaid((before) => ({ id: (before?.id ?? 0) + 1, text, way })),
    [],
  );
  const id = said?.id;
  useEffect(() => {
    if (id === undefined) return;
    const timer = setTimeout(() => setSaid(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [id]);
  const toast = said && (
    <div key={said.id} className="tl-toast" role="status">
      <span data-tip-cut="">{said.text}</span>
      {said.way}
    </div>
  );
  return [toast, say];
}

export const ToastButton = ({
  onClick,
  off = false,
  children,
}: {
  onClick: () => void;
  off?: boolean;
  children: ReactNode;
}) => (
  <button type="button" className="tl-toast-way" disabled={off} onClick={onClick}>
    {children}
  </button>
);
