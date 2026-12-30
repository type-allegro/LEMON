// What a test asks the system about processes, and does to them, that Node cannot: which run, who runs
// below whom, how one is ended that is no child of the test, what a host takes, and on Windows a process
// that stands still, as SIGSTOP leaves one elsewhere.
//
// Windows gives the number of a process that ended to the next one within seconds, and a number alone has
// ended programs of the person. So a process has a name here, `<number>@<when it began>`, and nothing is
// done to one whose number has another beginning by now. Who has only a number says by when that process
// had it. Never end a process by `taskkill`, and never with `/T`: a stranger can have the number of a
// parent that ended long ago.
//
// Windows is asked through PowerShell, whose start alone takes most of a second: one stays open for a test
// file, and answers a question within some milliseconds. Linux is read in `/proc`, macOS with `ps`.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

const WINDOWS = process.platform === "win32";

/**
 * Starts a PowerShell that runs `Run` of the C# class `Helper` in `code`, which reads questions, one
 * line each with tabs between the words, and ends each answer with the line `end`. Resolves the lines.
 */
export function helper(code) {
  // C# 5, which is what the PowerShell of Windows has.
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${code}
'@
[Helper]::Run()`;
  let running = null;
  function open() {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "inherit"],
    });
    child.stdin.on("error", () => {});
    // It ends with its input, which closes when this process ends, and keeps nothing alive.
    for (const one of [child, child.stdin, child.stdout]) one.unref();
    return { child, lines: createInterface({ input: child.stdout })[Symbol.asyncIterator]() };
  }
  let last = Promise.resolve();
  /** One question at a time. */
  return (...words) => {
    const answer = last.then(async () => {
      running ??= open();
      const { child, lines } = running;
      child.stdout.ref();
      child.stdin.write(words.join("\t") + "\n");
      const found = [];
      for (;;) {
        const { value, done } = await lines.next();
        if (done) throw new Error("PowerShell ended before it answered.");
        if (value === "end") break;
        found.push(value);
      }
      child.stdout.unref();
      if (found.at(-1)?.startsWith("failed ")) throw new Error(found.at(-1));
      return found;
    });
    last = answer.catch(() => {});
    return answer;
  };
}

/** The part of a `Helper` that reads the questions: `Answer(words, say)` answers one. */
export const QUESTIONS = `
  public static void Run() {
    // A question waits for nobody else on a computer that is full of work.
    System.Diagnostics.Process.GetCurrentProcess().PriorityClass = System.Diagnostics.ProcessPriorityClass.High;
    var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    string line;
    while ((line = input.ReadLine()) != null) {
      try { Answer(line.Split('\\t'), output); }
      catch (Exception error) { output.Write("failed " + error.Message.Replace('\\n', ' ') + "\\n"); }
      output.Write("end\\n");
      output.Flush();
    }
  }`;

const ask = helper(`using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class Helper {
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int what, IntPtr buffer, int size, out int needed);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int what, IntPtr buffer, int size, out int needed);
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr process);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint rights, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long made, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr from, IntPtr to, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref int size);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string line, out int count);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
  // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, and what each deed needs besides.
  const uint LOOK = 0x101000, TERMINATE = 1, READ = 0x10 | 0x400, SUSPEND = 0x800;
  const uint RUNS = 258;

  class One {
    public int Pid, Parent, Threads, Handles;
    public long Made, Memory;
    public string Name;
    public string Id { get { return Pid + "@" + Made; } }
  }

  /** Every process that runs, in one look at the system: SYSTEM_PROCESS_INFORMATION of 64 bits. */
  static List<One> All() {
    int size = 1 << 20;
    for (;;) {
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        int needed;
        int status = NtQuerySystemInformation(5, buffer, size, out needed);
        if (status == unchecked((int)0xC0000004)) { size = Math.Max(needed, size) + (1 << 18); continue; }
        if (status != 0) throw new Exception("The processes cannot be read: " + status);
        var found = new List<One>();
        for (long at = buffer.ToInt64(); ;) {
          IntPtr one = new IntPtr(at);
          int length = Marshal.ReadInt16(one, 0x38) & 0xffff;
          var process = new One {
            Threads = Marshal.ReadInt32(one, 4),
            Made = Marshal.ReadInt64(one, 0x20),
            Name = length == 0 ? "" : Marshal.PtrToStringUni(Marshal.ReadIntPtr(one, 0x40), length / 2),
            Pid = (int)Marshal.ReadInt64(one, 0x50),
            Parent = (int)Marshal.ReadInt64(one, 0x58),
            Handles = Marshal.ReadInt32(one, 0x60),
            Memory = Marshal.ReadInt64(one, 0xC8),
          };
          if (process.Pid != 0) found.Add(process);
          int next = Marshal.ReadInt32(one, 0);
          if (next == 0) return found;
          at += next;
        }
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }

  /**
   * A handle of the process with this name, zero when it ended: another one can have its number. The latest
   * time at which it can have begun is for one of which only the number is known.
   */
  static IntPtr Open(string id, uint rights, long by = long.MaxValue) {
    string[] parts = id.Split('@');
    IntPtr process = OpenProcess(LOOK | rights, false, int.Parse(parts[0]));
    if (process == IntPtr.Zero) {
      // ERROR_ACCESS_DENIED: it runs, and is not ours to touch.
      if (Marshal.GetLastWin32Error() == 5 && rights != 0) throw new Exception("Windows refuses " + id);
      return process;
    }
    long made, exit, kernel, user;
    bool isIt = GetProcessTimes(process, out made, out exit, out kernel, out user)
      && (parts.Length == 1 ? made <= by : made == long.Parse(parts[1]))
      && WaitForSingleObject(process, 0) == RUNS;
    if (isIt) return process;
    CloseHandle(process);
    return IntPtr.Zero;
  }

  /**
   * Ends a process whose handle this is. Whether it still ran: one that is ending refuses it. Nobody can end
   * that one any sooner, and a computer full of work takes more than 5 s for its last steps.
   */
  static bool End(IntPtr process, string id) {
    if (TerminateProcess(process, 1)) return true;
    if (WaitForSingleObject(process, 30000) != RUNS) return false;
    throw new Exception("Windows did not end " + id);
  }

  /**
   * Ends all below a process, and itself too when that is asked. Each stands still first, so that it starts nobody
   * more, and is held until all have ended, so that no number among them gets to another one.
   */
  static List<string> EndBelow(string id, long by, bool itself) {
    var open = new Dictionary<string, IntPtr>();
    var ended = new List<string>();
    IntPtr top = Open(id, TERMINATE | SUSPEND, by);
    if (top == IntPtr.Zero) return ended;
    long made, exit, kernel, user;
    GetProcessTimes(top, out made, out exit, out kernel, out user);
    string first = id.Split('@')[0] + "@" + made, refused = "";
    NtSuspendProcess(top);
    open[first] = top;
    try {
      for (bool more = true; more;) {
        more = false;
        foreach (One one in Below(new[] { first })) {
          if (open.ContainsKey(one.Id)) continue;
          more = true;
          IntPtr process = IntPtr.Zero;
          try { process = Open(one.Id, TERMINATE | SUSPEND); }
          catch (Exception error) { refused = error.Message; }
          open[one.Id] = process;
          if (process != IntPtr.Zero) NtSuspendProcess(process);
        }
      }
      foreach (var one in open) {
        if (one.Value == IntPtr.Zero || (!itself && one.Key == first)) continue;
        // One that does not end must not keep the others from it: they stand still.
        try { if (End(one.Value, one.Key)) ended.Add(one.Key); }
        catch (Exception error) { refused = error.Message; }
      }
    } finally {
      if (!itself) NtResumeProcess(top);
      foreach (IntPtr process in open.Values) if (process != IntPtr.Zero) CloseHandle(process);
    }
    if (refused != "") throw new Exception(refused);
    return ended;
  }

  static string LineOf(IntPtr process) {
    int size = 65536 + 64, needed;
    IntPtr buffer = Marshal.AllocHGlobal(size);
    try {
      if (NtQueryInformationProcess(process, 60, buffer, size, out needed) != 0) return "";
      int length = Marshal.ReadInt16(buffer) & 0xffff;
      return length == 0 ? "" : Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer, 8), length / 2);
    } finally { Marshal.FreeHGlobal(buffer); }
  }

  static string[] WordsOf(string line) {
    if (line == "") return new string[0];
    int count;
    IntPtr list = CommandLineToArgvW(line, out count);
    if (list == IntPtr.Zero) return new string[0];
    try {
      var words = new string[count];
      for (int n = 0; n < count; n++) words[n] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(list, n * IntPtr.Size));
      return words;
    } finally { LocalFree(list); }
  }

  static bool Reads(IntPtr process, IntPtr from, IntPtr to, int size) {
    IntPtr read;
    return ReadProcessMemory(process, from, to, new IntPtr(size), out read) && read.ToInt64() == size;
  }

  /** The folder a process works in, as its own memory has it: PEB, ProcessParameters, CurrentDirectory. */
  static string FolderOf(IntPtr process) {
    int needed;
    IntPtr buffer = Marshal.AllocHGlobal(65536);
    try {
      if (NtQueryInformationProcess(process, 0, buffer, 48, out needed) != 0) return "";
      IntPtr peb = Marshal.ReadIntPtr(buffer, 8);
      if (!Reads(process, new IntPtr(peb.ToInt64() + 0x20), buffer, 8)) return "";
      IntPtr parameters = Marshal.ReadIntPtr(buffer);
      if (!Reads(process, new IntPtr(parameters.ToInt64() + 0x38), buffer, 16)) return "";
      int length = Marshal.ReadInt16(buffer) & 0xffff;
      IntPtr text = Marshal.ReadIntPtr(buffer, 8);
      if (length == 0 || !Reads(process, text, buffer, length)) return "";
      return Marshal.PtrToStringUni(buffer, length / 2).TrimEnd('\\\\');
    } finally { Marshal.FreeHGlobal(buffer); }
  }

  static string PathOf(IntPtr process) {
    var name = new StringBuilder(32768);
    int size = name.Capacity;
    return QueryFullProcessImageNameW(process, 0, name, ref size) ? name.ToString() : "";
  }

  static bool IsSame(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }

  /** Those of words that run, and all below them. A parent is older than its child. */
  static List<One> Below(ICollection<string> words) {
    var all = All();
    var left = new Stack<One>();
    foreach (One one in all)
      if (words.Contains(one.Id) || words.Contains(one.Pid.ToString())) left.Push(one);
    var found = new List<One>();
    while (left.Count > 0) {
      One parent = left.Pop();
      if (found.Contains(parent)) continue;
      found.Add(parent);
      foreach (One one in all)
        if (one.Parent == parent.Pid && one.Made >= parent.Made) left.Push(one);
    }
    return found;
  }

  /** The hosts of a data folder, the oldest first: one that found the lock of another ends soon. */
  static List<string> Serving(string root) {
    var hosts = All().FindAll(one => IsSame(one.Name, "lemonade-host.exe"));
    hosts.Sort((a, b) => a.Made.CompareTo(b.Made));
    var found = new List<string>();
    foreach (One one in hosts) {
      IntPtr process = Open(one.Id, 0);
      if (process == IntPtr.Zero) continue;
      string[] args = WordsOf(LineOf(process));
      CloseHandle(process);
      int at = Array.IndexOf(args, "--root");
      if (args.Length > 1 && args[1] == "serve" && at > 0 && at + 1 < args.Length && args[at + 1] == root)
        found.Add(one.Id);
    }
    return found;
  }

  /** Whether the process is the main one of a program and works in this folder: Chromium has many others. */
  static bool IsMain(string id, string file, string folder) {
    IntPtr process;
    // One of somebody else, which Windows does not let us read.
    try { process = Open(id, READ); } catch (Exception) { return false; }
    if (process == IntPtr.Zero) return false;
    try {
      return IsSame(PathOf(process), file) && !LineOf(process).Contains(" --type=") && IsSame(FolderOf(process), folder);
    } finally { CloseHandle(process); }
  }

  delegate bool EachWindow(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);

  /** The windows on the screen that a program showed since it is watched, each once; null is not its own. */
  static readonly Dictionary<string, string> shown = new Dictionary<string, string>();

  static void Watch(string file, string folder) {
    EachWindow look = (window, more) => {
      int pid;
      if (!IsWindowVisible(window)) return true;
      GetWindowThreadProcessId(window, out pid);
      string key = folder + "|" + window + "|" + pid;
      lock (shown) if (shown.ContainsKey(key)) return true;
      string own = IsMain(pid.ToString(), file, folder) ? pid + " " + window : null;
      lock (shown) shown[key] = own;
      return true;
    };
    for (;;) { EnumWindows(look, IntPtr.Zero); System.Threading.Thread.Sleep(5); }
  }

  static void Answer(string[] words, StreamWriter say) {
    IntPtr process;
    switch (words[0]) {
      case "watch": {
        var thread = new System.Threading.Thread(() => Watch(words[1], words[2]), 1 << 18);
        thread.IsBackground = true;
        thread.Start();
        break;
      }
      case "shown":
        lock (shown)
          foreach (var one in shown)
            if (one.Value != null && one.Key.StartsWith(words[1] + "|")) say.Write(one.Value + "\\n");
        break;
      case "hosts":
        foreach (One one in All())
          if (IsSame(one.Name, "lemonade-host.exe") && (process = Open(one.Id, 0)) != IntPtr.Zero) {
            say.Write(one.Pid + " " + LineOf(process) + "\\n");
            CloseHandle(process);
          }
        break;
      case "serving":
        foreach (string id in Serving(words[1])) say.Write(id + "\\n");
        break;
      case "windows": {
        string file = Path.GetFileName(words[1]);
        foreach (One one in All())
          if (IsSame(one.Name, file) && IsMain(one.Id, words[1], words[2])) say.Write(one.Id + "\\n");
        break;
      }
      case "name":
        foreach (One one in All()) if (one.Pid == int.Parse(words[1])) say.Write(one.Id + "\\n");
        break;
      case "all":
        foreach (One one in All()) {
          process = Open(one.Id, 0);
          string line = process == IntPtr.Zero ? "" : LineOf(process);
          if (process != IntPtr.Zero) CloseHandle(process);
          foreach (char c in "\\r\\n\\t") line = line.Replace(c, ' ');
          say.Write(one.Id + "\\t" + one.Parent + "\\t" + one.Name + "\\t" + line + "\\n");
        }
        break;
      case "below":
        foreach (One one in Below(new List<string>(words))) say.Write(one.Id + "\\n");
        break;
      case "still": {
        // One can have started another before it stood still itself.
        var still = new HashSet<string>();
        for (bool more = true; more;) {
          more = false;
          var first = new List<string>(words);
          first.AddRange(Serving(words[1]));
          foreach (One one in Below(first)) {
            if (!still.Add(one.Id)) continue;
            more = true;
            if ((process = Open(one.Id, SUSPEND)) == IntPtr.Zero) continue;
            NtSuspendProcess(process);
            CloseHandle(process);
          }
        }
        foreach (string id in still) say.Write(id + "\\n");
        break;
      }
      case "suspend":
      case "resume":
        if ((process = Open(words[1], SUSPEND)) == IntPtr.Zero) { say.Write("gone\\n"); break; }
        say.Write((words[0] == "suspend" ? NtSuspendProcess(process) : NtResumeProcess(process)) + "\\n");
        CloseHandle(process);
        break;
      case "end":
        // The handle keeps the number from being given to another one between the look and the deed.
        if ((process = Open(words[1], TERMINATE, long.Parse(words[2]))) == IntPtr.Zero) { say.Write("gone\\n"); break; }
        try { say.Write((End(process, words[1]) ? "ended" : "gone") + "\\n"); }
        finally { CloseHandle(process); }
        break;
      case "endBelow":
        foreach (string id in EndBelow(words[1], long.Parse(words[2]), words[3] == "itself")) say.Write(id + "\\n");
        break;
      case "runs":
        process = Open(words[1], 0);
        say.Write((process == IntPtr.Zero ? "gone" : "runs") + "\\n");
        if (process != IntPtr.Zero) CloseHandle(process);
        break;
      case "takes":
        foreach (One one in All())
          if (one.Id == words[1]) say.Write(one.Memory / 1024 + " " + one.Handles + " " + one.Threads + "\\n");
        break;
    }
  }
