// The agents of this computer (docs/desktop.md sections 4.2 and 4.7): which are there, what their
// own commands say, and the settings folders their variables name.
import type { AgentState } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Platform } from "../host/paths.ts";
import { STATUS_ARGS, VERSION_ARGS, signedInBy, together, versionIn } from "./answers.ts";
import { PROGRAMS, VARIABLES, VARIABLE_OF, type Env, type Variable } from "./names.ts";
import { runningAgents, type Running } from "./processes.ts";
import { findProgram, pathFolders, usualFolders } from "./programs.ts";
import { ask, envWith, valueIn, type Answer } from "./run.ts";
import { fromLoginShell } from "./shell.ts";
import {
  SIGN_IN_ARGS,
  TERMINALS,
  beforeOf,
  launch,
  linuxSignIn,
  macSignIn,
  windowsSignIn,
  type Launch,
  type SignIn,
} from "./signin.ts";

/** Milliseconds a command may take, and how long its answer is kept. */
const LIMIT = 5000;
const FRESH = 60_000;

/** What the settings folders of an agent need of its commands. */
export type Answers = Pick<AgentState, "version" | "signedIn">;

export interface AgentsOptions {
  env: Env;
  home: string;
  platform: Platform;
  /** The folder with the running processes, null where there is none to read. */
  proc: string | null;
  /** Where installers put programs, when it is not `usualFolders`. */
  usual?: readonly string[] | undefined;
  /** The host program (`Question.host`). */
  host?: string | undefined;
}

export class Agents {
  private readonly options: AgentsOptions;
  private readonly kept = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(options: AgentsOptions) {
    this.options = options;
  }

  /** `make`, or what it gave less than `age` ago. Two that ask at once share one answer. */
  private keep<T>(key: string, age: number, make: () => Promise<T>): Promise<T> {
    const known = this.kept.get(key);
    if (known && Date.now() - known.at < age) return known.value as Promise<T>;
    const value = make();
    this.kept.set(key, { at: Date.now(), value });
    return value;
  }

  /** After a sign-in the old answer is wrong. */
  private forget(tool: Tool): void {
    this.kept.delete(`answers ${tool}`);
  }

  private shellVariables(): Promise<Partial<Record<Variable, string>>> {
    const { env, platform } = this.options;
    return this.keep("variables", FRESH, () => fromLoginShell(VARIABLES, env, platform));
  }

  /** The PATH of the window with that of the login shell behind it. */
  private path(): Promise<string> {
    const { env, platform } = this.options;
    const own = valueIn(env, "PATH", platform) ?? "";
    return this.keep("path", FRESH, async () => {
      const { PATH } = await fromLoginShell(["PATH"], env, platform);
      return PATH && PATH !== own ? `${own}:${PATH}` : own;
    });
  }

  private async find(names: readonly string[]): Promise<string[]> {
    const { env, home, platform, usual = usualFolders(env, home, platform) } = this.options;
    const folders = [...pathFolders(await this.path(), platform), ...usual];
    const found = await Promise.all(names.map((name) => findProgram(name, folders, platform)));
    return found.filter((program) => program !== null);
  }

  /** The programs of an agent that are on this computer. Finding them runs none of them. */
  programs(tool: Tool): Promise<string[]> {
    return this.find(PROGRAMS[tool]);
  }

  running(): Promise<Running> {
    const { proc } = this.options;
    const uid = process.getuid?.() ?? 0;
    return proc === null
      ? Promise.resolve({ claude: true, folders: [] })
      : runningAgents(proc, uid);
  }

  /**
   * The settings folders that variables name (section 4.2): of the window at once, and unless
   * `quick` those of the login shell and of the agents that run.
   */
  async named(tool: Tool, quick = false): Promise<(string | undefined)[]> {
    const variable = VARIABLE_OF[tool];
    if (variable === null) return [];
    const own = valueIn(this.options.env, variable, this.options.platform);
    if (quick) return [own];
    const [shell, running] = await Promise.all([this.shellVariables(), this.running()]);
    const theirs = running.folders.filter((folder) => folder.variable === variable);
    return [own, shell[variable], ...theirs.map(({ value }) => value)];
  }

  /** What the commands of an agent say; an answer of the last minute, or with `any` of any time. */
  answers(tool: Tool, folders: readonly (string | undefined)[], any = false): Promise<Answers> {
    return this.keep(`answers ${tool}`, any ? Infinity : FRESH, async () => {
      const [program] = await this.programs(tool);
      if (program === undefined) return { version: null, signedIn: "unknown" };
      const variable = VARIABLE_OF[tool];
      const [version, ...status] = await Promise.all([
        this.ask(program, VERSION_ARGS, {}),
        // The `cursor` command opens the editor and knows no sign-in.
        ...(this.hasSignIn(tool, program) ? folders : []).map((folder) =>
          this.ask(program, STATUS_ARGS[tool], variable ? { [variable]: folder } : {}),
        ),
      ]);
      return {
        version: versionIn(version),
        signedIn: together(status.map((answer) => signedInBy(tool, answer))),
      };
    });
  }

  private hasSignIn(tool: Tool, program: string): boolean {
    const main = PROGRAMS[tool][0] ?? "";
    return new RegExp(`[\\\\/]${main}(\\.exe|\\.cmd)?$`).test(program);
  }

  private async ask(program: string, args: readonly string[], more: Env): Promise<Answer | null> {
    const { env, platform, host } = this.options;
    const changed = envWith(env, { PATH: await this.path(), ...more }, platform);
    return ask({ program, args, env: changed, platform, limit: LIMIT, host });
  }

  /**
   * Opens the sign-in of an agent as if the person typed it in a terminal of their own. `missing`:
   * no program that can sign in; `closed`: no terminal opened, and `command` is what to type.
   */
  async signIn(
    tool: Tool,
    closing: string,
  ): Promise<{ done: true } | { done: false; why: "missing" | "closed"; command: string }> {
    const { env, platform } = this.options;
    const program = (await this.programs(tool)).find((one) => this.hasSignIn(tool, one));
    const command = [PROGRAMS[tool][0], ...SIGN_IN_ARGS[tool]].join(" ");
    if (program === undefined) return { done: false, why: "missing", command };
    const variable = VARIABLE_OF[tool];
    const folder = variable && (await this.shellVariables())[variable];
    const extra = {
      PATH: await this.path(),
      ...(variable && folder ? { [variable]: folder } : {}),
    };
    const signIn: SignIn = { program, args: SIGN_IN_ARGS[tool], env, extra, closing };
    for (const start of await this.windows(signIn)) {
      if (!(await launch(start, platform))) continue;
      this.forget(tool);
      return { done: true };
    }
    return { done: false, why: "closed", command };
  }

  /** The ways to open the window on this system, the best first. */
  private async windows(signIn: SignIn): Promise<Launch[]> {
    const { env, platform } = this.options;
    if (platform === "win32") return [windowsSignIn(signIn, valueIn(env, "ComSpec", platform))];
    if (platform === "darwin") return [macSignIn(signIn)];
    const own = env.TERMINAL ? [{ name: env.TERMINAL, before: beforeOf(env.TERMINAL) }] : [];
    const starts: Launch[] = [];
    for (const { name, before } of [...own, ...TERMINALS]) {
      const [terminal] = name.startsWith("/") ? [name] : await this.find([name]);
      if (terminal) starts.push(linuxSignIn(terminal, before, signIn));
    }
    return starts;
  }
}
