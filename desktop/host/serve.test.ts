import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { hostCommand } from "./client.ts";
import { startServe, type ServeChild } from "./serve.ts";

type Call = { command: string; args: string[]; options: Record<string, unknown> };

function recorder(helperOutput = "4242", exitCode = 0) {
  const calls: Call[] = [];
  const spawn = (command: string, args: string[], options: Record<string, unknown>): ServeChild => {
    calls.push({ command, args, options });
    const child = new EventEmitter() as EventEmitter & ServeChild & { unrefs: number };
    child.unrefs = 0;
    child.unref = () => void (child.unrefs += 1);
    const out = new PassThrough();
    child.stdout = out;
    setImmediate(() => {
      out.write(helperOutput);
      child.emit("close", exitCode);
    });
    return child;
  };
  return { calls, spawn: spawn as never };
}

describe("startServe", () => {
  it("starts the host detached with every descriptor replaced on Linux and macOS", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      const { calls, spawn } = recorder();
      await startServe(hostCommand("/r/bin/lemonade-host", ["serve", "--root", "/r"], "/e", {}), {
        platform,
        spawn,
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.command).toBe("/r/bin/lemonade-host");
      expect(calls[0]?.args).toEqual(["serve", "--root", "/r"]);
      expect(calls[0]?.options.detached).toBe(true);
      const stdio = calls[0]?.options.stdio as number[];
      expect(stdio).toHaveLength(1024);
      expect(new Set(stdio).size).toBe(1);
    }
  });

  it("runs a development script with the executable as interpreter", async () => {
    const { calls, spawn } = recorder();
    await startServe(hostCommand("/t/fake-host.mjs", ["serve", "--root", "/r"], "/electron", {}), {
      platform: "linux",
      spawn,
    });
    expect(calls[0]?.command).toBe("/electron");
    expect(calls[0]?.args).toEqual(["/t/fake-host.mjs", "serve", "--root", "/r"]);
    expect((calls[0]?.options.env as Record<string, string>).ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("asks the host to start serve on Windows and waits for its process ID", async () => {
    const { calls, spawn } = recorder("1234");
    await startServe(
      hostCommand("C:\\r x\\bin\\lemonade-host.exe", ["serve", "--root", "C:\\r x"], "C:\\e.exe", {
        LEMON_EXTERNAL_PROVIDERS: "off",
      }),
      { platform: "win32", spawn },
    );
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.command).toBe("C:\\r x\\bin\\lemonade-host.exe");
    // The arguments stay an array: Node quotes each one on the command line.
    expect(call.args).toEqual(["start", "--root", "C:\\r x"]);
    expect(call.options.stdio).toEqual(["ignore", "pipe", "ignore"]);
    expect(call.options.windowsHide).toBe(true);
    expect(call.options.detached).toBeUndefined();
    expect((call.options.env as Record<string, string>).LEMON_EXTERNAL_PROVIDERS).toBe("off");
  });

  it("asks a development script to start on Windows under the executable as interpreter", async () => {
    const { calls, spawn } = recorder("1234");
    await startServe(
      hostCommand("C:\\t\\fake-host.mjs", ["serve", "--root", "C:\\r"], "C:\\e.exe", {}),
      { platform: "win32", spawn },
    );
    expect(calls[0]?.command).toBe("C:\\e.exe");
    expect(calls[0]?.args).toEqual(["C:\\t\\fake-host.mjs", "start", "--root", "C:\\r"]);
    expect((calls[0]?.options.env as Record<string, string>).ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("rejects when start fails or prints no process ID on Windows", async () => {
    for (const [output, code] of [
      ["", 1],
      ["", 0],
      ["not a pid", 0],
    ] as const) {
      const { spawn } = recorder(output, code);
      await expect(
        startServe(hostCommand("C:\\h.exe", ["serve", "--root", "C:\\r"], "C:\\e.exe", {}), {
          platform: "win32",
          spawn,
        }),
      ).rejects.toThrow("could not be started");
    }
  });
});
