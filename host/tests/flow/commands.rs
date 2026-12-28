//! F27: entry points using commander, yargs, argparse, clap and cobra; the impact of a helper
//! that one handler calls lists the command that reaches it, by name, and no other.
use crate::support::*;
use serde_json::json;

fn rig() -> Rig {
    Rig::new(&[
        // commander
        (
            "js/package.json",
            r#"{"name": "jexp", "bin": {"jexp": "cli.js"}}"#,
        ),
        (
            "js/cli.js",
            "const { Command } = require(\"commander\");\nconst { addHandler } = require(\"./handlers\");\n\nconst program = new Command();\nprogram.name(\"jexp\");\nprogram.command(\"add <amount>\").action(addHandler);\nprogram.command(\"list\").action(() => console.log(\"list\"));\nprogram.parse();\n",
        ),
        (
            "js/handlers.js",
            "const { checkLimit } = require(\"./limits\");\n\nfunction addHandler(amount) {\n  return checkLimit(Number(amount));\n}\n\nmodule.exports = { addHandler };\n",
        ),
        (
            "js/limits.js",
            "function checkLimit(n) {\n  return n < 10;\n}\n\nmodule.exports = { checkLimit };\n",
        ),
        // yargs
        (
            "yg/package.json",
            r#"{"name": "ycli", "bin": {"ycli": "src/cli.ts"}}"#,
        ),
        (
            "yg/src/cli.ts",
            "import yargs from \"yargs\";\nimport { sumHandler } from \"./sum\";\n\nyargs(process.argv.slice(2))\n  .command(\"sum <month>\", \"Sum a month\", () => {}, sumHandler)\n  .command(\"list\", \"List\", () => {}, () => {})\n  .parse();\n",
        ),
        (
            "yg/src/sum.ts",
            "import { total } from \"./math\";\n\nexport function sumHandler() {\n  return total([1]);\n}\n",
        ),
        (
            "yg/src/math.ts",
            "export function total(xs: number[]) {\n  return xs.length;\n}\n",
        ),
        // argparse
        (
            "py/pyproject.toml",
            "[project]\nname = \"pexp\"\n\n[project.scripts]\npexp = \"pexp.cli:main\"\n",
        ),
        ("py/pexp/__init__.py", ""),
        (
            "py/pexp/cli.py",
            "import argparse\n\nfrom pexp.cmds import run_add, run_report\n\n\ndef main():\n    parser = argparse.ArgumentParser(prog=\"pexp\")\n    sub = parser.add_subparsers()\n    add = sub.add_parser(\"add\")\n    add.set_defaults(func=run_add)\n    sub.add_parser(\"report\").set_defaults(func=run_report)\n    args = parser.parse_args()\n    args.func(args)\n",
        ),
        (
            "py/pexp/cmds.py",
            "from pexp.money import to_cents\n\n\ndef run_add(args):\n    return to_cents(args)\n\n\ndef run_report(args):\n    return []\n",
        ),
        (
            "py/pexp/money.py",
            "def to_cents(value):\n    return int(value)\n",
        ),
        // clap
        (
            "rs/Cargo.toml",
            "[package]\nname = \"rexp\"\nversion = \"0.0.0\"\nedition = \"2021\"\n\n[dependencies]\nclap = \"4\"\n",
        ),
        (
            "rs/src/main.rs",
            "mod add;\nmod limits;\n\nuse clap::{Parser, Subcommand};\n\n#[derive(Parser)]\n#[command(name = \"rexp\")]\nstruct Cli {\n    #[command(subcommand)]\n    command: Commands,\n}\n\n#[derive(Subcommand)]\nenum Commands {\n    Add { amount: u32 },\n    List,\n}\n\nfn main() {\n    let cli = Cli::parse();\n    match cli.command {\n        Commands::Add { amount } => add::run(amount),\n        Commands::List => println!(\"list\"),\n    }\n}\n",
        ),
        (
            "rs/src/add.rs",
            "use crate::limits::check;\n\npub fn run(amount: u32) {\n    check(amount);\n}\n",
        ),
        (
            "rs/src/limits.rs",
            "pub fn check(amount: u32) -> bool {\n    amount < 10\n}\n",
        ),
        // cobra
        ("go/go.mod", "module example.com/gexp\n\ngo 1.22\n"),
        (
            "go/main.go",
            "package main\n\nimport \"example.com/gexp/cmd\"\n\nfunc main() {\n\tcmd.Execute()\n}\n",
        ),
        (
            "go/cmd/root.go",
            "package cmd\n\nimport (\n\t\"github.com/spf13/cobra\"\n\n\t\"example.com/gexp/money\"\n)\n\nvar rootCmd = &cobra.Command{\n\tUse: \"gexp\",\n}\n\nvar addCmd = &cobra.Command{\n\tUse:  \"add [amount]\",\n\tRunE: runAdd,\n}\n\nvar listCmd = &cobra.Command{\n\tUse: \"list\",\n\tRun: func(c *cobra.Command, args []string) {},\n}\n\nfunc runAdd(c *cobra.Command, args []string) error {\n\tmoney.Cents(args[0])\n\treturn nil\n}\n\nfunc init() {\n\trootCmd.AddCommand(addCmd, listCmd)\n}\n\nfunc Execute() {\n\trootCmd.Execute()\n}\n",
        ),
        (
            "go/money/money.go",
            "package money\n\nfunc Cents(v string) int {\n\treturn len(v)\n}\n",
        ),
    ])
}

