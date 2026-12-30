// A call of the page with a paired computer in its third argument, through window/bridge.ts
// (docs/desktop.md section 10.1). Electron is one of the test: it only keeps what is handled.
import type { BrowserWindow } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Reply } from "../../shared/bridge.ts";
import { openBridge, type BridgeOptions } from "../window/bridge.ts";
import { AwayError, notConnected } from "./words.ts";

type Handle = (event: unknown, ...sent: unknown[]) => Promise<Reply>;
const handles = vi.hoisted(() => new Map<string, unknown>());
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handle: unknown) => handles.set(name, handle),
    on: () => undefined,
  },
}));

const REF = "h-66687aadf862bd77";
/** Where window/shell.ts has the page. */
const PAGE = join(import.meta.dirname, "..", "..", "..", "ui", "index.html");
const frame = { url: pathToFileURL(PAGE).href };
const contents = { mainFrame: frame };
const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;

let asked: unknown[] = [];
let ask: BridgeOptions["ask"];
beforeEach(() => {
  asked = [];
  ask = async (...words) => (asked.push(words), "said");
  openBridge({
    window: () => window,
    onListen: () => undefined,
    onHeard: () => undefined,
    ask: (...words) => ask(...words),
    doing: {} as BridgeOptions["doing"],
  });
});
const call = (...sent: unknown[]) =>
  (handles.get("lemonade:call") as Handle)({ sender: contents, senderFrame: frame }, ...sent);

describe("a call of the page", () => {
  it("goes to this computer, or to the paired one that it names", async () => {
    const params = { project: "p" };
    expect(await call("app.state", params)).toEqual({ ok: true, result: "said" });
    await call("app.state", params, undefined);
    await call("app.state", params, { computer: REF });
    expect(asked).toEqual([
      ["app.state", params, null],
      ["app.state", params, null],
      ["app.state", params, REF],
    ]);
  });

  it("is refused for a method the page may not ask, also of another computer", async () => {
    for (const method of ["stop", "pair.join", "nonsense"])
      expect(await call(method, {}, { computer: REF })).toMatchObject({
        ok: false,
        error: { kind: "unsupported" },
      });
    expect(asked).toEqual([]);
  });

  it("is refused from another page", async () => {
    const handle = handles.get("lemonade:call") as Handle;
    const event = { sender: contents, senderFrame: { url: "https://example.com/" } };
    expect(await handle(event, "app.state", {}, { computer: REF })).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
  });

  it("is refused when it names no paired computer", async () => {
    for (const options of [{ computer: "../x" }, { computer: REF, root: "/" }, "h-1", 7])
      expect(await call("app.state", {}, options)).toMatchObject({
        ok: false,
        error: { kind: "invalid" },
      });
    expect(asked).toEqual([]);
  });

  it("hears that the computer is away, in a sentence with its code", async () => {
    const away = notConnected("desk");
    ask = () => Promise.reject(new AwayError(away));
    expect(await call("app.state", {}, { computer: REF })).toEqual({
      ok: false,
      error: { kind: "away", message: away.text, code: away.code, args: { name: "desk" } },
    });
  });
});
