// Copying goes through the main process: the page itself has no right to the clipboard.
import { useEffect, useState } from "react";
import { act } from "../bridge.ts";
import { t } from "../l10n/index.ts";
import { announce } from "./Announcer.tsx";

const SHOWN_MS = 1600;

/** Copies a text. `state` is what happened, for a moment after it. */
export function useCopy() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async (text: string) => {
    const { ok } = await act({ do: "copy", text });
    setState(ok ? "copied" : "failed");
    announce(t(ok ? "parts.copied" : "parts.copyFailed"));
  };
  return { state, copy };
}
