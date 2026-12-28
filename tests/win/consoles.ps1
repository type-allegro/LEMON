# Lists the console windows that appear while it runs, also those that are there for a moment only.
# It writes "ready", then one line of JSON for each new window, and ends when its input does.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Consoles
{
    delegate void Told(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time);
    delegate bool Each(IntPtr window, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    struct Message { public IntPtr window; public uint id; public IntPtr w; public IntPtr l; public uint time; public int x; public int y; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry
    {
        public uint size; public uint usage; public uint pid; public IntPtr heap; public uint module; public uint threads;
        public uint parent; public int priority; public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
    }

    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, Told told, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Message message, IntPtr window, uint first, uint last, uint remove);
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string title);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int most);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int most);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr list, ref Entry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr list, ref Entry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    class Seen { public string kind; public string title = ""; public uint pid; public bool visible; }

    static readonly HashSet<string> Kinds = new HashSet<string> { "ConsoleWindowClass", "PseudoConsoleWindow", "CASCADIA_HOSTING_WINDOW_CLASS" };
    static readonly HashSet<IntPtr> Before = new HashSet<IntPtr>();
    static readonly Dictionary<IntPtr, Seen> New = new Dictionary<IntPtr, Seen>();
    // Of processes that ended too: who started the owner of a window is asked later.
    static readonly Dictionary<uint, KeyValuePair<uint, string>> Processes = new Dictionary<uint, KeyValuePair<uint, string>>();
    static bool counting;

    static void Look(IntPtr window)
    {
        if (window == IntPtr.Zero || Before.Contains(window)) return;
        var kind = new StringBuilder(64);
        if (GetClassName(window, kind, 64) == 0 || !Kinds.Contains(kind.ToString())) return;
        if (!counting) { Before.Add(window); return; }
        Seen seen;
        if (!New.TryGetValue(window, out seen)) New[window] = seen = new Seen { kind = kind.ToString() };
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        if (pid != 0) seen.pid = pid;
        seen.visible |= IsWindowVisible(window);
        var title = new StringBuilder(512);
        if (GetWindowText(window, title, 512) > 0) seen.title = title.ToString();
    }

    static void LookAtAll()
    {
        EnumWindows((window, data) => { Look(window); return true; }, IntPtr.Zero);
        // A window that only takes messages is no child of the desktop.
        foreach (var kind in Kinds)
            for (var at = IntPtr.Zero; (at = FindWindowEx(new IntPtr(-3), at, kind, null)) != IntPtr.Zero;) Look(at);
    }

    static void LookAtProcesses()
    {
        var list = CreateToolhelp32Snapshot(2, 0);
        if (list == new IntPtr(-1)) return;
        var entry = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
        for (var more = First(list, ref entry); more; more = Next(list, ref entry))
            Processes[entry.pid] = new KeyValuePair<uint, string>(entry.parent, entry.name);
        CloseHandle(list);
    }

    static string Text(string text)
    {
        var made = new StringBuilder("\"");
        foreach (var c in text)
            if (c < ' ' || c == '"' || c == '\\') made.AppendFormat("\\u{0:x4}", (int)c); else made.Append(c);
        return made.Append('"').ToString();
    }

    public static void Watch()
    {
        Told told = (hook, what, window, part, child, thread, time) => { if (part == 0) Look(window); };
        // From the creation of a window to its appearance.
        SetWinEventHook(0x8000, 0x8002, IntPtr.Zero, told, 0, 0, 0);
        LookAtAll();
        LookAtProcesses();
        counting = true;
        Console.Out.WriteLine("ready");
        Console.Out.Flush();
        var ended = false;
        var input = new Thread(() => { Console.In.ReadToEnd(); ended = true; });
        input.IsBackground = true;
        input.Start();
        for (var round = 0; !ended; round++)
        {
            Message message;
            while (PeekMessage(out message, IntPtr.Zero, 0, 0, 1)) { }
            LookAtAll();
            if (round % 4 == 0) LookAtProcesses();
            Thread.Sleep(1);
        }
        LookAtAll();
        GC.KeepAlive(told);
        foreach (var seen in New.Values)
        {
            var above = new List<string>();
            var pid = seen.pid;
            KeyValuePair<uint, string> process;
            while (above.Count < 12 && Processes.TryGetValue(pid, out process))
            {
                above.Add("{\"pid\":" + pid + ",\"name\":" + Text(process.Value) + "}");
                if (process.Key == pid) break;
                pid = process.Key;
            }
            Console.Out.WriteLine("{\"kind\":" + Text(seen.kind) + ",\"title\":" + Text(seen.title) + ",\"pid\":" + seen.pid
                + ",\"visible\":" + (seen.visible ? "true" : "false") + ",\"above\":[" + string.Join(",", above) + "]}");
        }
        Console.Out.Flush();
    }
}
'@
[Consoles]::Watch()
