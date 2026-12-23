import { useEffect } from "react";
import { useAppStore } from "../context";
import { startPolling } from "./poll";

/** Draws nothing. While it is mounted the runs of the open project are polled. */
export function Poller() {
  const app = useAppStore();
  useEffect(() => startPolling(app), [app]);
  return null;
}
