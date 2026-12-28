// The copies of running work for the menu of the branch (docs/desktop.md section 12.1). The workbench
// knows them and opens them; the title bar stands outside of it and shows what is put here.
import { create } from "zustand";
import type { RunningCopy } from "../base/BranchMenu.tsx";

export interface Copies {
  copies: readonly RunningCopy[];
  open: (id: string) => void;
}

export const NO_COPIES: Copies = { copies: [], open: () => {} };
export const useCopies = create<Copies>(() => NO_COPIES);
