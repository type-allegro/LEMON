import { create } from "zustand";

/**
 * How often records were emptied. What a view loaded before (ui/state/loaded.ts) is forgotten then,
 * so every view begins anew: the window draws the screen again when this number changes.
 */
export const useEmptied = create<{ times: number }>(() => ({ times: 0 }));
