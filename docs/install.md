# Installing LEMON (alpha)

LEMON is a desktop app with its own local host program. It needs no account, no development server and no model sign-in to open, edit and save blueprints. Nothing is installed system-wide: the app is one folder, and your projects are in one data folder.

## What you need

- Windows 10 or 11 (x64), or a 64-bit Linux desktop with glibc and X11 or XWayland.
- About 400 MB of free disk space.
- Optional, only for real agent runs: the `claude` or `codex` command line, installed and signed in by you. LEMON never asks for a key and stores none.

## Check the download

Each archive has a `.sha256` file beside it.

- Windows (PowerShell): `Get-FileHash .\LEMON-<version>-windows-x64.zip -Algorithm SHA256` and compare with the file.
- Linux: `sha256sum -c LEMON-<version>-linux-x64.tar.gz.sha256`

## Install and start

- **Windows:** extract the zip to a folder inside your user profile, for example `%LOCALAPPDATA%\Programs`, and start `LEMON.exe`. Windows may ask before it runs a program that is not signed; this alpha is not signed.
- **Linux:** `tar -xzf LEMON-<version>-linux-x64.tar.gz`, then start `./LEMON-<version>-linux-x64/lemon`.

The folder may be anywhere, also in a path with spaces or non-English characters. `lemon-build.json` in the folder names the commit the package was built from and the SHA-256 of the host program and the app files. `THIRD-PARTY-NOTICES.txt` beside it names every third-party program in the package (npm packages, Rust crates, Electron and Chromium) with its version and licence and the text of its licence files; its SHA-256 is listed in `lemon-build.json` too.

## Where your data is

| System  | Data folder                                          |
| ------- | ---------------------------------------------------- |
| Windows | `%APPDATA%\LEMON`                                    |
| Linux   | `$XDG_CONFIG_HOME/LEMON`, normally `~/.config/LEMON` |

Set the environment variable `LEMON_DATA_DIR` to use another folder. On Windows it must be inside your user profile. The host gives its key files, pairing files and link log an access list of their own: full control for you, SYSTEM and Administrators, and no inherited entry. The folders keep the rules they inherit, so other accounts that your profile admits may still list them and read the rest of the data folder. A key file that an older version made gets its list the next time LEMON starts. On a drive that keeps no access lists (not NTFS or ReFS) the files are written without one. On Linux the host keeps its folder private to your user (mode 0700).