#[test]
fn f27_commands_that_reach_a_handlers_helper_by_name() {
    let rig = rig();
    let index = rig.indexed();
    let mut all: Vec<(String, String, String)> = index
        .graph
        .commands
        .iter()
        .map(|c| (c.name.clone(), c.entry.clone(), c.framework.clone()))
        .collect();
    all.sort();
    let row = |n: &str, e: &str, f: &str| (n.to_owned(), e.to_owned(), f.to_owned());
    assert_eq!(
        all,
        vec![
            row("gexp add", "go/main.go", "cobra"),
            row("gexp list", "go/main.go", "cobra"),
            row("jexp add", "js/cli.js", "commander"),
            row("jexp list", "js/cli.js", "commander"),
            row("pexp add", "py/pexp/cli.py", "argparse"),
            row("pexp report", "py/pexp/cli.py", "argparse"),
            row("rexp add", "rs/src/main.rs", "clap"),
            row("rexp list", "rs/src/main.rs", "clap"),
            row("ycli list", "yg/src/cli.ts", "yargs"),
            row("ycli sum", "yg/src/cli.ts", "yargs"),
        ]
    );

    rig.refresh(T0);
    for (path, symbol, name, entry, framework) in [
        (
            "js/limits.js",
            "checkLimit",
            "jexp add",
            "js/cli.js",
            "commander",
        ),
        (
            "yg/src/math.ts",
            "total",
            "ycli sum",
            "yg/src/cli.ts",
            "yargs",
        ),
        (
            "py/pexp/money.py",
            "to_cents",
            "pexp add",
            "py/pexp/cli.py",
            "argparse",
        ),
        (
            "rs/src/limits.rs",
            "check",
            "rexp add",
            "rs/src/main.rs",
            "clap",
        ),
        (
            "go/money/money.go",
            "Cents",
            "gexp add",
            "go/main.go",
            "cobra",
        ),
    ] {
        let impact = rig.impact(json!({"paths": [path], "symbols": [symbol]}), T0);
        assert_eq!(
            impact["commands"],
            json!([{"name": name, "entry": entry, "framework": framework}]),
            "{path} {symbol}: {}",
            impact["chain"]
        );
        assert_eq!(impact["inferences"][0]["args"]["command"], name);
        assert_eq!(impact["inferences"][0]["args"]["symbol"], symbol);
    }
}
