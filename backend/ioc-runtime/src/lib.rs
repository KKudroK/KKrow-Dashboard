use anyhow::{Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub const KEY_REJECTED_EXIT_CODE: u8 = 77;

pub struct CaseLock {
    path: PathBuf,
}

impl CaseLock {
    pub fn new(database: &Path, case_id: &str) -> Result<Self> {
        let database = std::path::absolute(database)?;
        let database = match fs::canonicalize(&database) {
            Ok(path) => path,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                let parent = database.parent().context("IoC database has no parent")?;
                let name = database
                    .file_name()
                    .context("IoC database has no filename")?;
                fs::canonicalize(parent)?.join(name)
            }
            Err(error) => return Err(error).context("Could not locate the IoC database"),
        };
        let hash = hex::encode(Sha256::digest(case_id.as_bytes()));
        let mut filename = database.into_os_string();
        filename.push(format!(".{hash}.worker.lock"));
        Ok(Self {
            path: filename.into(),
        })
    }

    /// Keep the returned handle open for as long as this process owns the case.
    pub fn acquire(&self) -> Result<Option<File>> {
        self.try_open(true).map(|(_, lock)| lock)
    }

    /// Observe an existing lock without creating files for dashboards that only read.
    pub fn is_held(&self) -> Result<bool> {
        self.try_open(false)
            .map(|(exists, lock)| exists && lock.is_none())
    }

    fn try_open(&self, create: bool) -> Result<(bool, Option<File>)> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(create)
            .open(&self.path);
        let file = match file {
            Ok(file) => file,
            Err(error) if !create && error.kind() == ErrorKind::NotFound => {
                return Ok((false, None))
            }
            Err(error) => return Err(error).context("Could not open the IoC Worker lock"),
        };
        match file.try_lock() {
            Ok(()) => Ok((true, Some(file))),
            Err(TryLockError::WouldBlock) => Ok((true, None)),
            Err(TryLockError::Error(error)) => {
                Err(error).context("Could not lock the IoC Worker case")
            }
        }
    }
}
