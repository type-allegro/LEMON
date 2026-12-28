//! The archive at the end of the setup program. The file is the program, then a .tar.gz, then a line
//! of JSON about the archive, then the length of that line and a mark. A file that was cut off
//! while it was downloaded has no mark. scripts/package/windows.mjs writes it.
use anyhow::{Context, Result, ensure};
use flate2::read::GzDecoder;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::{Component, Path},
};
use tar::EntryType;

const MARK: &[u8; 8] = b"LEMONPKG";
/// The length of the line as 4 bytes, and the mark.
const END: u64 = 12;
/// A longer line is not ours.
const LONGEST: u64 = 4096;
const PIECE: usize = 1 << 20;

/// Gets how much is done, from 0 to 1, and says whether to go on.
pub type Told<'a> = &'a mut dyn FnMut(f64) -> bool;

/// The archive of a setup program.
#[derive(Debug)]
pub struct Pack {
    file: File,
    /// Where the archive begins, which is the length of the program itself.
    start: u64,
    length: u64,
    sha256: String,
    pub version: String,
}

impl Pack {
    /// The archive at the end of `program`, or nothing when it has none.
    pub fn open(program: &Path) -> Result<Option<Self>> {
        let mut file = File::open(program)?;
        let all = file.metadata()?.len();
        if all < END {
            return Ok(None);
        }
        let mut end = [0; END as usize];
        file.seek(SeekFrom::Start(all - END))?;
        file.read_exact(&mut end)?;
        let (told, mark) = end.split_at(4);
        if mark != MARK {
            return Ok(None);
        }
        let told = u64::from(u32::from_le_bytes(told.try_into()?));
        ensure!(told <= LONGEST && told + END <= all, "a wrong end");
        let mut line = vec![0; told as usize];
        file.seek(SeekFrom::Start(all - END - told))?;
        file.read_exact(&mut line)?;
        let about: Value = serde_json::from_slice(&line)?;
        let length = about["length"].as_u64().context("no length")?;
        Ok(Some(Self {
            file,
            start: (all - END - told)
                .checked_sub(length)
                .context("a file that is too short")?,
            length,
            sha256: about["sha256"].as_str().context("no checksum")?.to_owned(),
            version: about["version"].as_str().context("no version")?.to_owned(),
        }))
    }

    fn archive<'a>(&'a mut self, told: Told<'a>) -> io::Result<Watched<'a>> {
        self.file.seek(SeekFrom::Start(self.start))?;
        Ok(Watched {
            file: (&mut self.file).take(self.length),
            length: self.length,
            read: 0,
            told,
        })
    }

    /// Whether the archive is the one that was packed.
    pub fn whole(&mut self, told: Told) -> Result<bool> {
        let wanted = self.sha256.clone();
        let mut archive = self.archive(told)?;
        let mut digest = Sha256::new();
        let mut piece = vec![0; PIECE];
        loop {
            match archive.read(&mut piece)? {
                0 => break,
                count => digest.update(&piece[..count]),
            }
        }
        Ok(hex(&digest.finalize()) == wanted)
    }

    /// Unpacks everything into `folder`, which exists. No file leaves it.
    pub fn unpack(&mut self, folder: &Path, told: Told) -> io::Result<()> {
        let mut archive = tar::Archive::new(GzDecoder::new(self.archive(told)?));
        for entry in archive.entries()? {
            let mut entry = entry?;
            let name = entry.path()?.into_owned();
            // The crate's own way asks Windows for the full name of every folder, which fails under
            // wine for a long one.
            if !name
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
            {
                return Err(io::Error::other("a name that leaves the folder"));
            }
            let path = folder.join(name);
            match entry.header().entry_type() {
                EntryType::Directory => fs::create_dir_all(path)?,
                EntryType::Regular => {
                    fs::create_dir_all(path.parent().unwrap_or(folder))?;
                    io::copy(&mut entry, &mut File::create(path)?)?;
                }
                _ => return Err(io::Error::other("neither a file nor a folder")),
            }
        }
        Ok(())
    }

    /// Writes the program without its archive: the one that stays installed and removes LEMON.
    pub fn write_program(&mut self, path: &Path) -> io::Result<()> {
        self.file.seek(SeekFrom::Start(0))?;
        io::copy(
            &mut (&mut self.file).take(self.start),
            &mut File::create(path)?,
        )?;
        Ok(())
    }
}

/// Reads the archive and says how far it is.
struct Watched<'a> {
    file: io::Take<&'a mut File>,
    length: u64,
    read: u64,
    told: Told<'a>,
}