Inside the data folder, `host` belongs to the host program and the rest belongs to the window (size, position, the list of remote hosts and Chromium's own files).

- `host/store` holds your projects and their history.
- `host/runs` holds the working folders of agent runs.
- `host/identity` and `host/local` hold keys, and `host/owner.lock` marks which program uses the folder. While the host runs on Linux, `host/host.sock` is its socket.

The host writes no log file, and neither does LEMON's window. The host identity key in `host/identity` is a secret: do not copy it to another person.

Chromium's own files in the data folder (for example the `LOG` files under `Local Storage` and `Session Storage`) hold the full path of the data folder, which may include your user name. Chromium's cache of compiled code, the folder `Code Cache`, also holds the full path of the folder LEMON was extracted into. These files stay on this computer: LEMON never exports or sends them, and an exported blueprint does not contain them. If you copy the data folder to another computer, leave `Code Cache` out or delete it first: LEMON makes it again.

## The Linux process sandbox

Chromium isolates the window's page in an operating system sandbox. Some systems, for example Ubuntu 24.04 and later with default settings, refuse the unprivileged user namespaces that this needs. The `lemon` start script tests for that. When the test fails it starts the app without the OS sandbox and the status bar shows "OS sandbox off" for as long as the app runs. The page still has no Node, shell or file access: it can only reach the host through a fixed list of requests, and the host checks every one of them again.

To get the OS sandbox on such a system, the administrator can allow user namespaces for this program (an AppArmor profile for the `lemon-bin` path) or make `chrome-sandbox` in the app folder owned by root with mode 4755. LEMON never changes these settings itself.

## Real agent runs (optional)

A run can give a task to the `claude` or `codex` command line that you installed and signed in to. LEMON starts it with no tools and no permissions, passes it one packet of text and reads one answer. It uses the subscription login of that command line and refuses a login by API key.

- LEMON finds the command on `PATH`. When its login store is not in the default place, set `CLAUDE_CONFIG_DIR` or `CODEX_HOME` before you start LEMON, as you do for the command line itself.
- To turn real providers off on a computer, start LEMON with the environment variable `LEMON_EXTERNAL_PROVIDERS=off`. A task for `claude` or `codex` then fails at once with "External providers are turned off on this host." and starts nothing. The built-in stand-in worker still runs.

## Closing and background work

Closing the last window stops the host when it has no active run. A host with active runs keeps running, so that work continues; start LEMON again to see it.

## Remove

1. Close LEMON.
2. Delete the app folder.
3. Delete the data folder if you also want to remove your projects. This cannot be undone. Export a blueprint first (File, Export Blueprint) if you want to keep it.

LEMON itself writes nothing else: no registry entries, services, start menu entries or files in system folders.

On Windows LEMON starts its host program itself and runs no Windows PowerShell. Earlier alpha builds started the host program through Windows PowerShell, which made one file in your profile after a few starts: `%LOCALAPPDATA%\Microsoft\Windows\PowerShell\StartupProfileData-NonInteractive`. It is a cache of compiled code that Windows PowerShell uses to start faster. LEMON does not own it, it holds no project data, and every program that runs Windows PowerShell may make it. Delete it with the app folder if you like; Windows PowerShell makes it again when it needs it.

On Windows the Save dialog of File > Export Blueprint is the system's own. It keeps Explorer's icon and thumbnail caches in your profile: `%LOCALAPPDATA%\Microsoft\Windows\Explorer\iconcache_*.db` and `thumbcache_*.db`. LEMON does not own them, they hold no project data, and a profile that has been used already has them.

On Linux the system libraries that the window uses make their usual shared files in your home folder. LEMON does not own them, they hold no project data, and other programs use them too. Seen on a fresh start:

- `~/.cache/fontconfig`: a cache of the installed fonts.
- `~/.cache/mesa_shader_cache`: a cache of compiled graphics shaders.
- `~/.local/share/pki/nssdb`: the shared certificate store of the NSS security library.
- `~/.config/gtk-3.0`: made by the GTK file dialog, after the first time you export.
- `$XDG_RUNTIME_DIR/dconf/user` (usually `/run/user/<your user number>/dconf/user`): made by GTK's settings library; a desktop session already has it.
- `~/.cache/glycin`: made by GTK's image loaders when the file dialog draws its icons. While the dialog is open, GTK runs those loaders as short helper programs of its own (`bwrap`, `glycin-svg`, `glycin-image-rs`). They end when the dialog closes.

They are not needed after removal and are made again by any program that needs them. Delete them only if you know that no other program of yours uses them.

While the Save dialog of File > Export Blueprint is open, the export waits in a temporary file whose name starts with `.org.chromium.Chromium.`, in the folder the dialog starts in (your home folder when you have no Downloads folder). When you save, it is moved to the place you chose.

## Recover

- **The window does not open or shows "LEMON could not start".** Start it again. If it stays, check that the app folder is complete (compare `lemon-build.json` with the files) and that the data folder is yours and writable. "The data folder cannot be created or written" names the folder LEMON could not use: fix its permissions, or set `LEMON_DATA_DIR` to another folder. Close that message and LEMON ends.
- **No window opens and there is no message.** LEMON keeps no log file. On Linux, start it from a terminal (`./LEMON-<version>-linux-x64/lemon`) and read what it prints there. Copy the last lines when you ask for help.
- **A project is listed as damaged.** LEMON never repairs or overwrites a damaged project on its own. The other projects stay usable. Keep the data folder as it is and restore that project from your own backup or from an exported blueprint.
- **After a crash or power loss.** Start LEMON. Every saved change is one complete revision: a change is either there entirely or not at all. A run that was in progress is shown as interrupted and is not restarted until you decide.
- **Back up.** Close LEMON and copy the data folder. To move to another computer, copy `host/store` only and let the new computer create its own identity key.
- **Start over.** Close LEMON and rename the data folder. LEMON starts empty and the old folder stays untouched.
