import { useEffect } from "react";
import { useStore } from "zustand";
import { useAppStore } from "../context";
import { controllerFor, type Controller, type HostsState } from "./controller";

/** The area's controller. While a component holds it, `hosts.list` is polled. */
export function useController(): Controller {
  const controller = controllerFor(useAppStore());
  useEffect(() => controller.retain(), [controller]);
  return controller;
}

/** Reads one slice of the hosts state. The selector must return a primitive or a stable reference. */
export function useHosts<T>(selector: (state: HostsState) => T): T {
  return useStore(controllerFor(useAppStore()).state, selector);
}
