// Another program that has a file open and shares it with nobody, as editors, virus scanners and
// databases do on Windows: then it can be neither written nor renamed nor removed.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { QUESTIONS, helper } from "./processes.mjs";

/** Holds `path` open; `share` is what the others may do meanwhile (`None`, `Read`). */
export async function holdOpen(path, share = "Read") {
  const script =
    "$file = [IO.File]::Open($env:HELD, 'Open', 'Read', $env:SHARE); 'held'; [Console]::In.ReadLine()";
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, HELD: path, SHARE: share },
  });
  const gone = once(child, "exit");
  await Promise.race([
    once(child.stdout, "data"),
    gone.then(() => Promise.reject(new Error(`${path} could not be held`))),
  ]);
  return {
    /** Lets it go. */
    async stop() {
      child.stdin.end();
      await gone;
    },
  };
}

// One that takes many files, each for a moment: a scanner, an indexer, a backup.
const ask = helper(`using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
public static class Helper {
  /** What was held: how it went, how long, and the file. */
  static readonly List<string> held = new List<string>();

  /** Opens a file and lets it go after some milliseconds, on a thread that does nothing else. */
  static string Hold(string path, string share, int ms) {
    FileStream file;
    try { file = new FileStream(path, FileMode.Open, FileAccess.Read, share == "None" ? FileShare.None : FileShare.Read); }
    catch (FileNotFoundException) { return "missing"; }
    catch (DirectoryNotFoundException) { return "missing"; }
    // Somebody else has it, and does not share it so.
    catch (IOException) { return "busy"; }
    catch (UnauthorizedAccessException) { return "busy"; }
    lock (held) held.Add(ms + " " + share + " " + path);
    var thread = new Thread(() => { Thread.Sleep(ms); file.Dispose(); }, 1 << 17);
    thread.IsBackground = true;
    thread.Start();
    return "held";
  }

  /** Holds each file of a folder whose name fits as soon as whoever makes it lets it go. */
  static void Lurk(string folder, Regex names, string share, int ms, int within, HashSet<string> seen) {
    int end = Environment.TickCount + within;
    while (Environment.TickCount - end < 0) {
      string[] files;
      try { files = Directory.GetFiles(folder); } catch (IOException) { files = new string[0]; }
      foreach (string file in files)
        if (!seen.Contains(file) && names.IsMatch(Path.GetFileName(file)) && Hold(file, share, ms) == "held")
          seen.Add(file);
      Thread.Yield();
    }
  }

  static void Answer(string[] words, StreamWriter say) {
    switch (words[0]) {
      case "hold":
        say.Write(Hold(words[3], words[1], int.Parse(words[2])) + "\\n");
        break;
      case "lurk": {
        var names = new Regex(words[2]);
        // What is there already is no new file.
        var there = new HashSet<string>();
        if (Directory.Exists(words[1])) there.UnionWith(Directory.GetFiles(words[1]));
        var thread = new Thread(() => Lurk(words[1], names, words[3], int.Parse(words[4]), int.Parse(words[5]), there), 1 << 18);
        thread.IsBackground = true;
        thread.Start();
        break;
      }
      case "held":
        lock (held) foreach (string one in held) say.Write(one + "\\n");
        break;
    }
  }
${QUESTIONS}
}`);

/** Gets the program ready that holds files. */
export const readyToHold = () => ask("nothing");

/** Holds a file for `ms`. `held`, `busy` when another program has it open, or `missing`. */
export const holds = async (path, { share = "Read", ms }) =>
  (await ask("hold", share, ms, path))[0];

/**
 * Holds for `ms` each new file of `folder` whose name matches `names`, at the moment in which the program
 * that makes it lets it go, for the next `within` ms. It takes a processor for that time.
 */
export const lurks = (folder, names, { share = "Read", ms, within }) =>
  ask("lurk", folder, names.source, share, ms, within);

/** Every file that was held so far: `{ ms, share, path }`. */
export const heldSoFar = async () =>
  (await ask("held")).map((line) => {
    const [, ms, share, path] = /^(\d+) (\w+) (.*)$/.exec(line);
    return { ms: Number(ms), share, path };
  });
