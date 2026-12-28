//! The table of commands that write files (docs/extension.md section 16.1): every example of it
//! raises `outside-write`, and none with its paths inside the repository. The document is the one
//! list; here are only the forms that write nothing, and those a folder decides.
use lemonade_host::risk::{Finding, Kind, Scope, Severity, classify_command};
use std::{fs, path::Path};

struct World {
    _dir: tempfile::TempDir,
    scope: Scope,
}

fn world() -> World {
    let dir = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(dir.path()).unwrap();
    let (repo, home, temp) = (base.join("repo"), base.join("home"), base.join("tmp"));
    for d in [&repo, &home, &temp, &base.join("out"), &repo.join("src")] {
        fs::create_dir_all(d).unwrap();
    }
    let scope = Scope::new(std::slice::from_ref(&repo), &repo, Some(home), Some(temp));
    World { _dir: dir, scope }
}

fn outside(scope: &Scope, command: &str) -> Option<Finding> {
    classify_command(scope, command)
        .into_iter()
        .find(|f| f.kind() == Kind::OutsideWrite)
}

/// The forms of the table, each with its examples.
fn forms() -> Vec<(String, Vec<String>)> {
    let text =
        fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/extension.md"));
    let text = text.unwrap().replace("\r\n", "\n");
    let table = text
        .split_once("Commands that write files are known by this table")
        .expect("the table of section 16.1")
        .1;
    table
        .lines()
        .skip_while(|l| !l.starts_with('|'))
        .take_while(|l| l.starts_with('|'))
        .skip(2)
        .map(|line| {
            let line = line.replace("\\|", "\u{1}");
            let cells: Vec<&str> = line.trim_matches('|').split('|').collect();
            let examples = cells[3]
                .split('`')
                .skip(1)
                .step_by(2)
                .map(|e| e.replace('\u{1}', "|"))
                .collect();
            (cells[1].trim().to_owned(), examples)
        })
        .collect()
}

