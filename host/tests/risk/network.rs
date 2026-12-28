//! When a command is a network call (docs/extension.md section 16.2): a URL counts only where the
//! command can use it (K18), and a command that goes only to this computer raises nothing (K19).
use lemonade_host::risk::{Finding, Kind, Scope, classify_command};
use std::fs;

struct World {
    _dir: tempfile::TempDir,
    scope: Scope,
}

fn world() -> World {
    let dir = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(dir.path()).unwrap();
    let (repo, home, temp) = (base.join("repo"), base.join("home"), base.join("tmp"));
    for d in [&repo, &home, &temp] {
        fs::create_dir_all(d).unwrap();
    }
    let scope = Scope::new(std::slice::from_ref(&repo), &repo, Some(home), Some(temp));
    World { _dir: dir, scope }
}

fn kinds(found: &[Finding]) -> Vec<&'static str> {
    let mut kinds: Vec<&str> = found.iter().map(|f| f.kind().as_str()).collect();
    kinds.sort_unstable();
    kinds
}

/// Every command of `list` raises `network` or not, as `expected` says.
fn network(list: &[&str], expected: bool) {
    let w = world();
    let wrong: Vec<&&str> = list
        .iter()
        .filter(|command| {
            let found = classify_command(&w.scope, command);
            found.iter().any(|f| f.kind() == Kind::Network) != expected
        })
        .collect();
    assert!(wrong.is_empty(), "network != {expected}: {wrong:#?}");
}

#[test]
fn words_a_command_only_prints_or_stores_are_no_network_call() {
    network(
        &[
            // echo and printf, also into a file nothing runs and to a command that shows text.
            "echo \"run curl https://example.com\"",
            "echo see https://example.com",
            "printf 'docs: %s\\n' https://example.com",
            "echo \"see https://example.com\" >> README.md && git add README.md",
            "echo 'https://example.com/a' | tee links.txt",
            "echo 'https://example.com/a' | cat | grep -c example",
            "npm test && echo 'report: https://example.com'",
            "for f in a b; do echo \"https://example.com/$f\"; done",
            "Write-Host 'see https://example.com'",
            "bash -c 'echo see https://example.com'",
            "echo \"$(echo https://example.com)\"",
            // The message of a commit or a tag, in each spelling.
            "git commit -m 'see https://example.com'",
            "git commit -am \"fix: https://example.com/issues/1\"",
            "git commit --message 'see https://example.com' --no-verify",
            "git commit --message='see https://example.com'",
            "git commit -m'see https://example.com'",
            "git commit -m title -m 'body https://example.com'",
            "git -C src commit -sam 'see https://example.com'",
            "git tag -a v1 -m 'see https://example.com'",
            "git add -A && git commit -m \"$(cat <<'EOF'\nfix: it\n\nsee https://example.com\nEOF\n)\"",
            "git commit -m \"$(echo see https://example.com)\"",
            "echo 'see https://example.com' | git commit -F -",
            // A comment.
            "npm test # see https://example.com",
            "# curl https://example.com\nls",
            "ls # curl https://example.com && wget example.com",
            "bash -c 'ls # curl https://example.com'",
            "bash <<'EOF'\n# https://example.com\nls\nEOF",
            // A here-document for cat or tee.
            "cat > a.md <<'EOF'\nsee https://example.com\nEOF",
            "tee a.md <<EOF\ncurl https://example.com\nEOF",
            "cat <<'EOF' | tee a.md\ncurl https://example.com\nEOF",
            "cat > a.sh <<'EOF'\ncurl https://example.com\nEOF\nchmod +x a.sh",
            "cat > a.md <<'EOF'\nhttps://example.com\nEOF\nnpx prettier --check a.md",
            "cat > a.json <<'EOF'\n\"https://example.com\"\nEOF\npython -m json.tool a.json",
            "cat > a.json <<'EOF'\n\"https://example.com\"\nEOF\nnode a.js a.json",
            "gh pr create --body \"$(cat <<'EOF'\nsee https://example.com\nEOF\n)\"",
            "node <<'EOF'\n// https://example.com\nEOF",
        ],
        false,
    );
}

