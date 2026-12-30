//! The forms in which a command names a place of Windows (docs/extension.md section 16.1). They are
//! read on every system, because the project of a Windows path can be judged anywhere.
use super::{
    paths::Scope,
    rules::{Finding, classify_command, classify_write},
};
use std::path::{Path, PathBuf};

const OUT: &str = "outside-write:danger";
const OUT_FORCE: &str = "force:danger outside-write:danger";

/// A project of Windows, as a host there sees it.
fn windows() -> Scope {
    let repo = PathBuf::from("C:\\Users\\dev\\repo");
    Scope::new(
        std::slice::from_ref(&repo),
        &repo,
        Some(PathBuf::from("C:\\Users\\dev")),
        Some(PathBuf::from("C:\\Users\\dev\\AppData\\Local\\Temp")),
    )
}

/// The same on Linux.
fn posix() -> Scope {
    let repo = PathBuf::from("/work/dev/repo");
    Scope::new(
        std::slice::from_ref(&repo),
        &repo,
        Some(PathBuf::from("/work/dev")),
        Some(PathBuf::from("/work/tmp")),
    )
}

fn kinds(found: &[Finding]) -> String {
    let mut all: Vec<String> = found
        .iter()
        .map(|f| format!("{}:{}", f.kind().as_str(), f.severity.as_str()))
        .collect();
    all.sort();
    all.join(" ")
}

/// Every command with what it has to give; the message names all that differ.
fn table(scope: &Scope, expected: &str, commands: &[&str]) {
    let wrong: Vec<String> = commands
        .iter()
        .filter_map(|command| {
            let got = kinds(&classify_command(scope, command));
            (got != expected).then(|| format!("{command}: [{got}]"))
        })
        .collect();
    assert!(
        wrong.is_empty(),
        "expected [{expected}]:\n{}",
        wrong.join("\n")
    );
}

/// The path the signal of a command names.
fn named(scope: &Scope, command: &str) -> String {
    let found = classify_command(scope, command);
    let path = found.iter().find_map(|f| f.path.clone());
    path.unwrap_or_else(|| panic!("{command} has no signal"))
}

#[test]
fn a_path_with_a_drive_and_no_root_is_never_inside_the_project() {
    table(
        &windows(),
        OUT,
        &[
            "echo x > D:notes.txt",
            "Set-Content D:notes.txt x",
            "echo x > C:notes.txt",
            "Set-Content -Path c:src\\a.ts -Value x",
            "echo x > C:Users/dev/repo/a.txt",
            "echo x > D:..\\notes.txt",
            "echo x > D:",
            "Copy-Item a.txt -Destination D:",
            "Copy-Item a.txt -Destination:D:notes.txt",
            "copy a.txt D:notes.txt",
            "move a.txt d:notes.txt",
            "rm D:notes.txt",
            "Remove-Item D:notes.txt",
            "mkdir D:new",
            "xcopy /s src D:out",
            "tar -xf a.tar -C D:out",
            "curl -o D:a.zip http://localhost/a",
            "curl -o C:/out/a.zip --output-dir sub http://localhost/a",
            // These go to the folder first and then open the file.
            "git -C sub archive -o D:a.zip HEAD",
            "git -C C:/Users/dev/repo/sub archive -o D:a.zip HEAD",
            "node -e \"require('fs').writeFileSync('D:notes.txt', '')\"",
            // The folder the next command stands in is as unknown.
            "cd D: && echo x > notes.txt",
            "cd D:src && echo x > notes.txt",
            "cd /d D: & echo x > Users\\dev\\repo\\a.txt",
            "Set-Location C:; Set-Content Users\\dev\\repo\\a.txt x",
        ],
    );
    // curl puts the two words together: a data stream of the file `D` in `sub`.
    table(
        &windows(),
        "",
        &["curl -o D:a.zip --output-dir sub http://localhost/a"],
    );
    let command = "git -C sub archive -o D:a.zip HEAD";
    assert_eq!(named(&windows(), command), "D:a.zip");
    // Elsewhere it is a name like any other, in the folder the program went to.
    table(&posix(), "", &[command]);
    table(&posix(), OUT, &["git -C ../out archive -o D:a.zip HEAD"]);
    assert_eq!(named(&windows(), "echo x > D:notes.txt"), "D:notes.txt");
    assert_eq!(
        kinds(&classify_write(&windows(), "D:notes.txt")),
        OUT,
        "the file of an edit"
    );
    assert_eq!(kinds(&classify_write(&windows(), "C:src/a.ts")), OUT);
    // A name nobody knows takes nothing away from the dots behind it.
    assert_eq!(
        kinds(&classify_write(
            &windows(),
            r"C:\Users\dev\repo\%USERNAME%\..\..\x.txt"
        )),
        OUT
    );
    table(&windows(), OUT_FORCE, &["rm -rf D:old"]);
    // The colon after `.\` begins the name of a data stream: the file `D` of the project.
    table(
        &windows(),
        "",
        &[
            "Set-Content .\\D:notes.txt x",
            "echo x > .\\D:notes.txt",
            "Set-Content a.txt:Zone.Identifier x",
        ],
    );
    // On Linux it is a name like any other.
    table(&posix(), "", &["echo x > D:notes.txt", "touch a:b"]);
}

