// The skill of `/lemon` (docs/desktop.md sections 2.4 and 5.5).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Tool } from "../../shared/journal.ts";
import { connectFiles, disconnectFiles, recordPath } from "./restore.ts";
import { Sandbox, TEXTS, TEXTS_FOLDER, TOOLS } from "./sandbox.test.ts";
import { readTexts } from "./skills.ts";
import { skillSpec } from "./files.ts";

async function withSandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

const textOf = (tool: Tool) => (tool === "cursor" ? TEXTS.cursor : TEXTS.skill);
const shipped = (name: string) => readFileSync(join(TEXTS_FOLDER, name), "utf8");

describe("the texts", () => {
  it("are the files of the app byte for byte, with the guide in Cursor's", () => {
    expect(TEXTS.skill).toBe(shipped("skill.md"));
    const [before, after] = shipped("skill-cursor.md").split("{guide}");
    expect(TEXTS.cursor).toBe(before + shipped("guide.md") + after);
    expect(TEXTS.cursor).not.toContain("{guide}");
  });

  it("puts a guide with a dollar sign in as it is", () =>
    withSandbox(async (sb) => {
      const folder = join(sb.base, "texts");
      sb.write(join(folder, "skill.md"), "a");
      sb.write(join(folder, "skill-cursor.md"), "<{guide}>\n");
      sb.write(join(folder, "guide.md"), " $& $1\n");
      expect(await readTexts(folder)).toEqual({ skill: "a", cursor: "< $& $1\n>\n" });
      sb.write(join(folder, "guide.md"), "");
      await expect(readTexts(folder)).rejects.toThrow("empty");
    }));
});

describe.each(TOOLS)("the skill of %s", (tool) => {
  const file = (sb: Sandbox) => sb.file(tool, "SKILL.md");

  it("is written where none is, and Disconnect takes it away with its folders", () =>
    withSandbox(async (sb) => {
      const before = sb.snapshot();
      await sb.connect(tool);
      expect(sb.read(file(sb))).toBe(textOf(tool));
      // It would keep Codex from reading the skill of the extension too.
      expect(existsSync(join(file(sb), "..", "agents"))).toBe(false);
      await sb.disconnect(tool);
      expect(sb.snapshot()).toEqual(before);
    }));

  it.each(["# mine\r\n", "", "﻿"])("is left alone when somebody else wrote %j", (text) =>
    withSandbox(async (sb) => {
      const skill = sb.write(file(sb), text);
      const yaml = sb.write(join(skill, "..", "agents", "openai.yaml"), "x: 1\n");
      const out = await sb.connect(tool);
      expect(out.failed).toEqual([]);
      expect(out.changed).not.toContain(skill);
      expect(existsSync(recordPath(sb.ctx(tool), skill))).toBe(false);
      await sb.disconnect(tool);
      expect([sb.read(skill), sb.read(yaml)]).toEqual([text, "x: 1\n"]);
    }),
  );

  it("stays when the person changed it after Connect", () =>
    withSandbox(async (sb) => {
      await sb.connect(tool);
      const mine = textOf(tool) + "and mine\n";
      sb.write(file(sb), mine);
      expect((await sb.connect(tool)).changed).toEqual([]);
      expect((await sb.disconnect(tool)).failed).toEqual([]);
      expect(sb.read(file(sb))).toBe(mine);
    }));

  it("is deleted without a record when it is the text of the app byte for byte", () =>
    withSandbox(async (sb) => {
      sb.write(file(sb), textOf(tool));
      const yaml = sb.write(join(file(sb), "..", "agents", "openai.yaml"), "x: 1\n");
      await sb.disconnect(tool);
      expect(existsSync(file(sb))).toBe(false);
      expect(sb.read(yaml)).toBe("x: 1\n");
    }));

  it("is renewed when an older version of the app wrote it, and only then", () =>
    withSandbox(async (sb) => {
      const old = skillSpec(file(sb), "an older text\n");
      await connectFiles(sb.ctx(tool), [old]);
      const own = sb.files(tool).filter(({ whole }) => whole);
      expect(await connectFiles(sb.ctx(tool), own)).toEqual({ changed: [file(sb)], failed: [] });
      expect(sb.read(file(sb))).toBe(textOf(tool));
      await disconnectFiles(sb.ctx(tool), own);
      expect(existsSync(file(sb))).toBe(false);
      // The same bytes without a record are nobody's but the person's.
      sb.write(file(sb), "an older text\n");
      expect(await connectFiles(sb.ctx(tool), own)).toEqual({ changed: [], failed: [] });
      expect(sb.read(file(sb))).toBe("an older text\n");
    }));

  it("of an older version is deleted by a newer app too", () =>
    withSandbox(async (sb) => {
      await connectFiles(sb.ctx(tool), [skillSpec(file(sb), "an older text\n")]);
      await sb.disconnect(tool);
      expect(existsSync(file(sb))).toBe(false);
    }));
});
