// Lets a component that keeps its last drawing follow a change of the language.
import { useSyncExternalStore } from "react";
import { currentLanguage, onLanguage, type Language } from "./index.ts";

export const useLanguage = (): Language =>
  useSyncExternalStore(onLanguage, currentLanguage, currentLanguage);
