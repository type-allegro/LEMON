//! Every sentence of the setup program, in English and Korean.
use crate::job::{Problem, Records, Removed};
use std::{io, path::Path};

/// The language of the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Words {
    English,
    Korean,
}

/// A page of the window: a line in large letters and what stands below it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Said {
    pub title: String,
    pub text: String,
}

impl Words {
    fn pick(self, english: impl Into<String>, korean: impl Into<String>) -> String {
        match self {
            Self::English => english.into(),
            Self::Korean => korean.into(),
        }
    }

    fn say(self, title: (&str, &str), text: (String, String)) -> Said {
        Said {
            title: self.pick(title.0, title.1),
            text: self.pick(text.0, text.1),
        }
    }

    // ---- buttons ----------------------------------------------------------------------------

    pub fn install(self) -> String {
        self.pick("Install", "설치")
    }
    pub fn remove(self) -> String {
        self.pick("Remove", "제거")
    }
    pub fn cancel(self) -> String {
        self.pick("Cancel", "취소")
    }
    pub fn close(self) -> String {
        self.pick("Close", "닫기")
    }
    pub fn open(self) -> String {
        self.pick("Open LEMON", "LEMON 열기")
    }
    pub fn again(self) -> String {
        self.pick("Try again", "다시 시도")
    }

    // ---- pages ------------------------------------------------------------------------------

    pub fn ask_install(self, version: &str, folder: &Path) -> Said {
        let folder = folder.display();
        Said {
            title: self.pick(
                format!("Install LEMON {version}"),
                format!("LEMON {version} 설치"),
            ),
            text: self.pick(
                format!("LEMON is installed for you only, in this folder:\n{folder}"),
                format!("이 사용자만 쓰도록 다음 폴더에 설치합니다.\n{folder}"),
            ),
        }
    }

    pub fn installing(self) -> Said {
        self.say(
            ("Installing LEMON", "LEMON 설치 중"),
            (
                "The files are checked and unpacked.".into(),
                "파일을 확인하고 압축을 풉니다.".into(),
            ),
        )
    }

    pub fn installed(self, version: &str) -> Said {
        Said {
            title: self.pick(
                format!("LEMON {version} is installed"),
                format!("LEMON {version}을 설치했습니다"),
            ),
            text: self.pick(
                "LEMON is in the Start menu. In a conversation, type /lemon app in Claude Code or $lemon app in Codex.",
                "시작 메뉴에 LEMON이 있습니다. Claude Code에서는 /lemon app, Codex에서는 $lemon app을 입력하면 창이 열립니다.",
            ),
        }
    }

    pub fn ask_remove(self) -> Said {
        self.say(
            ("Remove LEMON", "LEMON 제거"),
            (
                "Claude Code, Codex and Cursor are disconnected from LEMON, and the program is removed.".into(),
                "Claude Code, Codex, Cursor에서 LEMON 연결을 끊고 프로그램을 지웁니다.".into(),
            ),
        )
    }

    /// The question about the records.
    pub fn with_data(self, records: &Path) -> String {
        let records = records.display();
        self.pick(
            format!("Remove my records too ({records})"),
            format!("기록도 지우기 ({records})"),
        )
    }

    pub fn removing(self) -> Said {
        self.say(
            ("Removing LEMON", "LEMON 제거 중"),
            ("This takes a few seconds.".into(), "몇 초 걸립니다.".into()),
        )
    }

    pub fn removed(self, removed: &Removed) -> Said {
        let mut lines = Vec::new();
        if let Some(named) = &removed.named {
            if named.is_empty() {
                lines.push(self.pick(
                    "The agents could not be disconnected. Look for lemonade in the settings of Claude Code, Codex and Cursor.",
                    "에이전트의 연결을 끊지 못했습니다. Claude Code, Codex, Cursor의 설정에 lemonade가 있는지 확인하세요.",
                ));
            } else {
                lines.push(self.pick(
                    "Not every agent could be disconnected. LEMON is still named in:",
                    "연결을 끊지 못한 에이전트가 있습니다. 다음 파일에 LEMON이 남아 있습니다.",
                ));
                lines.extend(named.iter().cloned());
            }
        }
        if !removed.left.is_empty() {
            lines.push(self.pick(
                "These could not be removed:",
                "다음 항목을 지우지 못했습니다.",
            ));
            lines.extend(removed.left.iter().map(|path| path.display().to_string()));
        }
        match &removed.records {
            Records::None => {}
            Records::Kept(folder) => {
                let folder = folder.display();
                lines.push(self.pick(
                    format!("Your records are kept in {folder}. Delete this folder when you do not need them."),
                    format!("기록은 {folder} 폴더에 그대로 있습니다. 필요 없으면 이 폴더를 지우세요."),
                ));
            }
            Records::Removed if removed.left.is_empty() => {
                lines.push(self.pick("Your records are removed.", "기록도 지웠습니다."));
            }
            Records::Removed => {}
            Records::Foreign(folder) => {
                let folder = folder.display();
                lines.push(self.pick(
                    format!("The folder {folder} does not look like LEMON's and was left alone."),
                    format!("{folder} 폴더는 LEMON의 것으로 보이지 않아 그대로 두었습니다."),
                ));
            }
        }
        self.say(
            ("LEMON is removed", "LEMON을 제거했습니다"),
            (lines.join("\n"), lines.join("\n")),
        )
    }

