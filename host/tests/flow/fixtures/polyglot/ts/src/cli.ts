import { run } from "@lib/run";
import type { Opts } from "./types";
import { format } from "@fmt";
import { readFileSync } from "node:fs";

const opts: Opts = { verbose: false };
console.log(format(run(readFileSync, opts)));
