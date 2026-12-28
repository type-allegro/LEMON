// The program that is started again when this one is gone (docs/desktop.md section 16.3): somebody started
// it while this one was closing, which held the lock and could not show the call any more. Pure.
import { wordsForNext, type Called } from "./arguments.ts";

export class Next {
  private call: Called | null = null;
  private isWanted = false;
  private isNever = false;

  /**
   * The program was started, for a conversation that called or by the person. The last call is shown,
   * which the slower program can be of an earlier one than.
   */
  wants(call: Called | null): void {
    this.isWanted = true;
    if (call && call.at >= (this.call?.at ?? 0)) this.call = call;
  }

  /** The person ended LEMON after that: what was wanted before does not count any more. */
  forget(): void {
    this.isWanted = false;
    this.call = null;
  }

  /** The system ends the session: nothing starts any more. */
  never(): void {
    this.isNever = true;
  }

  /** What to start it with, from the `words` of this one. Null when nothing is to start. */
  words(words: readonly string[]): string[] | null {
    return this.isWanted && !this.isNever ? wordsForNext(words, this.call) : null;
  }
}