impl Read for Watched<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.file.read(buffer)?;
        self.read += count as u64;
        if (self.told)(self.read as f64 / self.length.max(1) as f64) {
            Ok(count)
        } else {
            Err(io::Error::other("stopped"))
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::fs;

    /// What goes behind a program, as scripts/package/windows.mjs writes it.
    pub fn ending(archive: &[u8], version: &str) -> Vec<u8> {
        let line = serde_json::json!({
            "version": version,
            "length": archive.len(),
            "sha256": hex(&Sha256::digest(archive)),
        })
        .to_string();
        let length = (line.len() as u32).to_le_bytes();
        [archive, line.as_bytes(), &length, MARK].concat()
    }

    pub fn archive(files: &[(&str, &str)]) -> Vec<u8> {
        let gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        let mut tar = tar::Builder::new(gzip);
        for (name, text) in files {
            let mut header = tar::Header::new_ustar();
            header.set_size(text.len() as u64);
            header.set_mode(0o644);
            // The builder refuses names that a broken archive can hold.
            header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            header.set_cksum();
            tar.append(&header, text.as_bytes()).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap()
    }

    const PROGRAM: &[u8] = b"MZ the program itself";

    fn setup(folder: &Path, end: &[u8]) -> std::path::PathBuf {
        let path = folder.join("setup.exe");
        fs::write(&path, [PROGRAM, end].concat()).unwrap();
        path
    }

    #[test]
    fn the_archive_is_checked_unpacked_and_left_out_of_the_installed_program() {
        let temp = Temp::new("whole");
        let packed = archive(&[("a.txt", "first"), ("b/c.txt", "second")]);
        let path = setup(&temp.0, &ending(&packed, "1.2.3-beta.4"));
        let mut pack = Pack::open(&path).unwrap().unwrap();
        assert_eq!(pack.version, "1.2.3-beta.4");
        let mut last = 0.0;
        assert!(
            pack.whole(&mut |part| {
                last = part;
                true
            })
            .unwrap()
        );
        assert_eq!(last, 1.0);
        let folder = temp.0.join("한글 folder");
        fs::create_dir(&folder).unwrap();
        pack.unpack(&folder, &mut |_| true).unwrap();
        assert_eq!(fs::read_to_string(folder.join("a.txt")).unwrap(), "first");
        assert_eq!(
            fs::read_to_string(folder.join("b/c.txt")).unwrap(),
            "second"
        );
        let program = folder.join("uninstall.exe");
        pack.write_program(&program).unwrap();
        assert_eq!(fs::read(&program).unwrap(), PROGRAM);
        assert!(Pack::open(&program).unwrap().is_none());
    }

    #[test]
    fn a_damaged_or_a_shortened_file_is_not_whole() {
        let temp = Temp::new("damaged");
        let mut end = ending(&archive(&[("a.txt", "first")]), "1.0.0");
        end[20] ^= 1;
        let mut pack = Pack::open(&setup(&temp.0, &end)).unwrap().unwrap();
        assert!(!pack.whole(&mut |_| true).unwrap());
        end[20] ^= 1;
        // The front of the archive is missing, then its end.
        assert!(
            Pack::open(&setup(&temp.0, &end[..end.len() - 1]))
                .unwrap()
                .is_none()
        );
        let path = temp.0.join("short.exe");
        fs::write(&path, &end[end.len() - 120..]).unwrap();
        assert!(Pack::open(&path).is_err());
    }

    #[test]
    fn reading_stops_when_it_is_told_to() {
        let temp = Temp::new("stopped");
        let path = setup(&temp.0, &ending(&archive(&[("a.txt", "first")]), "1.0.0"));
        let mut pack = Pack::open(&path).unwrap().unwrap();
        assert!(pack.whole(&mut |_| false).is_err());
        assert!(pack.unpack(&temp.0, &mut |_| false).is_err());
        assert!(!temp.0.join("a.txt").exists());
    }

    #[test]
    fn no_file_leaves_the_folder() {
        let temp = Temp::new("outside");
        let path = setup(&temp.0, &ending(&archive(&[("../out.txt", "x")]), "1.0.0"));
        let inside = temp.0.join("inside");
        fs::create_dir(&inside).unwrap();
        let mut pack = Pack::open(&path).unwrap().unwrap();
        assert!(pack.unpack(&inside, &mut |_| true).is_err());
        assert!(!temp.0.join("out.txt").exists());
    }

    /// A folder of a test, which goes with it.
    pub struct Temp(pub std::path::PathBuf);

    impl Temp {
        pub fn new(name: &str) -> Self {
            let folder =
                std::env::temp_dir().join(format!("lemonade-setup-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            fs::create_dir_all(&folder).unwrap();
            Self(folder)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