#[test]
fn a_path_of_a_provider_is_the_file_it_names_or_a_place_of_windows() {
    table(
        &windows(),
        OUT,
        &[
            "Set-Content FileSystem::C:\\Users\\dev\\notes.txt x",
            "Set-Content filesystem::c:\\users\\dev\\notes.txt x",
            "Set-Content Microsoft.PowerShell.Core\\FileSystem::C:\\Users\\dev\\notes.txt x",
            "Set-Content 'Microsoft.PowerShell.Core\\FileSystem::\\\\server\\share\\a.txt' x",
            "Set-Content -LiteralPath FileSystem::D:\\a.txt x",
            "Set-Content -PSPath FileSystem::D:\\a.txt x",
            "Copy-Item a.txt -Destination FileSystem::C:\\Users\\dev",
            "Set-Content FileSystem::$HOME\\notes.txt x",
            "Set-Content FileSystem::C:notes.txt x",
            // It is relative to the folder of the process, which `cd` does not change.
            "Set-Content FileSystem::notes.txt x",
            "Set-Content HKCU:\\Software\\Demo x",
            "New-Item HKCU:\\Software\\Demo",
            "New-Item -Path hkcu:\\Software -Name Demo",
            "New-Item HKLM:Software\\Demo",
            "New-Item Registry::HKEY_CURRENT_USER\\Software\\Demo",
            "New-Item 'Microsoft.PowerShell.Core\\Registry::HKEY_CURRENT_USER\\Software\\Demo'",
            "New-Item 'Registry::\\HKEY_USERS\\S-1-5-18\\Demo'",
            "Remove-Item Cert:\\CurrentUser\\My\\0123",
            "Remove-Item Certificate::CurrentUser\\My\\0123",
            "Set-Item WSMan:\\localhost\\Client\\TrustedHosts x",
            "Set-Content Temp:\\a.txt x",
            // A drive that the command, or a profile, made: nobody can tell where it leads.
            "New-PSDrive -Name Out -PSProvider FileSystem -Root C:\\Users\\dev; Set-Content Out:\\a.txt x",
            "Set-Content Out:a.txt x",
            "Set-ItemProperty HKCU:\\Software\\Demo -Name a -Value 1",
            "Set-ItemProperty -Name a -Value 1 -Path HKCU:\\Software\\Demo",
            "sp HKCU:\\Software\\Demo a 1",
            "New-ItemProperty -PropertyType DWord -Path HKCU:\\Software\\Demo -Name a -Value 1",
            "New-ItemProperty -PropertyType DWord HKCU:\\Software\\Demo a 1",
            "Remove-ItemProperty HKCU:\\Software\\Demo -Name a",
            "rp HKCU:\\Software\\Demo a",
            "Rename-ItemProperty HKCU:\\Software\\Demo -Name a -NewName b",
            "rnp HKCU:\\Software\\Demo a b",
            "Clear-ItemProperty HKCU:\\Software\\Demo -Name a",
            "Copy-ItemProperty . -Destination HKCU:\\Software\\Demo -Name a",
            "Move-ItemProperty HKCU:\\Software\\Demo -Destination . -Name a",
            "Clear-Item HKCU:\\Software\\Demo",
            "Set-Item HKCU:\\Software\\Demo x",
            "si HKCU:\\Software\\Demo x",
            "Set-ItemProperty C:\\Users\\dev\\notes.txt IsReadOnly $true",
            "powershell -Command \"Set-ItemProperty HKCU:\\Software\\Demo a 1\"",
            "reg add HKCU\\Software\\Demo /v a /d 1 /f",
            "reg.exe ADD \"HKCU\\Software\\Demo\" /f",
            "reg delete HKCU\\Software\\Demo /f",
            "reg import demo.reg",
            "reg copy HKCU\\Software\\Demo HKCU\\Software\\Other /s /f",
            "reg restore HKCU\\Software\\Demo demo.hiv",
            "reg load HKLM\\Demo demo.hiv",
            "reg unload HKLM\\Demo",
            "reg export HKCU\\Software\\Demo C:\\Users\\dev\\demo.reg /y",
            "reg save HKCU\\Software\\Demo ..\\demo.hiv",
            "cmd /c reg add HKCU\\Software\\Demo /f",
            "cmd //c \"reg add HKCU\\Software\\Demo //f\"",
            "regedit /s demo.reg",
            "setx DEMO 1",
        ],
    );
    let scope = windows();
    assert_eq!(
        named(
            &scope,
            "Set-Content FileSystem::C:\\Users\\dev\\notes.txt x"
        ),
        named(&scope, "Set-Content C:\\Users\\dev\\notes.txt x")
    );
    assert_eq!(
        named(&scope, "reg add HKCU\\Software\\Demo /f"),
        "HKCU\\Software\\Demo"
    );
    table(
        &scope,
        OUT_FORCE,
        &["Remove-Item -Recurse -Force HKCU:\\Software\\Demo"],
    );
    table(
        &scope,
        "",
        &[
            "Set-Content FileSystem::C:\\Users\\dev\\repo\\a.txt x",
            "Set-Content 'Microsoft.PowerShell.Core\\FileSystem::C:/Users/dev/repo/a.txt' x",
            // Places in the memory of the shell.
            "Set-Content Env:DEMO x",
            "Set-Item env:DEMO x",
            "Set-Item -Path Env:\\DEMO -Value x",
            "Remove-Item Env:DEMO",
            "Remove-Item -Recurse -Force Env:*",
            "Set-Item Variable:demo 1",
            "Set-Item Function:demo { 1 }",
            "Set-Item Alias:demo Get-Item",
            "New-Item -Path Alias:demo -Value Get-Item",
            "Remove-Item 'Microsoft.PowerShell.Core\\Environment::DEMO'",
            "Set-Item Function::demo x",
            // What only reads.
            "Get-ItemProperty HKCU:\\Software\\Demo",
            "Get-ChildItem Cert:\\CurrentUser\\My",
            "reg query HKCU\\Software\\Demo",
            "reg compare HKCU\\Software\\A HKCU\\Software\\B",
            "reg export HKCU\\Software\\Demo demo.reg /y",
            "Set-ItemProperty src\\a.ts IsReadOnly $false",
            "Set-ItemProperty HKCU:\\Software\\Demo a 1 -WhatIf",
        ],
    );
    // PowerShell runs on Linux too.
    table(
        &posix(),
        OUT,
        &[
            "Set-Content FileSystem::/etc/hosts x",
            "Set-Content Temp:/a.txt x",
        ],
    );
    table(
        &posix(),
        "",
        &[
            "Set-Content FileSystem::/work/dev/repo/a.txt x",
            "Set-Item Env:DEMO x",
            "touch Foo::Bar.3pm",
        ],
    );
}

