// The one ear of the page: everything the main process says goes into the stores here.
import type { BridgeEvent } from "../../shared/bridge.ts";
import { onEvent } from "../bridge.ts";
import { setLanguage } from "../l10n/index.ts";
import { useShell } from "./shell.ts";
import { takeSettings, useView } from "./view.ts";

function hear(event: BridgeEvent): void {
  switch (event.type) {
    case "host":
      return useShell.setState({ host: event.host });
    case "news":
      return useShell.setState({ news: event.seq });
    case "window":
      return useShell.setState({ maximized: event.maximized, focused: event.focused });
    case "closing":
      return useShell.setState({ closing: { running: event.running, unsaved: event.unsaved } });
    case "look":
      setLanguage(event.language);
      document.documentElement.lang = event.language;
      return useShell.setState({ dark: event.dark });
    case "settings":
      return takeSettings(event.settings);
    case "agents":
      return useShell.setState({ agents: event.agents });
    case "update":
      return useShell.setState({ update: event.update });
    case "computers":
      return useShell.setState({
        computers: event.computers,
        offer: event.offer,
        self: event.self ?? null,
      });
    case "farNews":
      return useShell.setState({ farNews: { computer: event.computer, seq: event.seq } });
    case "reminders":
      return useShell.setState({ reminders: event.reminders });
    case "show":
      return useView.getState().showProject(event.project, event.request);
  }
}

export const listen = (): (() => void) => onEvent(hear);
