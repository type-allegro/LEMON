// What the window is made of (`about` of shared/bridge.ts). It does not change while it runs, so it
// is asked for once.
import { useEffect } from "react";
import { create } from "zustand";
import type { ActionResult } from "../../../shared/bridge.ts";
import { act, type Problem } from "../../bridge.ts";

export type AboutWindow = ActionResult<"about">;

const useStore = create<{ about: AboutWindow | null; problem: Problem | null }>(() => ({
  about: null,
  problem: null,
}));

let asking = false;
async function ask(): Promise<void> {
  if (asking || useStore.getState().about) return;
  asking = true;
  const reply = await act({ do: "about" });
  asking = false;
  useStore.setState(reply.ok ? { about: reply.result, problem: null } : { problem: reply.error });
}

/** Null until it is known. A refusal is asked again when another page wants to know. */
export function useAbout() {
  useEffect(() => void ask(), []);
  return useStore();
}
