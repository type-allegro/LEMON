# Installing LEMON

## What you need

- Linux x64 with glibc 2.34 or later and a desktop, Windows 10 or 11 x64, or macOS 13 or later.
- About 450 MB of free space, and the same again for a moment while a version replaces another.
- Claude Code, Codex or Cursor, installed and signed in. LEMON uses their sign-in, asks for no key and keeps none.

LEMON is installed for one person. No administrator is needed.

## Linux

Paste this line into a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/type-allegro/LEMON/main/get-lemon.sh | sh
```

It downloads the newest package from the public repository, checks it against its SHA-256, installs it and starts LEMON when a desktop is there.

On a computer without `curl`, such as a new Ubuntu, `wget` does the same:

```sh
wget -qO- https://raw.githubusercontent.com/type-allegro/LEMON/main/get-lemon.sh | sh
```

To install it yourself, download the package and its `.sha256` from a release, then:

```sh
sha256sum -c lemonade-<version>-linux-x64.tar.gz.sha256
tar -xzf lemonade-<version>-linux-x64.tar.gz
sh lemonade-<version>-linux-x64/install.sh
```

The program goes to `~/.local/opt/lemonade`. Its entry in the list of apps and its icons go to `$XDG_DATA_HOME`, normally `~/.local/share`. The unpacked folder can be deleted then. `install.sh` ends with 0, or with 1 when nothing was changed.

## Windows

Start `lemonade-<version>-windows-x64-setup.exe` and choose `Install`. The program goes to `%LOCALAPPDATA%\Programs\lemonade`, and LEMON is in the Start menu and in the list of installed apps.

The program is not signed, so Windows asks before it starts:

- **The browser keeps the download back.** Choose `Keep` in its list of downloads.
- **"Windows protected your PC".** Choose `More info`, then `Run anyway`.
- **Smart App Control** of Windows 11 starts no program that is unknown and not signed, and offers no way past. LEMON runs only where it is off (Windows Security, App & browser control).

To compare the file with its `.sha256` first, in PowerShell: `Get-FileHash lemonade-<version>-windows-x64-setup.exe`.

`--quiet` installs without a window. Setup and `uninstall.exe` return these exit codes:

| Code | Meaning                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| 0    | done                                                                                                        |
| 1    | a folder could not be written or there is not enough free space, nothing was changed                        |
| 2    | removed, but something is left, which the output names                                                      |
| 3    | the file is damaged                                                                                         |
| 4    | LEMON is open and does not close, a file or folder of it is in use, or its background program does not stop |
| 5    | the folder is not LEMON's, or LEMON is not installed                                                        |
| 6    | wrong arguments                                                                                             |
| 7    | cancelled in the window                                                                                     |

## macOS

Open `lemonade-<version>-macos-<arch>.dmg` and drag LEMON to `Applications`, or to a folder `Applications` in your home folder. `arm64` is for Apple's processors, `x64` for Intel's.

The app is not signed with a certificate of Apple, so macOS refuses the first start of a copy that was downloaded. Close the message, open System Settings, Privacy & Security, and choose `Open Anyway` beside the name LEMON. macOS asks for your password once. An image that was built on the same Mac opens without this.

## First start

LEMON asks for the mode, Lite or Pro, and shows the agents it found with the settings files it would change. `Connect and open` writes them.

Codex asks once whether it may run the new hooks before `$lemon app` works. Start Codex in a terminal and choose `Trust all` when it asks, or type `/hooks` and trust LEMON's four hooks there. Until then, LEMON shows `Codex does not run LEMON's hook yet` under the title bar, and Settings, Agents says the same beside Codex.

In Cursor, reload any window that was open before connecting so it runs the new hooks. Cursor asks for permission itself, so LEMON can only deny a command or pass it on with `Go on in Cursor`. The first call in a project writes `.cursor/rules/lemonade.mdc` and hides it from git in `.git/info/exclude`.

After that, `/lemon app` in Claude Code or Cursor and `$lemon app` in Codex open the window with that conversation. A project that was called once connects the conversations that start in it later by themselves, without opening the window; Settings, Agents has the switch `Connect new conversations` for each project. Mode and connections can be changed in the settings.