    pub fn problem(self, problem: &Problem, removing: bool) -> Said {
        let why = match problem {
            Problem::Damaged => self.pick(
                "This file is damaged or was not downloaded to its end. Download it again.",
                "파일이 손상되었거나 끝까지 내려받지 못했습니다. 다시 내려받으세요.",
            ),
            Problem::InUse(file) => {
                let file = file.display();
                self.pick(
                    format!("LEMON is open or another program uses a file of it. Close its window and try again.\n{file}"),
                    format!("LEMON이 열려 있거나 다른 프로그램이 LEMON의 파일을 쓰고 있습니다. 창을 닫고 다시 시도하세요.\n{file}"),
                )
            }
            Problem::Host => self.pick(
                "The background program of LEMON does not stop. Try again in a moment.",
                "LEMON의 백그라운드 프로그램이 끝나지 않습니다. 잠시 뒤 다시 시도하세요.",
            ),
            Problem::Foreign(folder) => {
                let folder = folder.display();
                self.pick(
                    format!("There is a folder that is not LEMON's:\n{folder}"),
                    format!("같은 이름의 폴더가 이미 있고, LEMON의 것이 아닙니다.\n{folder}"),
                )
            }
            Problem::Missing(folder) => {
                let folder = folder.display();
                self.pick(
                    format!("LEMON is not in its folder:\n{folder}"),
                    format!("다음 폴더에 LEMON이 없습니다.\n{folder}"),
                )
            }
            Problem::Failed(folder, error) if error.kind() == io::ErrorKind::StorageFull => {
                let folder = folder.display();
                self.pick(
                    format!("There is not enough free space for LEMON:\n{folder}"),
                    format!("LEMON을 설치할 공간이 부족합니다.\n{folder}"),
                )
            }
            Problem::Failed(folder, error) => {
                let folder = folder.display();
                self.pick(
                    format!("The folder cannot be written:\n{folder}\n{error}"),
                    format!("폴더에 쓸 수 없습니다.\n{folder}\n{error}"),
                )
            }
            Problem::Cancelled => self.pick("You cancelled.", "취소했습니다."),
        };
        let nothing = self.pick("Nothing was changed.", "바뀐 것은 없습니다.");
        let title = match removing {
            false => ("LEMON is not installed", "LEMON을 설치하지 못했습니다"),
            true => ("LEMON is not removed", "LEMON을 제거하지 못했습니다"),
        };
        let text = format!("{why}\n\n{nothing}");
        self.say(title, (text.clone(), text))
    }

    /// A program that is neither a whole setup program nor in an installed folder.
    pub fn arguments(self) -> String {
        self.pick(
            "Use: setup.exe [--quiet], or uninstall.exe [--quiet] [--with-data]",
            "사용법: setup.exe [--quiet] 또는 uninstall.exe [--quiet] [--with-data]",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn a_removed_lemon_names_what_is_left_and_where_the_records_are() {
        let removed = Removed {
            named: Some(vec!["~/.codex/hooks.json".into()]),
            left: vec![],
            records: Records::Kept(PathBuf::from("/data/lemonade")),
            program: None,
        };
        for words in [Words::English, Words::Korean] {
            let said = words.removed(&removed);
            assert!(said.text.contains("~/.codex/hooks.json"));
            assert!(said.text.contains("/data/lemonade"));
        }
        let clean = Removed {
            named: None,
            left: vec![],
            records: Records::None,
            program: None,
        };
        assert_eq!(Words::English.removed(&clean).text, "");
    }

    #[test]
    fn every_problem_says_that_nothing_was_changed() {
        let folder = PathBuf::from("/x");
        let problems = [
            Problem::Damaged,
            Problem::InUse(folder.clone()),
            Problem::Host,
            Problem::Foreign(folder.clone()),
            Problem::Missing(folder.clone()),
            Problem::Failed(folder.clone(), io::ErrorKind::StorageFull.into()),
            Problem::Failed(folder, io::ErrorKind::PermissionDenied.into()),
            Problem::Cancelled,
        ];
        for problem in &problems {
            for removing in [false, true] {
                let said = Words::English.problem(problem, removing);
                assert!(said.text.ends_with("Nothing was changed."), "{said:?}");
                let said = Words::Korean.problem(problem, removing);
                assert!(said.text.ends_with("바뀐 것은 없습니다."), "{said:?}");
            }
        }
    }
}
