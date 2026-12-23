// Whether a Run can start in a folder (docs/extension.md sections 7.5 and 14.3). The host that holds
// the folder says it (`coderun.ready`): nobody here looks for a `.git`, which a folder inside a
// checkout does not have, which is a file in a worktree, and which is not on this computer when the
// folder is on desktop. The page asks when a folder is chosen and when the person comes back to it.
import type { CodeRunMethods } from "../shared/coderun";
import type { SessionWindowState } from "../shared/messages";

type Answers = NonNullable<SessionWindowState["runReady"]>;
export type AskHost = (
  host: string,
  workspace: string,
) => Promise<CodeRunMethods["coderun.ready"]["result"]>;

export class RunReadiness {
  private readonly answers = new Map<string, Answers[number]>();
  private readonly asking = new Map<string, Promise<void>>();

  constructor(
    private readonly call: AskHost,
    private readonly changed: () => void,
  ) {}

  /** Asks the host of the folder, once at a time. The answer before stands until the new one. */
  ask(host: string, workspace: string): Promise<void> {
    const key = `${host}\n${workspace}`;
    const under = this.asking.get(key);
    if (under) return under;
    const say = (answer: Answers[number]["answer"]) => {
      this.answers.set(key, { host, workspace, answer });
      this.changed();
    };
    if (!this.answers.has(key)) say("asking");
    // A host that does not answer, or an older one that does not know the question, forbids
    // nothing: it checks the folder itself when the Run starts, and says what is wrong with it.
    const asked = this.call(host, workspace)
      .then(
        (said) => say(said.ready ? "yes" : said.refused),
        () => say("unknown"),
      )
      .finally(() => this.asking.delete(key));
    this.asking.set(key, asked);
    return asked;
  }

  view(): Answers {
    return [...this.answers.values()];
  }
}