The desktop apps read the same settings files. In the Code tab of the Claude desktop app, type `/lemon app` as in a terminal. In the ChatGPT desktop app, trust the hooks at `Review hooks` or in Settings, Hooks, then type `@`, choose `lemon` and write `app` behind it.

Settings folders that `CLAUDE_CONFIG_DIR` or `CODEX_HOME` names are found too, and listed with the files.

Closing LEMON stops no agent. What a conversation asked in its window is asked in the conversation itself then. A task that was started in LEMON goes on, and what it asks waits until LEMON is open again.

## A newer version

LEMON asks the public repository for a newer version at its start and once a day. When there is one, a line under the title bar says `LEMON <version> is here`. On Linux and Windows, `Update and restart` downloads the package of this system, checks it against its SHA-256 and replaces the program. On macOS the line has `Download`, which opens the page of the release. The button is off while a task that was started in LEMON runs. When the new version cannot be installed, the old one starts again and says so. Settings, General turns the looking off and has `Look now`.

By hand, on Linux and Windows, install it over the old one in the same way. An open LEMON is closed first. The new version takes the place of the old one in one step, and an installation that is cut off leaves the old one working.

On macOS, close LEMON first, open the new `.dmg`, and drag LEMON over the old one in Finder. LEMON does not close itself and does not replace the old version in one step there. When the new version starts, it updates its background program in the data folder.

Records and settings stay.

## Removing

Settings, About ends with `Remove LEMON…`. It names what goes, has the check box `Delete the records too` with the size of your records, and asks once. Then it closes LEMON and removes it. It is off while a task that was started in LEMON runs.

Without the window:

- **Linux:** `sh ~/.local/opt/lemonade/uninstall.sh`, with `--with-data` to remove your records too. It ends with 0, with 1 when nothing was changed, and with 2 when something is left, which it names.
- **Windows:** Settings, Apps, Installed apps, LEMON, `Uninstall`. In the window that opens, `Remove my records too` removes your records with the program. A conversation that is still open holds one program file of LEMON: the window names it, and you can delete it when the conversation is closed. Without a window: `uninstall.exe --quiet` in the program's folder, with `--with-data` for the records.
- **macOS:** type the lines below (use `~/Applications/LEMON.app` if you placed LEMON there), then move LEMON to the bin. To remove your records too, delete the folder named in the next section after these lines and not before: LEMON reads there in which projects Cursor has its rule. If you set `LEMONADE_ROOT`, set it for these lines as well.

  ```sh
  cd /Applications/LEMON.app/Contents
  MacOS/lemonade-app --quit
  Resources/bin/lemonade-host stop
  MacOS/lemonade-app --disconnect
  ```

Removing closes LEMON, stops its background program and takes its entries out of the settings of Claude Code, Codex and Cursor. A settings file that could not be changed is named, and the rest is removed all the same.

## Another computer

Two computers with LEMON can be paired. A repository that both have is then one project in the window of either, with the conversations, requests and changes of the other computer beside its own.

1. On one computer open Settings, Computers and choose `Add a computer`. It shows an address and a code of eight letters, for ten minutes.
2. On the other computer open the same page, choose `Enter a code` and type both.

The two connect directly, so each has to reach the other at an IPv4 address: one of a tailnet is offered before a private one. The code is taken on a port from 47110 to 47117, and after that each computer serves the other on a port from 47100 to 47107. A firewall has to let these through.

Without `Stay reachable` a computer is seen only while its LEMON is open. With it, LEMON's background program starts when you sign in, without a window. `Remove` forgets a computer on this side, and the other one keeps this one until it is removed there too.

## Where your data is

| System  | Folder                                                        |
| ------- | ------------------------------------------------------------- |
| Linux   | `$XDG_DATA_HOME/lemonade`, normally `~/.local/share/lemonade` |
| Windows | `%LOCALAPPDATA%\lemonade`                                     |
| macOS   | `~/Library/Application Support/lemonade`                      |

Everything LEMON keeps is in this folder: records, settings, the background program and the files of Chromium. The variable `LEMONADE_ROOT` names another folder. The key in `identity/` is a secret of this computer.

