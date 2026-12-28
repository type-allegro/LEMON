import { describe, expect, it } from "vitest";
import { outside } from "./outside.ts";

describe("what the window looks for", () => {
  const env = { PATH: "/usr/bin", SHELL: "/bin/zsh", TERMINAL: "kitty", HOME: "/home/p" };

  it("is what the person has", () => {
    expect(outside(env)).toEqual({ env });
  });

  it("is only what a test put there when agents are off", () => {
    const off = { ...env, LEMON_EXTERNAL_PROVIDERS: "off" };
    expect(outside({ ...off, LEMON_AGENT_BIN_DIR: "/t/bin" })).toEqual({
      env: {
        PATH: "/t/bin",
        HOME: "/home/p",
        LEMON_EXTERNAL_PROVIDERS: "off",
        LEMON_AGENT_BIN_DIR: "/t/bin",
      },
      proc: null,
      usual: [],
    });
    expect(outside({ Path: "C:\\x", LEMON_EXTERNAL_PROVIDERS: "off" }).env.Path).toBe("");
  });
});