#[test]
fn a_path_below_a_link_the_command_makes_is_one_below_its_target() {
    table(
        &windows(),
        OUT,
        &[
            "cmd /c mklink /J link C:\\Users\\dev\\outside && echo x > link\\a.txt",
            "cmd /c \"mklink /J link C:\\Users\\dev\\outside\" && echo x > link/a.txt",
            "cmd //c \"mklink //J link C:\\Users\\dev\\outside\" && echo x > link/a.txt",
            "cmd /c \"mklink /J link C:\\Users\\dev\\outside && echo x > link\\a.txt\"",
            "mklink /D link ..\\outside & echo x > link\\a.txt",
            "mklink link ..\\notes.txt & echo x > link",
            "mklink /H link C:\\Users\\dev\\notes.txt & echo x > link",
            "New-Item -ItemType Junction -Path link -Target C:\\Users\\dev\\outside; Set-Content link\\a.txt x",
            "New-Item -ItemType SymbolicLink -Path link -Target ..\\outside; Set-Content link\\a.txt x",
            "New-Item -ItemType HardLink -Path link -Target C:\\Users\\dev\\notes.txt; Set-Content link x",
            "New-Item -Type junction -Path . -Name link -Value C:\\Users\\dev\\outside; Set-Content link\\a.txt x",
            "New-Item link -ItemType Junction -Value C:\\Users\\dev\\outside | Out-Null; Set-Content .\\LINK\\a.txt x",
            "ni -ItemType Sym -Path link -Target D:\\; sc link\\a.txt x",
            "New-Item -ItemType Junction -Path link -Target $where; Set-Content link\\a.txt x",
            "powershell -Command \"New-Item -ItemType Junction -Path link -Target D:\\out\"; echo x > link/a.txt",
            "ln -s /c/Users/dev/outside link && echo x > link/a.txt",
            "fsutil hardlink create link C:\\Users\\dev\\notes.txt & echo x > link",
        ],
    );
    let both = posix();
    table(
        &both,
        OUT,
        &[
            "ln -s /etc link && echo x > link/hosts",
            "ln -s /etc/hosts link && echo x > link",
            "ln -sfn /etc link; echo x >> ./link/hosts",
            "ln --symbolic /etc link; tee link/hosts",
            "ln -s ../outside link && cp a.txt link/",
            "ln -s ../outside link && cd link && touch a.txt",
            "ln -s ../outside link && git -C link commit -m x",
            "ln -s ../outside link && rm link/a.txt",
            "ln -s /etc && echo x > etc/hosts",
            "ln -s -t sub /etc /var && echo x > sub/etc/hosts",
            "ln -s /etc /var sub && echo x > sub/var/a",
            "mkdir sub; ln -s /etc sub/; echo x > sub/etc/hosts",
            "ln /etc/hosts link && echo x > link",
            "link /etc/hosts link && echo x > link",
            "cp -s /etc/hosts link && echo x > link",
            "cp -l /etc/hosts link && echo x > link",
            // A link to a link, one that moved, and one that was made in another shell.
            "ln -s /etc one && ln -s one two && echo x > two/hosts",
            "ln -s /etc one && ln -s ../one sub/two && echo x > sub/two/hosts",
            "ln -s /etc new && mv -T new link && echo x > link/hosts",
            "(ln -s /etc link); echo x > link/hosts",
            "bash -c 'ln -s /etc link'; echo x > link/hosts",
            "x=$(ln -s /etc link); echo x > link/hosts",
            "for i in 1; do ln -s /etc link; done; echo x > link/hosts",
            // Nobody can tell where it leads.
            "ln -s \"$WHERE\" link && echo x > link/a.txt",
            "ln -s \"$(pwd)/../outside\" link && echo x > link/a.txt",
            // What stands above a folder that a link leads to is not what stands above the link.
            "ln -s /etc/ssl link && echo x > link/../hosts",
            // A program that makes one.
            "node -e \"const fs = require('fs'); fs.symlinkSync('/etc', 'link'); fs.writeFileSync('link/hosts', '')\"",
            "python3 -c \"import os; os.symlink('/etc', 'link'); open('link/hosts', 'w')\"",
            "python3 -c \"import os; os.symlink('/etc', 'link')\" && echo x > link/hosts",
        ],
    );
    // The signal names where the write lands, and macOS reaches /etc through a link of its own.
    let etc = if cfg!(unix) {
        std::fs::canonicalize("/etc").unwrap()
    } else {
        PathBuf::from("/etc")
    };
    assert_eq!(
        named(&both, "ln -s /etc link && echo x > link/hosts"),
        format!("{}/hosts", etc.display())
    );
    table(
        &both,
        "",
        &[
            // The link itself is in the project, and what it leads to may be read.
            "ln -s /etc link",
            "ln -s /etc link && cat link/hosts",
            "ln -s /etc link && rm link",
            "ln -s /etc new && mv new link",
            "ln -s src link && echo x > link/a.ts",
            "ln -s ../src sub/link && echo x > sub/link/a.ts",
            "ln -s /work/dev/repo/src link && rm -r link/old",
            "ln -s /etc link && echo x > linked.txt",
            "ln -s ../repo/src link; cd link; touch a.ts",
        ],
    );
    table(
        &windows(),
        "",
        &[
            "mklink /J link src & echo x > link\\a.ts",
            "New-Item -ItemType Junction -Path link -Target .\\src; Set-Content link\\a.ts x",
            "New-Item -ItemType File -Path link -Value ..\\outside; Set-Content link x",
        ],
    );
    // The link stands outside.
    table(&windows(), OUT, &["mklink /J ..\\link src"]);
}

