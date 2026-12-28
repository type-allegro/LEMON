//! The window of the setup program: one task dialog of Windows whose pages follow each other
//! (docs/desktop.md section 18.3).
use crate::{
    entry::{Entry, PROGRAM},
    folders::Places,
    job::{self, Problem, Removed},
    pack::Pack,
    system::{Windows, remove_later},
    words::{Said, Words},
};
use std::{
    cell::RefCell,
    mem,
    path::PathBuf,
    ptr,
    rc::Rc,
    sync::{Arc, Mutex, PoisonError},
    thread,
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, S_FALSE, S_OK, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Controls::{
                LIM_LARGE, LoadIconMetric, TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS,
                TASKDIALOGCONFIG, TDF_CALLBACK_TIMER, TDF_SHOW_MARQUEE_PROGRESS_BAR,
                TDF_SHOW_PROGRESS_BAR, TDF_SIZE_TO_CONTENT, TDF_USE_HICON_MAIN,
                TDF_VERIFICATION_FLAG_CHECKED, TDM_CLICK_BUTTON, TDM_ENABLE_BUTTON,
                TDM_NAVIGATE_PAGE, TDM_SET_PROGRESS_BAR_MARQUEE, TDM_SET_PROGRESS_BAR_POS,
                TDN_BUTTON_CLICKED, TDN_NAVIGATED, TDN_TIMER, TDN_VERIFICATION_CLICKED,
                TaskDialogIndirect,
            },
            WindowsAndMessaging::{HICON, IDCANCEL, SendMessageW},
        },
    },
    core::{BOOL, HRESULT, PCWSTR},
};

/// What the program was started for.
#[derive(Debug)]
pub enum Work {
    Install(Pack),
    Remove { own: PathBuf, with_data: bool },
}

#[derive(Debug)]
enum Done {
    Installed(Entry),
    Removed(Removed),
}

const START: i32 = 100;
const OPEN: i32 = 101;
/// The number of the icon in the resources of the program.
const ICON: usize = 1;

