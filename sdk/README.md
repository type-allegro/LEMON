# @lemon-dev/sdk

Read and record what coding agents do, through the LEMON host of this computer. Node 20 or newer, no
runtime dependencies, ES modules and CommonJS.

```ts
import { LemonClient, LemonError } from "@lemon-dev/sdk";

const lemon = await LemonClient.connect();
await lemon.log({
  workspace: "/work/shop",
  tool: "my-agent",
  session: "s1",
  events: [
    { kind: "prompt", summary: "Add a kelvin helper" },
    { kind: "command", summary: "npm test", detail: { exitCode: 0, durationMs: 4100 } },
    { kind: "edit", summary: "Wrote the helper", files: ["src/temp.ts"] },
  ],
});
for await (const batch of lemon.watch({ workspace: "/work/shop" })) {
  console.log(batch.events.map((event) => event.summary));
}
lemon.close();
```

`status`, `sessions`, `decisions`, `why` and `watch` read; `log` records; `call` reaches any method of
the host. What the host refuses is a `LemonError` with the host's sentence as its `message` and the
kind of the refusal as its `code`.

## What the detail of an event may hold

`detail` says more about an event of `log`. Each kind has its own keys:

| Kind      | Key          | Value                                                                                                                     |
| --------- | ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `message` | `text`       | text: the whole message, when `summary` is its first line                                                                 |
|           | `phase`      | `"final"` or `"commentary"`                                                                                               |
| `command` | `command`    | text: the command line, when `summary` says something else                                                                |
|           | `exitCode`   | a whole number: how it ended, 0 is a success                                                                              |
|           | `failed`     | true or false, when there is no exit code                                                                                 |
|           | `output`     | text: what it printed, the end of it is kept                                                                              |
|           | `durationMs` | a whole number of milliseconds, 0 or more                                                                                 |
| `tool`    | `name`       | text: the tool that was used                                                                                              |
|           | `input`      | any JSON: what it was given                                                                                               |
|           | `failed`     | true or false                                                                                                             |
| `step`    | `stepKind`   | text: `plan`, `hypothesis`, `cause`, `decision`, `verify`, `next`, `progress` (the default), `fixed`, `blocked` or `done` |
| `prompt`  | `text`       | text: the whole prompt, when `summary` is its first line                                                                  |
| `edit`    | none         | the `files` of the event say it                                                                                           |

Another key, such as `exit` for `exitCode`, or a value of another type is a compile error, and the
host refuses the whole call before it stores anything of it.

A command with neither `exitCode` nor `failed` is recorded as one whose result was not told. LEMON
then says that the check ran and that its result was not told: it is no passed check and no failed
one. `checkResult(event.detail)` says the same of an event you read.
