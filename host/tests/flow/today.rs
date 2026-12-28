//! `Activity: today` starts at midnight on the person's clock (docs/extension.md section 12.7): the
//! time the client sends, else the host's own midnight, never the UTC one.
use super::{support::Rig, zone::in_zone};
use lemonade_host::flow::live::day_start;
use rusqlite::Connection;
use serde_json::{Value, json};

const HOUR: i64 = 3_600_000;
/// 2027-01-15 01:00 UTC: 10:00 in Seoul, 17:00 of the day before in Los Angeles.
const NOW: i64 = 1_799_974_800_000;

/// A workspace whose suite passed `ago` hours before `NOW`.
fn tested(ago: i64) -> Rig {
    let rig = Rig::new(&[
        ("package.json", r#"{"name":"w","type":"module"}"#),
        ("src/util.js", "export function util() {}\n"),
        ("test/util.test.js", "import '../src/util.js';\n"),
    ]);
    rig.start("s1", NOW - ago * HOUR - 1_000);
    rig.command("s1", NOW - ago * HOUR, "npm test", false, "ok");
    rig
}

/// What the tests box says of the suite with these parameters: `passed` when the check is in the
/// activity window, `not-run` when it is not.
fn result(rig: &Rig, params: Value) -> Value {
    let mut params = params;
    params["level"] = json!("module");
    let graph = rig.graph(params, NOW);
    let tests = graph["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["level"] == "tests")
        .unwrap_or_else(|| panic!("no tests box in {graph}"));
    tests["tests"][0]["result"].clone()
}

#[test]
fn today_starts_at_the_hosts_midnight_when_the_client_sends_none() {
    if !in_zone(
        "KST-9",
        "today::today_starts_at_the_hosts_midnight_when_the_client_sends_none",
    ) {
        return;
    }
    let today = json!({"activity": "today"});
    // 08:00 this morning in Seoul, 23:00 of the day before in UTC.
    assert_eq!(result(&tested(2), today.clone()), "passed");
    // 23:00 last night in Seoul.
    assert_eq!(result(&tested(11), today), "not-run");
}

#[test]
fn today_starts_when_the_client_says_the_persons_day_does() {
    // The person's midnight in Seoul, whatever zone this host is in.
    let midnight = NOW - 10 * HOUR;
    let today = json!({"activity": "today", "today": midnight});
    assert_eq!(result(&tested(9), today.clone()), "passed");
    assert_eq!(result(&tested(11), today), "not-run");
    // The other windows do not start there.
    let hour = json!({"activity": "hour", "today": midnight});
    assert_eq!(result(&tested(9), hour), "not-run");
    // A start no day can have is held within two days, so that a wrong clock reads no whole journal.
    let zero = json!({"activity": "today", "today": 0});
    assert_eq!(result(&tested(47), zero.clone()), "passed");
    assert_eq!(result(&tested(49), zero), "not-run");
    let ahead = json!({"activity": "today", "today": NOW + 72 * HOUR});
    assert_eq!(result(&tested(1), ahead), "not-run");
}

#[test]
fn a_nodes_panel_takes_the_start_of_the_day_and_keeps_its_seven_days() {
    let rig = tested(30);
    rig.refresh(NOW);
    let node = json!({"node": "t:test/"});
    let with = json!({"node": "t:test/", "today": NOW - 10 * HOUR});
    assert_eq!(
        rig.call("flow.node", with, NOW)["node"],
        rig.call("flow.node", node, NOW)["node"]
    );
}

/// The start of the day of `at`, both as `YYYY-MM-DDTHH:MM:SSZ`.
fn starts(at: &str) -> String {
    let c = Connection::open_in_memory().unwrap();
    let ms: i64 = c
        .query_row(
            "SELECT CAST(strftime('%s', ?1) AS INTEGER) * 1000",
            [at],
            |r| r.get(0),
        )
        .unwrap();
    let start = day_start(&c, ms + 999);
    assert_eq!(start % 1000, 0, "a whole second");
    c.query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ?1, 'unixepoch')",
        [start / 1000],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn a_day_starts_at_midnight_east_and_west_of_utc() {
    let test = "today::a_day_starts_at_midnight_east_and_west_of_utc";
    if in_zone("KST-9", test) {
        assert_eq!(starts("2026-12-22T01:00:00Z"), "2026-12-21T15:00:00Z");
        assert_eq!(starts("2026-12-21T15:00:00Z"), "2026-12-21T15:00:00Z");
        assert_eq!(starts("2026-12-21T14:59:59Z"), "2026-12-20T15:00:00Z");
    }
    if in_zone("PST8", test) {
        assert_eq!(starts("2026-12-22T04:00:00Z"), "2026-12-21T08:00:00Z");
        assert_eq!(starts("2026-12-21T07:59:59Z"), "2026-12-20T08:00:00Z");
    }
    // A time SQLite has no calendar for still answers.
    let c = Connection::open_in_memory().unwrap();
    assert_eq!(day_start(&c, i64::MAX) % 86_400_000, 0);
    assert_eq!(day_start(&c, i64::MIN / 2) % 86_400_000, 0);
}

/// A laptop travels while its host runs on. A program on Windows cannot change the `TZ` its C runtime
/// reads.
#[cfg(unix)]
#[test]
fn a_host_that_runs_on_sees_the_new_time_zone() {
    let test = "today::a_host_that_runs_on_sees_the_new_time_zone";
    if in_zone("KST-9", test) {
        assert_eq!(starts("2026-12-22T01:00:00Z"), "2026-12-21T15:00:00Z");
        // SAFETY: this process runs this test alone.
        unsafe { std::env::set_var("TZ", "PST8") };
        assert_eq!(starts("2026-12-22T01:00:00Z"), "2026-12-21T08:00:00Z");
    }
}

/// The days the clocks change on. Windows reads no rules in `TZ`.
#[cfg(unix)]
#[test]
fn a_day_the_clocks_change_on_starts_at_its_own_midnight() {
    let test = "today::a_day_the_clocks_change_on_starts_at_its_own_midnight";
    // Berlin: 29 March 2026 has 23 hours, 25 October 25.
    if in_zone("CET-1CEST,M3.5.0,M10.5.0/3", test) {
        for at in ["2026-03-29T10:00:00Z", "2026-03-29T00:30:00Z"] {
            assert_eq!(starts(at), "2026-03-28T23:00:00Z", "{at}");
        }
        assert_eq!(starts("2026-03-29T21:59:59Z"), "2026-03-28T23:00:00Z");
        assert_eq!(starts("2026-03-29T22:00:00Z"), "2026-03-29T22:00:00Z");
        for at in ["2026-10-25T11:00:00Z", "2026-10-25T00:30:00Z"] {
            assert_eq!(starts(at), "2026-10-24T22:00:00Z", "{at}");
        }
        assert_eq!(starts("2026-10-25T22:59:59Z"), "2026-10-24T22:00:00Z");
        assert_eq!(starts("2026-10-25T23:00:00Z"), "2026-10-25T23:00:00Z");
    }
    // Santiago: 6 September 2026 has no midnight, it starts at 01:00; on 5 April the clocks go back
    // at midnight, to 23:00 of the day before.
    if in_zone("<-04>4<-03>,M9.1.6/24,M4.1.6/24", test) {
        assert_eq!(starts("2026-09-06T15:00:00Z"), "2026-09-06T04:00:00Z");
        assert_eq!(starts("2026-09-06T03:59:59Z"), "2026-09-05T04:00:00Z");
        assert_eq!(starts("2026-04-05T16:00:00Z"), "2026-04-05T04:00:00Z");
        assert_eq!(starts("2026-04-05T03:30:00Z"), "2026-04-04T03:00:00Z");
    }
}