/// What a page shows. The dialog reads its texts for as long as the page is there.
struct Page {
    title: Vec<u16>,
    text: Vec<u16>,
    check: Vec<u16>,
    is_checked: bool,
    /// The first one is the one that Enter presses.
    buttons: Vec<(i32, Vec<u16>)>,
    bar: Bar,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Bar {
    None,
    Part,
    Moving,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

impl Page {
    fn new(said: &Said, buttons: &[(i32, String)]) -> Self {
        Self {
            title: wide(&said.title),
            text: wide(&said.text),
            check: Vec::new(),
            is_checked: false,
            buttons: buttons.iter().map(|(id, text)| (*id, wide(text))).collect(),
            bar: Bar::None,
        }
    }
}

/// How far the work is. The thread that works writes it, the window reads it.
#[derive(Default)]
struct Progress {
    part: f64,
    cancelled: bool,
    finished: Option<(Work, Result<Done, Problem>)>,
}

struct State {
    words: Words,
    places: Places,
    system: Windows,
    /// Taken while a thread does it.
    work: Option<Work>,
    progress: Arc<Mutex<Progress>>,
    busy: bool,
    removing: bool,
    open: bool,
    /// The file of this program after removing LEMON.
    gone: Option<PathBuf>,
    code: i32,
}

/// What the window does next. No state is borrowed then: a message to the window calls back.
enum Next {
    Nothing,
    Stay,
    Show(Page),
    Part(f64),
    Close,
}

impl State {
    fn first(&self) -> Page {
        let (words, cancel) = (self.words, (IDCANCEL.0, self.words.cancel()));
        match &self.work {
            Some(Work::Install(pack)) => {
                let said = words.ask_install(&pack.version, &self.places.target);
                Page::new(&said, &[(START, words.install()), cancel])
            }
            _ => {
                let mut page = Page::new(&words.ask_remove(), &[(START, words.remove()), cancel]);
                if self.places.records.exists() {
                    page.check = wide(&words.with_data(&self.places.records));
                    page.is_checked =
                        matches!(self.work, Some(Work::Remove { with_data, .. }) if with_data);
                }
                page
            }
        }
    }

    fn start(&mut self) -> Next {
        let Some(mut work) = self.work.take() else {
            return Next::Stay;
        };
        self.busy = true;
        self.progress = Arc::default();
        let (progress, places, system) = (
            self.progress.clone(),
            self.places.clone(),
            self.system.clone(),
        );
        thread::spawn(move || {
            let now = || progress.lock().unwrap_or_else(PoisonError::into_inner);
            let done = match &mut work {
                Work::Install(pack) => job::install(pack, &places, &system, &mut |part| {
                    now().part = part;
                    !now().cancelled
                })
                .map(Done::Installed),
                Work::Remove { own, with_data } => {
                    job::remove(&places, own, *with_data, &system).map(Done::Removed)
                }
            };
            now().finished = Some((work, done));
        });
        let words = self.words;
        let (said, bar) = match self.removing {
            true => (words.removing(), Bar::Moving),
            false => (words.installing(), Bar::Part),
        };
        Next::Show(Page {
            bar,
            ..Page::new(&said, &[(IDCANCEL.0, words.cancel())])
        })
    }

    fn look(&mut self) -> Next {
        let mut progress = self.progress.lock().unwrap_or_else(PoisonError::into_inner);
        let Some((work, done)) = progress.finished.take() else {
            return Next::Part(progress.part);
        };
        drop(progress);
        self.busy = false;
        self.work = Some(work);
        let words = self.words;
        let close = (IDCANCEL.0, words.close());
        self.code = match &done {
            Ok(Done::Installed(_)) => 0,
            Ok(Done::Removed(removed)) => removed.code(),
            Err(problem) => problem.code(),
        };
        match done {
            Ok(Done::Installed(entry)) => Next::Show(Page::new(
                &words.installed(&entry.version),
                &[(OPEN, words.open()), close],
            )),
            Ok(Done::Removed(removed)) => {
                let page = Page::new(&words.removed(&removed), &[close]);
                self.gone = removed.program;
                Next::Show(page)
            }
            Err(Problem::Cancelled) => Next::Close,
            Err(problem) => {
                let again = matches!(
                    problem,
                    Problem::InUse(_) | Problem::Host | Problem::Failed(..)
                );
                let again = again.then(|| (START, words.again()));
                let buttons: Vec<_> = again.into_iter().chain([close]).collect();
                Next::Show(Page::new(&words.problem(&problem, self.removing), &buttons))
            }
        }
    }

    fn pressed(&mut self, button: i32) -> Next {
        if self.busy {
            self.progress
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .cancelled = true;
            return Next::Stay;
        }
        match button {
            START => self.start(),
            _ => {
                self.open = button == OPEN;
                Next::Nothing
            }
        }
    }
}

/// A page and its description for Windows, which points to the texts and the buttons.
struct Shown {
    config: TASKDIALOGCONFIG,
    _buttons: Vec<TASKDIALOG_BUTTON>,
    _page: Page,
}

struct Dialog {
    state: RefCell<State>,
    /// Every page there was: the dialog reads its page for as long as it shows it.
    pages: RefCell<Vec<Rc<Shown>>>,
    icon: HICON,
}

impl Dialog {
    fn describe(&self, page: Page) -> Rc<Shown> {
        let text = |text: &Vec<u16>| match text.len() {
            0 => PCWSTR::null(),
            _ => PCWSTR(text.as_ptr()),
        };
        let buttons: Vec<_> = page
            .buttons
            .iter()
            .map(|(id, label)| TASKDIALOG_BUTTON {
                nButtonID: *id,
                pszButtonText: text(label),
            })
            .collect();
        let bar = match page.bar {
            Bar::None => Default::default(),
            Bar::Part => TDF_SHOW_PROGRESS_BAR | TDF_CALLBACK_TIMER,
            Bar::Moving => TDF_SHOW_MARQUEE_PROGRESS_BAR | TDF_CALLBACK_TIMER,
        };
        let check = match page.is_checked {
            true => TDF_VERIFICATION_FLAG_CHECKED,
            false => Default::default(),
        };
        let mut config = TASKDIALOGCONFIG {
            cbSize: mem::size_of::<TASKDIALOGCONFIG>() as u32,
            dwFlags: TDF_USE_HICON_MAIN | TDF_SIZE_TO_CONTENT | bar | check,
            pszWindowTitle: TITLE,
            pszMainInstruction: text(&page.title),
            pszContent: text(&page.text),
            pszVerificationText: text(&page.check),
            cButtons: buttons.len() as u32,
            pButtons: buttons.as_ptr(),
            nDefaultButton: page.buttons[0].0,
            pfCallback: Some(called),
            lpCallbackData: ptr::from_ref(self) as isize,
            ..Default::default()
        };
        config.Anonymous1.hMainIcon = self.icon;
        let shown = Rc::new(Shown {
            config,
            _buttons: buttons,
            _page: page,
        });
        self.pages.borrow_mut().push(shown.clone());
        shown
    }

    fn send(&self, window: HWND, message: i32, first: usize, second: isize) {
        unsafe {
            SendMessageW(
                window,
                message as u32,
                Some(WPARAM(first)),
                Some(LPARAM(second)),
            )
        };
    }

    fn act(&self, window: HWND, next: Next) -> HRESULT {
        match next {
            Next::Nothing => return S_OK,
            Next::Stay => {}
            Next::Show(page) => {
                let shown = self.describe(page);
                self.send(
                    window,
                    TDM_NAVIGATE_PAGE.0,
                    0,
                    ptr::from_ref(&shown.config) as isize,
                );
            }
            Next::Part(part) => {
                self.send(
                    window,
                    TDM_SET_PROGRESS_BAR_POS.0,
                    (part * 100.0) as usize,
                    0,
                );
            }
            Next::Close => self.send(window, TDM_CLICK_BUTTON.0, IDCANCEL.0 as usize, 0),
        }
        S_FALSE
    }

    fn show(&self, page: Page) -> i32 {
        let page = self.describe(page);
        // Windows greys the check box of a dialog that names no place for its state. What was ticked is
        // told by `TDN_VERIFICATION_CLICKED`.
        let mut is_checked = BOOL::default();
        let shown = unsafe { TaskDialogIndirect(&page.config, None, None, Some(&mut is_checked)) };
        let state = self.state.borrow();
        if let Err(error) = shown {
            eprintln!("{error}");
            return 1;
        }
        if let Some(program) = &state.gone {
            remove_later(program);
        }
        if state.open {
            let _ = state.system.open(&state.places.target.join(PROGRAM));
        }
        state.code
    }
}

/// The name in the bar of the window.
const TITLE: PCWSTR = windows::core::w!("LEMON");

unsafe extern "system" fn called(
    window: HWND,
    message: TASKDIALOG_NOTIFICATIONS,
    first: WPARAM,
    _second: LPARAM,
    data: isize,
) -> HRESULT {
    let dialog = unsafe { &*(data as *const Dialog) };
    let next = {
        let mut state = dialog.state.borrow_mut();
        match message {
            TDN_BUTTON_CLICKED => state.pressed(first.0 as i32),
            TDN_TIMER if state.busy => state.look(),
            TDN_VERIFICATION_CLICKED => {
                if let Some(Work::Remove { with_data, .. }) = &mut state.work {
                    *with_data = first.0 != 0;
                }
                Next::Nothing
            }
            TDN_NAVIGATED if state.busy && state.removing => {
                drop(state);
                // Removing goes to its end: there is nothing to come back to.
                dialog.send(window, TDM_ENABLE_BUTTON.0, IDCANCEL.0 as usize, 0);
                dialog.send(window, TDM_SET_PROGRESS_BAR_MARQUEE.0, 1, 0);
                Next::Nothing
            }
            _ => Next::Nothing,
        }
    };
    dialog.act(window, next)
}

fn icon() -> HICON {
    unsafe {
        let own = GetModuleHandleW(None).unwrap_or_default();
        LoadIconMetric(Some(own.into()), PCWSTR(ICON as *const u16), LIM_LARGE).unwrap_or_default()
    }
}

/// Shows the window and does the work when the person says so. Without work the file is damaged,
/// and the window says that. Returns the exit code.
pub fn show(work: Option<Work>, places: Places, system: Windows, words: Words) -> i32 {
    let problem = work.is_none().then_some(Problem::Damaged);
    let state = State {
        words,
        places,
        system,
        removing: matches!(work, Some(Work::Remove { .. })),
        work,
        progress: Arc::default(),
        busy: false,
        open: false,
        gone: None,
        code: problem.as_ref().unwrap_or(&Problem::Cancelled).code(),
    };
    let page = match problem {
        Some(problem) => Page::new(
            &words.problem(&problem, false),
            &[(IDCANCEL.0, words.close())],
        ),
        None => state.first(),
    };
    let dialog = Dialog {
        state: RefCell::new(state),
        pages: RefCell::default(),
        icon: icon(),
    };
    dialog.show(page)
}
