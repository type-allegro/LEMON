// Requests as large as the contract allows (docs/desktop.md sections 7.13 and 15.3). All made up.
import type { AppRequest } from "../../../shared/app.ts";
import type { OpenOptions } from "../harness.ts";
import { inItsLanguage } from "./table.ts";

type Change = NonNullable<OpenOptions["change"]>;

const words = (length: number, word = "expense-cli ") =>
  word.repeat(Math.ceil(length / word.length)).slice(0, length);
/** Nothing in it lets a line break. */
const solid = (length: number) => "x".repeat(length);
const paths = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    path: `src/${solid(40)}/${words(60, "a-long-folder/")}file-${i}.mjs`,
    added: i,
    removed: i % 3,
    reason: i % 2 === 0 ? words(120) : null,
  }));
const NAME = words(80);

/** Changes the first request of the sample, or puts another in its place. */
const first =
  (make: (request: AppRequest) => void): Change =>
  (sample) => {
    inItsLanguage(sample);
    const [request] = sample.state.requests;
    if (request) make(request);
  };
const tool = (change: Partial<Extract<AppRequest["detail"], { kind: "tool" }>>) =>
  first(({ detail }) => void Object.assign(detail, change));

export const LONG: Record<string, Change> = {
  "a command of 4,000 letters": tool({ command: words(4_000, "npm run check && ") }),
  "a command without a space": tool({ command: solid(4_000) }),
  "300 files": tool({ command: null, diff: null, files: paths(300) }),
  "40 lines of 500 letters": tool({
    diff: Array.from({ length: 40 }, (_, i) => `${i % 2 ? "+" : "-"}${solid(500)}`).join("\n"),
  }),
  "2,000 changed lines": tool({
    diff: Array.from({ length: 2_000 }, (_, i) => `+line ${i}`).join("\n"),
  }),
  "names of 80 letters": first((request) => {
    request.title = { code: "x", args: {}, text: solid(80) };
    request.subagent = NAME;
    request.offers = request.offers.map((offer) => ({
      ...offer,
      text: { code: "x", args: {}, text: words(160) },
    }));
  }),
  "a question with 12 choices of 200 letters": first((request) => {
    request.kind = "question";
    request.can = ["answer"];
    request.offers = [];
    request.detail = {
      kind: "question",
      why: words(500),
      questions: [false, true].map((several) => ({
        text: words(300),
        header: null,
        several,
        options: Array.from({ length: 12 }, (_, i) => ({
          label: `${i} ${words(200)}`,
          about: words(200),
        })),
      })),
    };
  }),
  "one question with 12 choices": first((request) => {
    request.kind = "question";
    request.can = ["answer"];
    request.offers = [];
    request.detail = {
      kind: "question",
      why: null,
      questions: [
        {
          text: solid(300),
          header: null,
          several: false,
          options: Array.from({ length: 12 }, (_, i) => ({
            label: `${i}${solid(200)}`,
            about: null,
          })),
        },
      ],
    };
  }),
  "a plan of 20,000 letters": first((request) => {
    request.kind = "plan";
    request.can = ["allow", "deny"];
    request.offers = [];
    request.detail = {
      kind: "plan",
      plan: null,
      text: `# ${solid(200)}\n\n1. ${words(10_000)}\n\n\`\`\`\n${solid(400)}\n\`\`\`\n${words(9_000)}`,
      steps: 0,
      size: 0,
      agents: ["claude-code"],
      keeps: [],
    };
  }),
  "a result of 300 files": first((request) => {
    request.kind = "apply";
    request.via = "run";
    request.can = ["allow", "later"];
    request.offers = [];
    request.detail = {
      kind: "apply",
      run: "run-1",
      files: paths(300),
      checks: null,
      changed: false,
      blocked: null,
      shared: paths(300).map(({ path }) => path),
    };
  }),
};
