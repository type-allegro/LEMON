// How an update and a removal say to the page what kept them (docs/desktop.md section 10.2): by a code
// of ui/l10n/host.json, with the English of it.
import type { Coded } from "../../shared/journal.ts";
import { HostError, type ErrorKind } from "../host/client.ts";
import { inWords } from "../host/refusal.ts";

export const coded = (code: string, text: string, args: Coded["args"] = {}): Coded => ({
  code,
  args,
  text,
});

/** The answer to an action that is not done. */
export const refusal = (kind: ErrorKind, { code, args, text }: Coded): HostError =>
  new HostError(kind, inWords(code, text, args), false, code, args);

/** Why something that was begun did not come to its end. */
export class Failure extends Error {
  readonly why: Coded;
  constructor(why: Coded, cause?: unknown) {
    super(why.text, { cause });
    this.name = "Failure";
    this.why = why;
  }
}