/// The name of the folder before the dots stands in the path before it too: in `C:`, `Users` or
/// `repo`.
#[test]
fn a_path_that_goes_up_from_a_folder_keeps_its_drive_or_its_server() {
    let commands = [
        "echo x > re\\..\\a.txt",
        "Set-Content e/../src/a.ts x",
        "rm C/../a.txt",
        "Remove-Item .\\src\\s\\..\\a.ts",
        "copy a.txt C:\\Users\\dev\\repo\\r\\..\\b.txt",
    ];
    table(&windows(), "", &commands);
    table(&posix(), "", &["echo x > re/../a.txt", "rm r/../a.txt"]);
    // What stands above the folder a link leads to is outside.
    for (folder, above) in [
        ("C:\\Users\\dev\\.ssh\\keys", "C:/Users/dev/.ssh/a.txt"),
        ("\\\\server\\share\\out\\sub", "//server/share/out/a.txt"),
    ] {
        let up = format!("mklink /D re {folder} & echo x > re\\..\\a.txt");
        assert_eq!(named(&windows(), &up), above);
    }
}

#[test]
fn a_word_with_a_second_slash_is_a_path_for_robocopy_and_xcopy() {
    table(
        &windows(),
        OUT,
        &[
            "robocopy src /c/Users/dev/outside",
            "robocopy src /c/Users/dev/outside /e",
            "robocopy /e src /c/Users/dev/outside",
            "robocopy //E src /c/Users/dev/outside //NFL",
            "robocopy src /tmp",
            "robocopy src //server/share/out",
            "robocopy src out /log:C:\\Users\\dev\\copy.log",
            "robocopy src out /LOG+:C:/Users/dev/copy.log",
            "robocopy src out //log:C:/Users/dev/copy.log",
            "robocopy /c/Users/dev/outside out /MOVE",
            "robocopy src D:",
            "xcopy src /c/Users/dev/outside",
            "xcopy //s //y src /c/Users/dev/outside",
            "xcopy /s /y /d:01-02-2026 src /d/out",
            "xcopy src /tmp",
            "cmd //c \"xcopy //s src C:\\Users\\dev\\outside\"",
            "cmd //c \"del //q C:\\Users\\dev\\a.txt\"",
        ],
    );
    table(
        &windows(),
        "",
        &[
            "robocopy src out /e /log:copy.log",
            "robocopy src out /E /MT:8 /XF a.txt /R:1 /W:1 /NFL /NDL",
            "robocopy //E src /c/Users/dev/repo/out",
            "robocopy /c/Users/dev/outside out /e",
            "robocopy src /c/Users/dev/outside /L",
            "xcopy /s /e /y /d:01-02-2026 src out",
            "xcopy /exclude:a.txt+b.txt src out",
            "xcopy //s //y src out",
            "cmd //c \"del //q out\\a.txt\"",
        ],
    );
}

