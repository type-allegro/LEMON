// A window whose project is on a paired computer too, for the tests of what the screens show of that
// computer (docs/inside.md section 9.3). The bridge answers what the store asks for by itself; what a
// button asks for stays open for the test.
import { act } from "@testing-library/react";
import type { AppRequest, AppState } from "../../shared/app.ts";
import { startData } from "../state/data.ts";
import { useDecisions } from "../state/decide.ts";
import { listen } from "../state/events.ts";
import { useShell } from "../state/shell.ts";
import {
  computer,
  fakeBridge,
  project,
  request,
  settings,
  state,
  type FakeBridge,
} from "../state/testing.ts";
import { useView } from "../state/view.ts";

export const NAS = computer("nas", 1);
/** The name of a thing there on this computer. */
export const there = (id: string): string => `${id}@${NAS.ref}`;
/** The repository both computers have. The project of it is `one` here and `far-one` there. */
export const REPO = "a".repeat(40);

/** A command that waits to be allowed. */
export const asks = (id: string, change: Partial<AppRequest> = {}): AppRequest =>
  request(id, {
    ...{ kind: "tool", via: "approval", can: ["allow", "always", "deny"], agent: "claude-code" },
    title: { code: "x", args: {}, text: `Run ${id}?` },
    offers: [
      {
        text: { code: "x", args: {}, text: "npm run …" },
        rule: {
          ...{ match: { commandPrefix: ["npm", "run"] }, agent: "*", session: null },
          risk: [],
        },
      },
    ],
    detail: {
      ...{ kind: "tool", what: "command", name: "Bash", command: `npm run ${id}`, cwd: "/work" },
      ...{ files: [], diff: null, input: {}, reason: null, connects: null, changes: null },
      ...{ undo: null, risk: [], rule: null },
    },
    ...change,
  });

export interface Paired {
  bridge: FakeBridge;
  /** The computer is not reached any more, or is reached again. */
  leave: (away?: boolean) => Promise<void>;
  stop: () => void;
}

/** Opens it with what this computer has and what the paired one has. */
export async function openPaired({
  own = {},
  far = {},
  name = NAS.name,
}: {
  own?: Partial<AppState>;
  far?: Partial<AppState>;
  name?: string;
} = {}): Promise<Paired> {
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  useDecisions.setState({}, true);
  const bridge = fakeBridge();
  window.lemonade = bridge;
  const stops = [startData(), listen()];
  const here = state(5, { projects: [project("one", { repo: REPO })], ...own });
  const nas = state(7, { projects: [project("far-one", { repo: REPO })], ...far });
  const answerAll = async () => {
    for (;;) {
      const asked = bridge.open().find(({ method }) => method === "app.state");
      if (!asked) return;
      await asked.answer(asked.computer === null ? here : nas);
    }
  };
  const self = { computer: "h-00000000000000ff", name: "laptop" };
  const tell = (away: boolean) =>
    bridge.send({
      ...{ type: "computers", offer: null, self },
      computers: [{ ...NAS, name, state: away ? "away" : "connected" }],
    });
  await act(async () => {
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    bridge.host("ready");
    await answerAll();
    tell(false);
    bridge.send({ type: "farNews", computer: NAS.ref, seq: 7 });
    await answerAll();
  });
  return {
    bridge,
    leave: (away = true) =>
      act(async () => {
        tell(away);
        if (!away) bridge.send({ type: "farNews", computer: NAS.ref, seq: 7 });
        await answerAll();
      }),
    stop: () => stops.forEach((stop) => stop()),
  };
}