The libraries of a Linux desktop keep things of their own in your home folder, for every program: `~/.cache/fontconfig`, `~/.cache/mesa_shader_cache`, `~/.cache/dconf` and `~/.config/ibus`.

macOS keeps a settings file of its own for every app that ran: `~/Library/Preferences/com.type-allegro.lemonade.plist`. None of your records is in it, and `defaults delete com.type-allegro.lemonade` removes it.

## Chromium's sandbox on Linux

Some systems, Ubuntu 24.04 and later among them, refuse the user namespaces that Chromium's sandbox needs. `lemonade-app` tests for that and then starts without this sandbox. The page still reaches nothing but the fixed list of requests that the window program checks. To have the sandbox there, an administrator can allow user namespaces for `~/.local/opt/lemonade/lemonade-bin` in an AppArmor profile, or give `chrome-sandbox` in the same folder to root with mode 4755. The second has to be done again after each new version.

## When something does not work

- **A settings file of an agent could not be written.** The window names the file and the reason, and what repairs it: `Try again` for a file that was busy, `Make it writable` for one of yours that may not be written, and `Open it` for one that cannot be read as its format, which the window then shows at the place, with `Edit` and `Save`.
- **An older LEMON does not end.** The window says so and has `End it`. It asks once, names the process and what ends with it, and then starts its own.
- **The package is not complete, or a file is damaged.** Compare it with its `.sha256`, and download or unpack it again.
- **LEMON is open and cannot be replaced or removed.** Close its window. On Windows the message names the file or folder that is in use.
- **The window says that the background program is missing.** The program's folder is not complete. Install LEMON again.
- **LEMON cannot create or write its data folder.** Correct the permissions of the folder that the message names, or set `LEMONADE_ROOT`.
- **No window opens.** Start the program in a terminal and read what it prints: `~/.local/opt/lemonade/lemonade-app` on Linux, `%LOCALAPPDATA%\Programs\lemonade\lemonade-app.exe` on Windows, `/Applications/LEMON.app/Contents/MacOS/lemonade-app` on macOS (or the same below `~/Applications`). `logs/window.log` in the data folder says what happened, too.
- **A copy of the records.** Close LEMON first. Its background program goes on for 10 s after that, and for as long as a task that was started in LEMON runs. With `Stay reachable` on it does not end, so turn that off first. Copy the data folder once `bin/lemonade-host status` in it (`bin\lemonade-host.exe status` on Windows) says `The LEMON host is not running.`

## Building the packages