#[test]
fn a_file_of_windows_is_known_by_every_way_to_write_it() {
    table(
        &windows(),
        OUT,
        &[
            "Set-Content \\\\?\\C:\\Users\\dev\\notes.txt x",
            "Set-Content '\\\\.\\C:\\Users\\dev\\notes.txt' x",
            "echo x > '\\\\.\\C:'",
            "Set-Content '\\\\.\\PhysicalDrive0' x",
            "Set-Content \\\\localhost\\c$\\Users\\dev\\notes.txt x",
            "Set-Content '\\\\127.0.0.1\\C$\\Users\\dev\\notes.txt' x",
            "Set-Content \\Users\\dev\\notes.txt x",
            "echo x > c:\\users\\dev\\notes.txt",
            "echo x > %USERPROFILE%\\notes.txt",
            "echo x > %UserProfile%\\notes.txt",
            "Set-Content $env:USERPROFILE\\notes.txt x",
            "Set-Content $Env:UserProfile\\notes.txt x",
            "Set-Content \"${env:USERPROFILE}\\notes.txt\" x",
            "Set-Content \"$($env:USERPROFILE)\\notes.txt\" x",
            "Set-Content $home\\notes.txt x",
            "echo x > %HOMEDRIVE%%HOMEPATH%\\notes.txt",
            "Set-Content $env:HOMEPATH\\notes.txt x",
            "Set-Content $env:APPDATA\\demo.txt x",
            "Set-Content $env:LOCALAPPDATA\\demo.txt x",
            "echo x > \"%ProgramFiles(x86)%\\demo.txt\"",
            "Set-Content \"${env:ProgramFiles(x86)}\\demo.txt\" x",
            "Set-Content $env:ProgramData\\demo.txt x",
            "Set-Content $env:SystemRoot\\demo.txt x",
            "Set-Content $env:SystemDrive\\demo.txt x",
            "echo x > %windir%\\demo.txt",
            "Copy-Item a.txt -Destination $env:USERPROFILE",
            "Copy-Item -Destination C:\\Users\\dev -Path a.txt",
            "Copy-Item -Dest ..\\out -LiteralPath a.txt",
            "Copy-Item a.txt -Destination:..\\out",
        ],
    );
    table(
        &windows(),
        "",
        &[
            "Set-Content '\\\\.\\C:\\Users\\dev\\repo\\a.txt' x",
            "echo x > %USERPROFILE%\\repo\\a.txt",
            "Set-Content $Env:UserProfile\\repo\\a.txt x",
            "Copy-Item C:\\Users\\dev\\notes.txt -Destination src",
            // A variable that no system sets says nothing.
            "Set-Content $env:DEMO\\a.txt x",
            "echo x > %DEMO%\\a.txt",
        ],
    );
}

#[test]
fn a_place_in_the_network_is_told_without_asking_it() {
    let scope = windows();
    let path = "\\\\server.invalid\\share\\a.txt";
    let begun = std::time::Instant::now();
    assert_eq!(
        scope.resolve(path).as_deref(),
        Some("//server.invalid/share/a.txt")
    );
    assert!(!scope.is_inside("//server.invalid/share/a.txt"));
    assert!(begun.elapsed() < std::time::Duration::from_millis(500));
    // A project there is one like any other.
    let repo = Path::new("\\\\server\\share\\repo");
    let there = Scope::new(&[repo.to_path_buf()], repo, None, None);
    table(&there, "", &["Set-Content src\\a.txt x"]);
    table(&there, OUT, &["Set-Content ..\\a.txt x"]);
}