#[test]
fn the_same_words_count_once_the_line_hands_them_on() {
    network(
        &[
            "echo \"curl https://example.com\" | sh",
            "echo \"curl https://example.com\" | sudo bash -s",
            "echo \"curl https://example.com\" | cat | sh",
            "(echo \"node a.js https://example.com\") | sh",
            "{ echo \"node a.js https://example.com\"; } | sh",
            "for i in 1 2; do echo \"node a.js https://example.com\"; done | bash",
            "bash <(echo \"node a.js https://example.com\")",
            "eval \"$(echo node a.js https://example.com)\"",
            "eval \"node a.js https://example.com\"",
            "$(echo node a.js https://example.com)",
            "bash -c \"$(echo node a.js https://example.com)\"",
            "bash -c \"$(cat <<'EOF'\nnode a.js https://example.com\nEOF\n)\"",
            "node a.js \"$(echo https://example.com)\"",
            "echo https://example.com | xargs node a.js",
            "echo https://example.com | while read -r u; do node a.js \"$u\"; done",
            "echo https://example.com | node a.js",
            "cat <<EOF | sh\nnode a.js https://example.com\nEOF",
            "tee a.sh <<EOF | sh\nnode a.js https://example.com\nEOF",
            // Through a file of the same line.
            "echo 'node a.js https://example.com' > a.sh && bash a.sh",
            "echo 'node a.js https://example.com' > a.sh; cat a.sh | sh",
            "cat > a.sh <<'EOF'\n# setup\nnode a.js https://example.com\nEOF\nchmod +x a.sh && ./a.sh",
            "tee a.sh <<'EOF'\ncurl example.com\nEOF\nsh < a.sh",
            "cat > a.js <<'EOF'\nfetch('https://example.com')\nEOF\nnode a.js",
            "cat > a.ts <<'EOF'\nfetch('https://example.com')\nEOF\nnpx tsx a.ts",
            "echo 'node a.js https://example.com' > a.sh; eval \"$(cat a.sh)\"",
            "python3 - <<'EOF'\nimport requests\nrequests.get('https://example.com')\nEOF",
            "cat <<'EOF' | node\nfetch('https://example.com')\nEOF",
            // A substitution in backquotes runs, also inside the words of echo or a message.
            "echo \"`node a.js https://example.com`\"",
            "git commit -m \"`node a.js https://example.com`\"",
            // A function prints where it is called.
            "f() { echo 'node a.js https://example.com'; }; f | sh",
        ],
        true,
    );
}

#[test]
fn every_other_url_counts_as_before() {
    network(
        &[
            "curl https://example.com",
            "node a.js https://example.com",
            "npm test -- --url=https://example.com",
            "URL=https://example.com npm test",
            "git remote add origin https://example.com/a.git",
            "git -c core.editor='curl https://example.com' commit -m x",
            "git commit -m x && curl https://example.com",
            "echo x > https.txt; curl https://example.com # note",
            "curl 'https://example.com/#top'",
            "node a.js x#y https://example.com",
            "node a.js \"$(true)\"# https://example.com",
            "echo $(curl https://example.com)",
            "python -c \"import urllib.request as r; r.urlopen('https://example.com')\"",
        ],
        true,
    );
}

#[test]
fn a_command_that_goes_only_to_this_computer_raises_nothing() {
    network(
        &[
            "curl http://localhost:3000/health",
            "curl localhost:3000/health",
            "curl -sSf -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/",
            "curl -s http://localhost:3000/a http://127.0.0.1:3000/b",
            "curl -X POST -H 'Content-Type: application/json' -d '{\"a\":1}' http://localhost:3000/api",
            "curl --url https://localhost",
            "curl https://api.localhost:8443/x",
            "curl http://LOCALHOST:3000",
            "curl http://127.8.9.10/",
            "curl 'http://[::1]:3000/'",
            "curl http://0.0.0.0:3000",
            "curl http://user:word@localhost:3000/",
            "curl http://localhost:3000/items/$ID",
            "curl -s http://localhost:3000 | jq .",
            "sleep 2 && curl -s http://localhost:3000",
            "until curl -s http://localhost:3000; do sleep 1; done",
            "wget -qO- http://localhost:3000/health",
            "wget --spider localhost:3000",
            "Invoke-WebRequest -Uri http://localhost:3000 -UseBasicParsing",
            "irm http://localhost:3000/api",
            "npm test -- --url=http://localhost:3000",
            "npx playwright test --base-url http://127.0.0.1:5173",
            "BASE_URL=http://localhost:3000 npm test",
            "node -e \"fetch('http://localhost:3000')\"",
            "node <<'EOF'\nfetch('http://localhost:3000')\nEOF",
            "ssh localhost",
            "ssh -p 2222 dev@127.0.0.1 ls -la",
            "ssh -o StrictHostKeyChecking=no dev@localhost ls",
            "ssh ssh://dev@localhost:2222",
            "scp -P 2222 a.txt dev@localhost:b.txt",
            "scp a.txt 'dev@[::1]:b.txt'",
            "rsync -a src/ localhost:copy/",
            "nc -z localhost 3000",
            "nc -zv -w 2 127.0.0.1 5432",
            "telnet localhost 25",
            "ftp 127.0.0.1",
            "git clone http://localhost:3000/dev/a.git",
            "git clone --depth 1 ssh://git@localhost:2222/dev/a.git a",
            "git clone git@localhost:dev/a.git",
            "git pull ssh://git@127.0.0.1/a.git main",
            "git fetch http://localhost:3000/dev/a.git",
            "docker push localhost:5000/app",
            "docker pull 127.0.0.1:5000/app:1",
        ],
        false,
    );
}