Git, Node 24.13 or later, Rust 1.96 or later and a C compiler, on Windows the C++ build tools of Visual Studio. In the folder of the repository:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm exec -- install-electron
node scripts/package.mjs
```

The package of this system is in `out/` then, as a folder and as one file with a `.sha256` beside it. In it, `lemonade-build.json` names the commit and the SHA-256 of every other file in the package, except on macOS what the last signature writes (`LEMON.app/Contents/MacOS/lemonade-app` and `LEMON.app/Contents/_CodeSignature/CodeResources`) and the two guides at the top of the disk image. `THIRD-PARTY-NOTICES.txt` names the programs of others with their licences. Two builds of one commit with the same tools give the same file on Linux and for Windows. An image of macOS holds the time it was made.

Linux also builds the package for Windows. It needs mingw-w64, Rust's target and Electron for Windows, which the third line fetches once:

```sh
sudo apt install gcc-mingw-w64-x86-64
rustup target add x86_64-pc-windows-gnu
node scripts/package/electron.mjs fetch windows-x64
node scripts/package.mjs --target windows-x64
```

On Linux, `node scripts/package/check.mjs` builds the Linux package and, when the Windows tools, `wine` and `xvfb-run` are installed, the Windows package too. It tries them in folders of their own below `target/`: installed, opened, replaced and removed on Linux, and installed, replaced and removed with a stand-in window under `wine` for Windows.

On a Mac it builds the package of that Mac and tries it with a home folder of its own: what the package and the disk image hold, the signature, and the app copied from the image into a folder of apps, opened, connected to stand-ins for the agents and removed with the lines of "Removing". The window appears on the screen of the Mac for a moment.

## What to check by hand

The tests run on Linux without a desktop and with wine, and on a Mac with stand-ins for the agents. These steps need the real system.

### A Linux desktop

1. Install LEMON and open the list of apps. LEMON is there with its yellow icon.
2. Open it from there. The dock or panel shows the same icon and the name LEMON, not a second entry.
3. Pin it, close it and open it from the pin.
4. Leave it open and run `install.sh` again. The window closes, and LEMON opens again from the pin.
5. Run `uninstall.sh`. The entry is gone from the list of apps.

### Windows

1. Download the setup program with a browser and start it. The steps under "Windows" above lead past the warnings.
2. The window is in the language of Windows, its texts are not cut off, and its icon is sharp at 100% and at 150%. No question for an administrator appears.
3. Choose `Install`. The progress moves to the end. Choose `Open LEMON`. LEMON opens with its icon in the taskbar.
4. Look for LEMON in the Start menu, and in Settings, Apps, Installed apps, with its icon, version, size and TYPE-ALLEGRO. `Get-StartApps LEMON` in PowerShell shows the AppID `lemonade`.
5. Let a request come while LEMON is not in front. Its notification carries the name and the icon of LEMON. Click it in the notification centre: LEMON comes to the front with the request. Answer it: the notification is gone. Do the same once after closing LEMON: the click starts it.
6. Leave LEMON open and start the setup program again. LEMON closes and is replaced.
7. Connect Claude Code, close LEMON and type `/lemon app` in a conversation. The window opens.
8. Remove LEMON in the list of installed apps, once without and once with your records. The Start menu entry, the program's folder and, a few seconds later, `lemonade-uninstall-….exe` in `%TEMP%` are gone. No settings file of an agent names lemonade. The registry has no key `{CC12FCAB-6BEC-42F8-A445-CF393B53E343}` below `HKCU\Software\Classes\CLSID`, and below `HKCU\Software\Microsoft\Windows\CurrentVersion` no key `lemonade` in `Uninstall`, `Notifications\Settings` and `PushNotifications\Backup`.
9. Do steps 3 and 8 as a user whose name has a space and Korean letters.

### A Mac

`node scripts/package/check.mjs` does what steps 1, 3 and 9 ask and looks into the image of step 2. The look of the image and of the app, a real agent, a notification and a second Mac are left for a person.

1. Build the package with the three lines above and check it:

   ```sh
   cd out
   shasum -a 256 -c lemonade-*-macos-*.dmg.sha256
   open lemonade-*-macos-*.dmg
   ```

2. The image shows LEMON with its icon, a link to `Applications`, `INSTALL.md` and `INSTALL.ko.md`. Drag LEMON to `Applications`.
3. Check the signature and what the app says about itself (use `~/Applications/LEMON.app` if you placed LEMON there):

   ```sh
   codesign --verify --deep --strict --verbose=2 /Applications/LEMON.app
   plutil -p /Applications/LEMON.app/Contents/Info.plist | grep -i -E 'name|identifier|version|icon'
   /Applications/LEMON.app/Contents/MacOS/lemonade-app --version
   ```

   The first line ends with `satisfies its Designated Requirement`. The names are LEMON. `Info.plist` has the numbers of the version alone (for example `0.1.0`), and `--version` prints all of it (for example `0.1.0-beta.0`).

4. Open LEMON. The menu bar and the Dock say LEMON, and the Activity Monitor shows `LEMON` and `LEMON Helper`, nothing called Electron.
5. Open Settings, About and choose `Show` beside `Licenses`. The licences are there, with the crates and fonts, not that of LEMON alone.
6. Connect Claude Code, quit LEMON and type `/lemon app` in a conversation. The window opens.
7. Let a notification come while LEMON is not in front. macOS asks once whether LEMON may send them.
8. Give the image to another Mac through a browser or AirDrop, and open LEMON there as "macOS" above says.
9. Remove LEMON as "Removing" says. `grep -rl lemonade ~/.claude ~/.claude.json ~/.codex ~/.cursor` names no settings file.
