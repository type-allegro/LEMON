//! What Windows is told about an installed LEMON: the entry in the list of installed apps
//! (docs/desktop.md section 18.3), as data.
use crate::folders::BUILD_FILE;
use anyhow::{Context, Result};
use serde_json::Value as Json;
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Below `HKEY_CURRENT_USER`.
pub const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\lemonade";
/// The App User Model ID of the window (section 2.1). Windows shows notifications of a program only
/// when an entry of the Start menu has its ID.
pub const APP_ID: &str = "lemonade";
/// The class that Windows asks for when a notification of LEMON is clicked (section 10.5). The window
/// registers it for its program, and takes the clicks (desktop/window/toast.ts).
pub const ACTIVATOR: &str = "{CC12FCAB-6BEC-42F8-A445-CF393B53E343}";
/// What Windows keeps of a program that has shown notifications, and the class above.
pub fn traces() -> [String; 3] {
    [
        format!(r"Software\Classes\CLSID\{ACTIVATOR}"),
        format!(r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\{APP_ID}"),
        format!(r"Software\Microsoft\Windows\CurrentVersion\PushNotifications\Backup\{APP_ID}"),
    ]
}
pub const NAME: &str = "LEMON";
pub const MAKER: &str = "TYPE-ALLEGRO";
pub const PROGRAM: &str = "lemonade-app.exe";
pub const UNINSTALL: &str = "uninstall.exe";

#[derive(Debug, PartialEq, Eq)]
pub enum Value {
    Text(String),
    Number(u32),
}

/// An installed LEMON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub folder: PathBuf,
    pub version: String,
    /// The size of its files.
    pub bytes: u64,
}

impl Entry {
    /// What the package in `folder` says of itself.
    pub fn read(folder: &Path) -> Result<Self> {
        let about: Json = serde_json::from_slice(&fs::read(folder.join(BUILD_FILE))?)?;
        Ok(Self {
            folder: folder.to_owned(),
            version: about["version"].as_str().context("no version")?.to_owned(),
            bytes: about["bytes"].as_u64().context("no size")?,
        })
    }

    pub fn program(&self) -> PathBuf {
        self.folder.join(PROGRAM)
    }

    /// The values of the key.
    pub fn values(&self) -> Vec<(&'static str, Value)> {
        let text = |path: &Path| path.display().to_string();
        let uninstall = format!("\"{}\"", text(&self.folder.join(UNINSTALL)));
        vec![
            ("DisplayName", Value::Text(NAME.into())),
            ("DisplayVersion", Value::Text(self.version.clone())),
            (
                "DisplayIcon",
                Value::Text(format!("{},0", text(&self.program()))),
            ),
            ("Publisher", Value::Text(MAKER.into())),
            ("InstallLocation", Value::Text(text(&self.folder))),
            (
                "QuietUninstallString",
                Value::Text(format!("{uninstall} --quiet")),
            ),
            ("UninstallString", Value::Text(uninstall)),
            // In units of 1024 bytes.
            (
                "EstimatedSize",
                Value::Number(u32::try_from(self.bytes / 1024).unwrap_or(u32::MAX)),
            ),
            ("NoModify", Value::Number(1)),
            ("NoRepair", Value::Number(1)),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pack::tests::Temp;

    #[test]
    fn the_entry_says_what_is_installed_and_how_it_is_removed() {
        let temp = Temp::new("entry");
        let folder = temp.0.join("홍 길동");
        fs::create_dir(&folder).unwrap();
        assert!(Entry::read(&folder).is_err());
        let about = r#"{ "version": "0.1.0-beta.0", "bytes": 314572800 }"#;
        fs::write(folder.join(BUILD_FILE), about).unwrap();
        let values = Entry::read(&folder).unwrap().values();
        let get = |name: &str| &values.iter().find(|(key, _)| *key == name).unwrap().1;
        assert_eq!(get("DisplayName"), &Value::Text("LEMON".into()));
        assert_eq!(get("DisplayVersion"), &Value::Text("0.1.0-beta.0".into()));
        assert_eq!(get("Publisher"), &Value::Text("TYPE-ALLEGRO".into()));
        assert_eq!(get("EstimatedSize"), &Value::Number(307_200));
        // The path holds a space, so it is in quotes.
        let program = folder.join("uninstall.exe").display().to_string();
        assert_eq!(
            get("UninstallString"),
            &Value::Text(format!("\"{program}\""))
        );
        assert_eq!(
            get("QuietUninstallString"),
            &Value::Text(format!("\"{program}\" --quiet"))
        );
    }
}
