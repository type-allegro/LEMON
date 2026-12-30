//! What `lemonade plan set` and `lemonade plan report` take, written out (docs/desktop.md section
//! 8.5). An agent with the tools has their schemas; one without them has only these words.

/// A plan, as `set_plan` takes it.
pub const SET: &str = r#"{"title": "Dates in exports", "features": [
  {"name": "Dates", "steps": [
    {"id": "read-dates", "name": "Read dates", "size": 2, "minutes": 10, "state": "doing",
     "tasks": ["From a file", "From the clipboard"]},
    {"id": "export-dates", "name": "Export dates", "size": 3, "minutes": 15,
     "after": ["read-dates"]}
  ]}
]}"#;

/// Changes of that plan, as `report_progress` takes them.
pub const REPORT: &str = r#"{"changes": [
  {"op": "start", "step": "read-dates", "now": "Reading dates with a time zone"},
  {"op": "task_done", "step": "read-dates", "task": "From a file"},
  {"op": "add", "step": "check-dates", "name": "Check wrong dates", "size": 1, "minutes": 5,
   "feature": "Dates", "after": ["read-dates"], "reason": "Some files have no year"}
]}"#;

#[cfg(test)]
mod tests {
    use super::super::input;
    use super::*;
    use serde_json::Value;

    #[test]
    fn the_forms_are_what_the_tools_take() {
        let plan = input::plan(&serde_json::from_str(SET).unwrap()).unwrap();
        let minutes = plan.features[0].steps.iter().map(|step| step.minutes);
        assert_eq!(minutes.collect::<Vec<_>>(), [Some(10.0), Some(15.0)]);
        let report: Value = serde_json::from_str(REPORT).unwrap();
        let changes = input::changes(&report["changes"]).unwrap();
        assert_eq!(changes.len(), 3);
    }
}
