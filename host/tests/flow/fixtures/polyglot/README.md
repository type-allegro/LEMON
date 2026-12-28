# polyglot

Synthetic fixture of the LEMON code-flow tests: a Python package with a src layout, a Rust
workspace of two crates, a Go workspace of two modules, a TypeScript package with paths, a Python
backend whose files import each other by name (`api/`) and a Vite application whose
`tsconfig.json` only references other projects (`web/`).
