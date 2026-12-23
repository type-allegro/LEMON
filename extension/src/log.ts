// The output channel "LEMON".
import * as vscode from "vscode";
import { inEnglish } from "./refusal";

export class Log implements vscode.Disposable {
  readonly channel: vscode.OutputChannel;

  constructor() {
    this.channel = vscode.window.createOutputChannel("LEMON");
  }

  line = (text: string): void => {
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, "0");
    this.channel.appendLine(
      `[${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}] ${inEnglish(text)}`,
    );
  };

  show(): void {
    this.channel.show(true);
  }

  dispose(): void {
    this.channel.dispose();
  }
}
