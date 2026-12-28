# What programs that run tests write

The outputs that `check.failed` is tried with (docs/desktop.md section 14.8). Every folder holds one
program: a small made-up project (`project/`) whose tests fail on purpose, and what the program wrote
about it. The folder of the project is `/home/user/notes` in all of them; nothing else was changed in
those that were run.

| Folder   | Where the output is from                                                       |
| -------- | ------------------------------------------------------------------------------ |
| `node`   | Node 24.21.0: `node --test --test-reporter=spec` and `--test-reporter=tap`     |
| `vitest` | vitest 5.1.2: `npx vitest run`, and `total.test.ts` alone with `FORCE_COLOR=1` |
| `cargo`  | cargo 1.100.0: `cargo test --offline --no-fail-fast`                           |
| `jest`   | Not run. Written by hand in the form of jest 29                                |
| `pytest` | Not run. Written by hand in the form of pytest 8                               |
| `go`     | Not run. Written by hand in the form of Go 1.22                                |

The three that were not run are not on the computer these files were made on. Their outputs follow what
their documentation describes, written without a network, so no real run has confirmed them. Whoever
has one of the programs replaces the file with the real output and runs
`node --test tests/app/checks.test.mjs`.

No test runner of this repository looks into these folders.