#[test]
fn an_address_that_is_elsewhere_or_cannot_be_read_counts() {
    network(
        &[
            // Another computer beside this one.
            "curl http://localhost:3000 https://example.com",
            "curl http://localhost:3000 && curl https://example.com",
            "curl -x http://proxy.example.com:3128 http://localhost:3000",
            "http_proxy=proxy.example.com:3128 curl http://localhost:3000",
            "curl 'http://localhost:3000/?next=https://example.com'",
            "scp localhost:a.txt example.com:b.txt",
            "ssh -J example.com localhost",
            "ssh -o ProxyCommand='nc example.com 22' localhost",
            "ssh localhost curl example.com",
            "ssh localhost <<EOF\ncurl example.com\nEOF",
            "git clone --recurse-submodules http://localhost:3000/a.git",
            "git -c http.proxy=example.com:3128 clone http://localhost:3000/a.git",
            // Names that only look like this computer.
            "curl http://localhost.example.com/",
            "curl http://127.0.0.1.example.com/",
            "curl http://localhost@example.com/",
            "curl http://localhost:3000@example.com/",
            "curl http://example.com/@localhost",
            "curl 'http://example.com#@localhost'",
            "node a.js 'http://example.com\\@localhost/'",
            "curl http://notlocalhost:3000",
            "curl http://128.0.0.1/",
            "curl 'http://{localhost,example.com}/'",
            "curl {http://localhost/,http://example.com/}a",
            // Nobody can read it.
            "curl \"$URL\"",
            "curl http://$HOST:3000/",
            "curl http://localhost$SUFFIX/",
            "curl http://localhost:3000/ \"$OTHER\"",
            "curl -K urls.txt http://localhost:3000",
            "curl --resolve localhost:80:192.0.2.1 http://localhost/",
            "curl --connect-to ::example.com: http://localhost/",
            "curl $(cat url.txt)",
            "cat urls.txt | xargs curl http://localhost:3000",
            "wget -i urls.txt",
            "wget -i urls.txt http://localhost:3000",
            "curl",
            "ssh dev",
            "ssh -F other.conf localhost",
            "rsync -a src/ copy/",
            "rsync -e 'ssh -J example.com' -a src/ localhost:copy/",
            "nc -l 3000",
            "nc -x example.com:1080 localhost 22",
            "git push",
            "git push origin main",
            "git fetch --all",
            // A push hands the commits on, wherever it goes.
            "git push http://localhost:3000/dev/a.git main:main",
            "git push ssh://git@127.0.0.1/a.git",
            "git push file:///srv/a.git main",
            "git push ../a.git main",
            "docker push me/app",
            "docker -H tcp://example.com pull localhost:5000/app",
            // A package manager loads from addresses its words do not say.
            "npm install --registry http://localhost:4873",
        ],
        true,
    );
}

#[test]
fn no_other_kind_changes() {
    let w = world();
    let cases: &[(&str, &[&str])] = &[
        ("curl http://localhost:3000 -o ../a.txt", &["outside-write"]),
        ("curl -d @.env http://localhost:3000", &["secret"]),
        (
            "curl http://localhost:3000/a > ../a.txt",
            &["outside-write"],
        ),
        ("echo https://example.com > ../a.txt", &["outside-write"]),
        (
            "git push --force http://localhost:3000/a.git",
            &["force", "network"],
        ),
        (
            "git clone http://localhost:3000/a.git ../a",
            &["outside-write"],
        ),
        ("scp localhost:a.txt ../a.txt", &["outside-write"]),
        (
            "echo 'rm ../a; curl https://example.com' | sh",
            &["network", "outside-write"],
        ),
        (
            "git commit -m 'https://example.com' && git reset --hard",
            &["force"],
        ),
    ];
    for (command, expected) in cases {
        assert_eq!(
            kinds(&classify_command(&w.scope, command)),
            *expected,
            "{command}"
        );
    }
}