${QUESTIONS}
}`);

// ---- Linux and macOS ----------------------------------------------------------------------------

/** How many ticks of a second Linux counts for when a process began. */
const TICKS = 100;

/** What Linux says of every process. The other arguments are for a test. */
export function fromProc(folder = "/proc", now = Date.now()) {
  const text = (...path) => readFileSync(join(folder, ...path), "utf8");
  // Both numbers are cut to a tick: no process may seem younger than it is.
  const booted = now - Number(text("uptime").split(" ")[0]) * 1000 - 2000 / TICKS;
  return readdirSync(folder)
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const stat = text(pid, "stat");
        // The name of the program stands in brackets and can hold any letter.
        const [open, close] = [stat.indexOf("("), stat.lastIndexOf(")")];
        const fields = stat.slice(close + 2).split(" ");
        // It ended, and its parent did not look yet.
        if (fields[0] === "Z") return [];
        const one = {
          process: `${pid}@${fields[19]}`,
          pid: Number(pid),
          parent: Number(fields[1]),
        };
        const made = Math.floor(booted + (Number(fields[19]) * 1000) / TICKS);
        const words = text(pid, "cmdline").split("\0");
        // A program gives its first thread any name, as Node does. One of the system has no words.
        const name = basename(words[0]) || stat.slice(open + 1, close);
        return [{ ...one, made, name, command: words.join(" ").trim() }];
      } catch {
        return []; // It ended meanwhile.
      }
    });
}

/** What `ps` prints of every process, where there is no `/proc`. It counts whole seconds. */
export function fromPs(text) {
  const line = /^\s*(\d+)\s+(\d+)\s+([^\sZ]\S*)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/gm;
  return [...text.matchAll(line)].map(([, pid, parent, , began, command]) => {
    const made = Date.parse(began);
    const name = basename(command.split(" ")[0]);
    return {
      process: `${pid}@${made}`,
      pid: Number(pid),
      parent: Number(parent),
      made,
      name,
      command,
    };
  });
}

/** Every process that runs now, as `processes` gives them: Linux and macOS say it without a wait. */
export function table() {
  if (existsSync("/proc/uptime")) return fromProc();
  const args = ["-axo", "pid=,ppid=,state=,lstart=,command="];
  // The month of a date in English, and the letters of every language as they are: with "C" for all
  // of it, a Mac writes a folder with a Korean name in a notation of its own.
  const env = { ...process.env, LC_TIME: "C", LC_CTYPE: "UTF-8" };
  delete env.LC_ALL;
  return fromPs(spawnSync("ps", args, { encoding: "utf8", env, maxBuffer: 1 << 26 }).stdout);
}

/** The one of `all` that a name means, or a number that a process had at the time `by`. */
const meant = (all, id, by = Infinity) =>
  all.find(({ process, pid, made }) => process === id || (pid === id && made <= by));

/** Those of the names and numbers that run, and all below them. A parent is not younger than its child. */
function under(all, ids) {
  const found = new Set();
  const left = ids.map((id) => meant(all, id)).filter(Boolean);
  while (left.length > 0) {
    const parent = left.pop();
    if (found.has(parent)) continue;
    found.add(parent);
    left.push(...all.filter((one) => one.parent === parent.pid && one.made >= parent.made));
  }
  return [...found];
}

/** Sends a signal to a process of the table. Whether it was there. */
function signals({ pid }, signal) {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

function endUnder(id, by, itself) {
  const top = meant(table(), id, by);
  if (!top) return [];
  // One can have started another before it stood still itself.
  const still = new Map();
  for (let more = true; more;) {
    more = false;
    for (const one of under(table(), [top.process])) {
      if (still.has(one.process)) continue;
      signals(one, "SIGSTOP");
      still.set(one.process, one);
      more = true;
    }
  }
  if (!itself) still.delete(top.process);
  const ended = [...still.values()].filter((one) => signals(one, "SIGKILL"));
  if (!itself) signals(top, "SIGCONT");
  return ended.map(({ process }) => process);
}

// ---- on every system ----------------------------------------------------------------------------

/** From 1601, where Windows begins to count, to 1970, in milliseconds. */
const TO_1970 = 11_644_473_600_000n;
/** A time in the 100 ns of Windows, to the end of its millisecond. */
const ticks = (ms) =>
  ms === Infinity ? 2n ** 63n - 1n : (BigInt(Math.floor(ms)) + TO_1970 + 1n) * 10_000n - 1n;

/** An answer that has to be one of these words. */
async function does(what, words, ...expected) {
  const [said] = await ask(what, ...words);
  if (!expected.includes(said)) throw new Error(`${what} ${words[0]}: ${said}`);
  return said;
}

/** Gets PowerShell ready, so that the next question is answered within some milliseconds. */
export const ready = async () => void (WINDOWS && (await ask("nothing")));

/**
 * Every process that runs: `{ process, pid, parent, made, name, command }`. `process` is its name here,
 * `parent` the number of the one that started it, and `made` when it began, in ms as `Date.now()`.
 */
export async function processes() {
  if (!WINDOWS) return table();
  return (await ask("all")).map((line) => {
    const [id, parent, name, command] = line.split("\t");
    const [pid, began] = id.split("@");
    const made = Number(BigInt(began) / 10_000n - TO_1970);
    return { process: id, pid: Number(pid), parent: Number(parent), made, name, command };
  });
}

/** The name of the process that has this number now, null when none has. */
export async function nameOf(pid) {
  if (WINDOWS) return (await ask("name", pid))[0] ?? null;
  return meant(table(), pid)?.process ?? null;
}

/** Whether the process with this name runs. */
export async function isRunning(process) {
  if (WINDOWS) return (await does("runs", [process], "runs", "gone")) === "runs";
  return meant(table(), process) !== undefined;
}

/** Those of the processes that run, and all below them. */
export async function below(ids) {
  if (WINDOWS) return ask("below", ...ids);
  return under(table(), ids).map(({ process }) => process);
}

/**
 * Ends a process at once, by its name or by its number. With `by` it is ended only when it began at that
 * time or before: a time at which the number was known to be its own. Whether it still ran.
 */
export async function end(process, { by = Infinity } = {}) {
  if (WINDOWS) return (await does("end", [process, ticks(by)], "ended", "gone")) === "ended";
  const one = meant(table(), process, by);
  return one !== undefined && signals(one, "SIGKILL");
}

/** Ends all below a process at once, and with `itself` that one too. Answers the names of the ended. */
export async function endBelow(process, { by = Infinity, itself = false } = {}) {
  if (WINDOWS) return ask("endBelow", process, ticks(by), itself ? "itself" : "");
  return endUnder(process, by, itself);
}

// ---- on Windows alone ---------------------------------------------------------------------------

/** One line for each host that runs: its process ID and its command line. */
export const hostProcesses = async () => (await ask("hosts")).join("\n");

/** Lets a process stand still, or go on. A number will do for a child whose end this process hears. */
export const suspend = (process, what = "suspend") => does(what, [process], "0").then(() => {});

/** The names of the hosts that serve `root`, the oldest first. */
export const serving = (root) => ask("serving", root);

/** The names of the main processes of the program `file` that work in `folder`. */
export const windowsIn = (file, folder) => ask("windows", file, folder);

/**
 * Watches the screen for the windows of the program `file` that works in `folder`, until this process
 * ends. Resolves a function that answers each window that was to be seen since then, also for a moment.
 */
export async function watchesScreen(file, folder) {
  await ask("watch", file, folder);
  return () => ask("shown", folder);
}

/**
 * Lets the hosts of `root` and the children of this process with these numbers stand still, and all below
 * them, also what they start meanwhile. Answers which.
 */
export const haltAll = (root, pids) => ask("still", root, ...pids);

/** Lets a process stand still or go on that may have ended. */
export const halt = async (process, what) => (await does(what, [process], "0", "gone")) === "0";

/** Private memory in KiB, open handles and threads. */
export async function takes(process) {
  const [line] = await ask("takes", process);
  if (!line) throw new Error(`The process ${process} ended`);
  const [memory, files, threads] = line.split(" ").map(Number);
  return { memory, files, threads };
}
