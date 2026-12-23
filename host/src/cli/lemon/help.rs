//! What `lemon <command> --help` prints: the options the command takes and one example that works.

pub const STATUS: &str = "Usage: lemon status [--json]

Shows the host, its journal and its links.

  --json          print one line of JSON
  --host <name>   ask a paired host
  --root <dir>    the LEMON data folder

Example: lemon status --json";

pub const SESSIONS: &str = "Usage: lemon sessions [--workspace <dir>] [--host <name>] [--json]
       lemon sessions export <session> [--workspace <dir>]

Lists the running and recent sessions of a folder.

  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --host <name>       ask a paired host; --workspace is then a folder of that host
  --root <dir>        the LEMON data folder

Example: lemon sessions --workspace .";

pub const SESSIONS_EXPORT: &str = "Usage: lemon sessions export <session> [--workspace <dir>]

Prints one session as one line of JSON: its episodes, events, steps, approvals, decisions and
usage. <session> is the number that lemon sessions shows.

  --workspace <dir>   the folder of the session (default: the current folder)
  --json              print a refusal as JSON too
  --host <name>       ask a paired host
  --root <dir>        the LEMON data folder

Example: lemon sessions export 3";

pub const EVENTS: &str = "Usage: lemon events [--workspace <dir>] [--after <seq>] [--follow | --check] [--json]

Prints the events of a folder in order; the times are UTC.

  --after <seq>       only what follows event <seq> (default 0)
  --follow            keep printing what follows as it happens
  --check             compare the events with those of every session and print
                      EVENTS <n> GAPS <g> DUPLICATES <d>; exit 4 when something could not be compared
  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON for each event
  --host <name>       ask a paired host
  --root <dir>        the LEMON data folder

Example: lemon events --follow";

pub const LOG: &str =
    "Usage: lemon log --kind <message|command|tool|step|prompt|edit> --summary <text> [options]

Records an event of an external tool.

  --kind <kind>       message, command, tool, step, prompt or edit
  --summary <text>    what happened (an edit may leave it out)
  --tool <name>       the tool (default: lemon-cli)
  --session <id>      the tool's session (default: cli-<today>)
  --detail <json>     a JSON object with more, as {\"command\": \"npm test\", \"exitCode\": 0};
                      a key or a type that LEMON does not read is refused
  --file <path>       a file of the event, may be repeated; an edit needs one
  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --root <dir>        the LEMON data folder

What --detail may hold, by kind:

  message   text       text: the whole message, when --summary is its first line
            phase      \"final\" or \"commentary\"
  command   command    text: the command line, when --summary says something else
            exitCode   a whole number: how it ended, 0 is a success
            failed     true or false, when there is no exit code
            output     text: what it printed, the end of it is kept
            durationMs a whole number of milliseconds, 0 or more
  tool      name       text: the tool that was used
            input      any JSON: what it was given
            failed     true or false
  step      stepKind   text: a kind of lemon step (default: progress)
  prompt    text       text: the whole prompt, when --summary is its first line
  edit      nothing: the files say it

A command with neither exitCode nor failed is recorded as one whose result was not told: it is
no passed check and no failed one.

Example: lemon log --kind command --summary \"ran the tests\" --tool my-agent";

pub const STEP: &str = "Usage: lemon step --kind <kind> --text <text> [options]

Records a step of an external tool, as a claim of that tool.

  --kind <kind>       plan, hypothesis, cause, decision, verify, next, progress, fixed,
                      blocked or done
  --text <text>       the step
  --tool <name>       the tool (default: lemon-cli)
  --session <id>      the tool's session (default: cli-<today>)
  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --root <dir>        the LEMON data folder

Example: lemon step --kind plan --text \"Write the helper, then test it\" --tool my-agent";

pub const NOTE: &str = "Usage: lemon note --key <key> --value <value> [options]

Records something assumed. It stays an assumption until the person confirms it.

  --key <key>         a short name
  --value <value>     what was assumed
  --why <reason>      why
  --paths <p>,<p>     the files it is about
  --tool <name>       the tool (default: lemon-cli)
  --session <id>      the tool's session (default: cli-<today>)
  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --root <dir>        the LEMON data folder

Example: lemon note --key page-size --value 50 --why \"no size was given\"";

pub const WHY: &str = "Usage: lemon why <path>:<line> [--json]

Says who wrote a line, on whose instruction and why.

  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --host <name>       ask a paired host
  --root <dir>        the LEMON data folder

Example: lemon why src/index.ts:12";

pub const DECISIONS: &str = "Usage: lemon decisions [--json]

Lists the decisions and assumptions of a folder.

  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --host <name>       ask a paired host
  --root <dir>        the LEMON data folder

Example: lemon decisions --json";

pub const FLOW: &str =
    "Usage: lemon flow [<path>] [--level folder|module|file] [--wait <seconds>] [--json]

Shows the code flow of a folder, or one part of it: what it uses, what uses it, what agents did
there and what a change there reaches.

  <path>              a file, folder or symbol of the map
  --level <level>     folder (default), module or file, for the whole flow
  --wait <seconds>    how long to wait while LEMON reads the folder the first time (default 60);
                      exit 3 when it is still reading then
  --workspace <dir>   the folder (default: the current folder)
  --json              print one line of JSON
  --host <name>       ask a paired host
  --root <dir>        the LEMON data folder

Example: lemon flow --level module";

pub const CURSOR_STREAM: &str = "Usage: lemon cursor-stream [--workspace <dir>]

Passes stdin to stdout unchanged and records the usage of a cursor-agent run that goes through.

  --workspace <dir>   the folder of the run (default: the current folder)
  --root <dir>        the LEMON data folder

Example: cursor-agent -p --output-format stream-json \"Explain src\" | lemon cursor-stream";

pub const OTLP_ENV: &str = "Usage: lemon otlp-env [--json]

Prints the variables that send OpenTelemetry to LEMON.

  --json          print one line of JSON
  --root <dir>    the LEMON data folder

Example: lemon otlp-env";