#[test]
fn every_form_of_the_table_writes_outside_and_not_inside() {
    let w = world();
    let forms = forms();
    assert!(forms.len() >= 30, "{} forms", forms.len());
    let mut wrong = Vec::new();
    for (form, examples) in &forms {
        assert!(!examples.is_empty(), "{form} has no example");
        for example in examples {
            match outside(&w.scope, example) {
                Some(f) if f.severity == Severity::Danger => {
                    let path = f.path.unwrap_or_default();
                    if !path.contains("/out") {
                        wrong.push(format!("{example}: names {path}"));
                    }
                }
                _ => wrong.push(format!("{example}: no signal")),
            }
            let inside = example.replace("../out", "out").replace("..\\out", "out");
            let inside = inside.replace("Path('..') / 'out'", "Path('out')");
            assert_ne!(&inside, example, "{example} names no path outside");
            if let Some(f) = outside(&w.scope, &inside) {
                wrong.push(format!("{inside}: {:?}", f.path));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_form_that_only_reads_outside_writes_nothing() {
    let w = world();
    let mut wrong = Vec::new();
    for command in [
        "sed -n 1,5p ../out/a.txt",
        "sed s/a/b/ ../out/a.txt",
        "sed -i -f ../out/script.sed a.txt",
        "perl -ne print ../out/a.txt",
        "perl -pe s/a/b/ ../out/a.txt",
        "dd if=../out/a.txt of=a.txt",
        "dd if=../out/a.txt of=/dev/null",
        "patch --dry-run ../out/a.txt a.diff",
        "patch -p1 -i ../out/a.diff",
        "tar -tzf ../out/a.tgz",
        "tar -xzf ../out/a.tgz",
        "tar -xzOf ../out/a.tgz a.txt",
        "unzip -l ../out/a.zip",
        "unzip ../out/a.zip",
        "7z l ../out/a.7z",
        "7z x ../out/a.7z",
        "curl -o - example.com/a",
        "curl -s example.com -T ../out/a.txt",
        "wget -qO- example.com/a",
        "wget -i ../out/urls.txt",
        "git clone ../out/b",
        "git clone ../out/b copy",
        "git -C ../out status",
        "git -C ../out log --oneline",
        "git -C ../out diff",
        "git -C ../out branch --list",
        "git -C ../out config --get user.name",
        "git -C ../out config user.name",
        "git -C ../out add -n .",
        "git -C ../out stash list",
        "git apply ../out/a.diff",
        "git worktree list",
        "rsync -an src/ ../out/",
        "rsync -a ../out/ src/",
        "scp ../out/a.txt dev@example.com:",
        "scp a.txt dev@example.com:/srv/",
        "cp ../out/a.txt .",
        "cp -r ../out/src src",
        "ln -s ../out/a a",
        "install -m 644 ../out/a a",
        "sqlite3 ../out/a.db 'select * from t'",
        "sqlite3 ../out/a.db .schema",
        "sqlite3 -readonly ../out/a.db",
        "sort ../out/a.txt",
        "tree ../out",
        "find ../out -name '*.tmp'",
        "find ../out -type f -exec grep -l x {} +",
        "find ../out -type f | xargs grep x",
        "chmod 600 a.txt",
        "chmod --reference=../out/a a.txt",
        "tee < ../out/a.txt",
        "Get-Content ../out/a.txt | Set-Content a.txt",
        "Copy-Item ../out/a.txt .",
        "Remove-Item ../out/a.txt -WhatIf",
        "Expand-Archive ../out/a.zip -DestinationPath out",
        "Set-Content a.txt -Value ../out/a.txt",
        "copy ..\\out\\a.txt a.txt",
        "robocopy ..\\out src /MIR /NFL",
        "robocopy src ..\\out /L",
        "echo rm ../out/a.txt",
        "ls ../out > a.txt",
    ] {
        if let Some(f) = outside(&w.scope, command) {
            wrong.push(format!("{command}: {:?}", f.path));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_command_is_read_in_the_folder_it_runs_in() {
    let w = world();
    let mut wrong = Vec::new();
    for (command, expected) in [
        // A `cd` ends with its brackets, its shell or its `popd`.
        ("(cd ../out && ls) && touch a.txt", false),
        ("(cd ../out && touch a.txt)", true),
        ("bash -c 'cd ../out && ls' && touch a.txt", false),
        ("bash -c 'cd ../out && touch a.txt'", true),
        ("X=$(cd ../out && pwd); touch a.txt", false),
        ("pushd ../out && popd && touch a.txt", false),
        ("pushd ../out && touch a.txt", true),
        ("cd ../out && cd - && touch a.txt", false),
        ("cd && touch a.txt", true),
        // A `cd` in one `( … )` that is still open when the line ends.
        ("(cd src && (cd ../../out && ls) && touch a.txt)", false),
        // Nobody can tell the folder.
        ("cd \"$DIR\" && touch a.txt", false),
        ("cd \"$DIR\" && touch a.txt && touch ~/a.txt", true),
        ("cd /d ..\\out && del a.txt", true),
        // Every form that takes the current folder when it names none.
        ("cd ../out && tar -xzf a.tgz", true),
        ("cd ../out && unzip a.zip", true),
        ("cd ../out && curl -O example.com/a", true),
        ("cd ../out && wget example.com/a", true),
        ("cd ../out && git init", true),
        ("cd ../out && git commit -m x", true),
        ("cd ../out && git status", false),
        ("cd ../out && patch -p1 < a.diff", true),
        ("cd ../out && python -c \"open('a.txt', 'w')\"", true),
        // Wrappers, runners, the input of a shell and lines that go on.
        ("sudo -u dev sed -i s/a/b/ ../out/a.txt", true),
        ("npx rimraf dist && rm ../out/a.txt", true),
        ("uv run python -c \"open('../out/a.txt', 'w')\"", true),
        ("npm exec -- node -e \"fs.rmSync('../out/a')\"", true),
        ("echo 'rm ../out/a.txt' | bash", true),
        ("bash <<'EOF'\nsed -i s/a/b/ ../out/a.txt\nEOF", true),
        ("cp a.txt \\\n  ../out/a.txt", true),
        ("Copy-Item a.txt `\n  ../out/a.txt", true),
        ("cat <<'EOF' > ../out/a.txt\nx\nEOF", true),
        // Two here-documents on one line, each for its own command.
        (
            "cat <<A | python3 && cat <<B\nopen('../out/a.txt', 'w')\nA\nrm x\nB",
            true,
        ),
        (
            "cat <<A && cat <<B | python3\nopen('../out/a.txt', 'w')\nA\nprint(1)\nB",
            false,
        ),
        // `~`, the home folder's settings and a list of targets.
        ("git config --global user.name x", true),
        ("git config user.name x", false),
        ("rm a.txt b.txt ../out/a.txt", true),
    ] {
        let got = outside(&w.scope, command);
        if got.is_some() != expected {
            wrong.push(format!("{command:?}: expected {expected}, got {got:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_program_writes_what_its_calls_write() {
    let w = world();
    let mut wrong = Vec::new();
    for (command, expected) in [
        // JavaScript.
        (
            "node -e \"fs.writeFileSync('a.txt', fs.readFileSync('../out/a.txt'))\"",
            false,
        ),
        (
            "node -e \"console.log(fs.readFileSync('../out/a.txt', 'utf8'))\"",
            false,
        ),
        (
            "node -e \"fs.writeFileSync('a.txt', '../out/a.txt')\"",
            false,
        ),
        ("node -p \"require('../out/package.json').version\"", false),
        (
            "node -e \"fs.copyFileSync('../out/a.txt', 'a.txt')\"",
            false,
        ),
        ("node -e \"fs.copyFileSync('a.txt', '../out/a.txt')\"", true),
        ("node -e \"fs.renameSync('../out/a.txt', 'a.txt')\"", true),
        (
            "node -e \"const { writeFileSync: w, mkdirSync } = require('fs'); mkdirSync('../out/d')\"",
            true,
        ),
        (
            "node -e \"require('fs').promises.unlink('../out/a.txt')\"",
            true,
        ),
        (
            "node --input-type=module -e \"import f from 'fs'; f.rmSync('../out/a')\"",
            true,
        ),
        (
            "node -e \"const path = require('path'); fs.rmSync(path.join(__dirname, '..', 'out', 'a'))\"",
            true,
        ),
        (
            "node -e \"const os = require('os'); fs.writeFileSync(os.homedir() + '/a', '')\"",
            true,
        ),
        (
            "node -e 'for (const f of [\"../out/a\", \"../out/b\"]) fs.unlinkSync(f)'",
            true,
        ),
        (
            "node -e 'fs.writeFileSync(process.argv[1], \"x\")' ../out/a.txt",
            true,
        ),
        (
            "node -e 'fs.writeFileSync(`../out/${name}.txt`, \"x\")'",
            true,
        ),
        (
            "node -e 'fs.writeFileSync(`src/${name}.txt`, \"x\")'",
            false,
        ),
        (
            "node -e \"require('child_process').execSync('rm -rf ../out/a')\"",
            true,
        ),
        (
            "node -e \"execSync('touch a.txt', { cwd: '../out' })\"",
            true,
        ),
        (
            "node -e \"process.chdir('../out'); fs.writeFileSync('a.txt', '')\"",
            true,
        ),
        (
            "node -e \"'../out/a'.replace('../out/', ''); fs.writeFileSync('a', '')\"",
            false,
        ),
        ("node -e \"fs.openSync('../out/a', 'r')\"", false),
        ("node -e \"fs.openSync('../out/a', 'w')\"", true),
        ("node -e \"/'/.test('x'); fs.rmSync('../out/a')\"", true),
        ("node -e \"new Map().delete('../out/a')\"", false),
        ("node -e \"// fs.rmSync('../out/a')\"", false),
        ("node build.js ../out/a.txt", false),
        // Python.
        ("python -c \"print(open('../out/a.txt').read())\"", false),
        (
            "python -c \"open('../out/a.txt', mode='a').write('x')\"",
            true,
        ),
        (
            "python -c \"open('a.txt', 'w').write(open('../out/a.txt').read())\"",
            false,
        ),
        (
            "python -c \"import json; json.load(open('../out/a.json'))\"",
            false,
        ),
        ("python -c \"import os; os.remove('../out/a.txt')\"", true),
        (
            "python -c \"import os; os.remove('a.txt'); print(os.listdir('../out'))\"",
            false,
        ),
        ("python -c \"x = []; x.remove('../out/a')\"", false),
        (
            "python -c \"from pathlib import Path; Path('../out/a').read_text()\"",
            false,
        ),
        (
            "python -c \"from pathlib import Path; Path('../out/a').unlink()\"",
            true,
        ),
        (
            "python -c \"from pathlib import Path; p = Path('../out'); (p / 'a').touch()\"",
            true,
        ),
        (
            "python -c \"import shutil; shutil.copy('../out/a', '.')\"",
            false,
        ),
        (
            "python -c \"import shutil; shutil.copy('a', '../out')\"",
            true,
        ),
        (
            "python -c \"import os.path; open(os.path.expanduser('~/a'), 'w')\"",
            true,
        ),
        (
            "python -c \"import subprocess; subprocess.run(['rm', '-rf', '../out/a'])\"",
            true,
        ),
        (
            "python -c \"import subprocess; subprocess.run(['ls', '../out'])\"",
            false,
        ),
        ("python -c \"n = 1; open(f'../out/{n}.txt', 'w')\"", true),
        ("python -c \"df.to_csv('../out/a.csv')\"", true),
        ("python -m http.server", false),
        (
            "python - ../out/a <<'EOF'\nimport sys\nopen(sys.argv[1], 'w')\nEOF",
            true,
        ),
        (
            "python3 <<'EOF'\n# '../out/b'\nwith open('../out/a.txt', 'w') as f:\n    f.write('x')\nEOF",
            true,
        ),
        (
            "python3 <<'EOF'\n\"\"\"Reads '../out/a'.\"\"\"\nopen('a.txt', 'w')\nEOF",
            false,
        ),
        // Ruby, Perl, PHP.
        ("ruby -e 'puts File.read(\"../out/a\")'", false),
        (
            "ruby -e 'File.open(\"../out/a\", \"w\") { |f| f.puts 1 }'",
            true,
        ),
        ("ruby -rfileutils -e 'FileUtils.rm_rf \"../out/a\"'", true),
        ("ruby -e 'system \"touch ../out/a\"'", true),
        ("perl -e 'open(F, \">../out/a\")'", true),
        ("perl -e 'open(my $f, \">\", \"../out/a\")'", true),
        ("perl -e 'open(my $f, \"<\", \"../out/a\")'", false),
        (
            "perl -MFile::Path -e 'File::Path::remove_tree(q(../out/a))'",
            true,
        ),
        ("php -r 'echo file_get_contents(\"../out/a\");'", false),
        ("php -r 'unlink(\"../out/a\");'", true),
        ("php -r '$f = fopen(\"../out/a\", \"w\");'", true),
    ] {
        let got = outside(&w.scope, command);
        if got.is_some() != expected {
            wrong.push(format!(
                "{command}: expected {expected}, got {:?}",
                got.map(|f| f.path)
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_program_that_makes_no_sense_ends() {
    let w = world();
    for text in [
        "node -e \"fs.writeFileSync('../out/a\"",
        "python -c \"\"\"",
        "python -c ')))]]}}((([[[{{{'",
        "ruby -e '%w(' && perl -e 's{a'",
        "perl -e 'q'",
        "node -e '`${`'",
        "php -r '<<<EOT'",
        "python3 <<EOF",
        "@'\nx",
        "cat <<A <<B\nx\nA",
        "find",
        "tar",
        "git -C",
        "sed -i",
        "xargs -I",
        "dd of=",
        "7z -o",
        "node -e",
        "(((cd ..",
    ] {
        let _ = classify_command(&w.scope, text);
    }
}
