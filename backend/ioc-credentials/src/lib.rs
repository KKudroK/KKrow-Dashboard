#[cfg(not(target_os = "linux"))]
use anyhow::bail;
use anyhow::{ensure, Context, Result};
use std::{env, fs, path::PathBuf};

#[cfg(windows)]
pub const KEY_FILE: &str = "virustotal-key.dpapi";
#[cfg(target_os = "linux")]
pub const KEY_FILE: &str = "virustotal-key";

pub fn saved_path() -> Result<PathBuf> {
    #[cfg(windows)]
    {
        let base = env::var_os("LOCALAPPDATA").context("LOCALAPPDATA is not configured")?;
        return Ok(PathBuf::from(base).join("KKudroK").join(KEY_FILE));
    }
    #[cfg(target_os = "linux")]
    {
        let state = env::var_os("XDG_STATE_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state")))
            .context("HOME is not configured")?;
        return Ok(state.join("kkudrok").join(KEY_FILE));
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    bail!("Saving a VirusTotal key is not supported on this operating system")
}

pub fn has_saved_key() -> bool {
    saved_path().is_ok_and(|path| path.is_file())
}

pub fn load_key() -> Result<String> {
    if let Some(path) = env::var_os("VIRUSTOTAL_API_KEY_FILE") {
        return checked_key(
            fs::read_to_string(path).context("Could not read the VirusTotal key file")?,
        );
    }
    if let Ok(key) = env::var("VIRUSTOTAL_API_KEY") {
        return checked_key(key);
    }
    load_saved_key()
}

pub fn load_saved_key() -> Result<String> {
    let path = saved_path()?;
    #[cfg(target_os = "linux")]
    let mut plain = read_private_file(&path)?;
    #[cfg(not(target_os = "linux"))]
    let mut plain = {
        let encrypted = fs::read(&path).with_context(|| {
            format!(
                "Could not read the saved VirusTotal key at {}",
                path.display()
            )
        })?;
        unprotect(&encrypted)?
    };
    let result = String::from_utf8(plain.clone())
        .context("The saved VirusTotal key is not UTF-8")
        .and_then(checked_key);
    plain.fill(0);
    result
}

pub fn save_key(key: &str) -> Result<()> {
    let key = checked_key(key.to_owned())?;
    let path = saved_path()?;
    #[cfg(target_os = "linux")]
    return save_private_file(&path, key.as_bytes());
    #[cfg(not(target_os = "linux"))]
    {
        let encrypted = protect(key.as_bytes())?;
        fs::create_dir_all(path.parent().context("The key path has no parent")?)?;
        fs::write(&path, encrypted)
            .with_context(|| format!("Could not save the VirusTotal key at {}", path.display()))
    }
}

#[cfg(target_os = "linux")]
fn read_private_file(path: &std::path::Path) -> Result<Vec<u8>> {
    use std::os::unix::fs::PermissionsExt;
    let parent = path.parent().context("The key path has no parent")?;
    let directory = fs::symlink_metadata(parent)?;
    ensure!(
        directory.is_dir() && !directory.file_type().is_symlink(),
        "The key directory is unsafe"
    );
    ensure!(
        directory.permissions().mode() & 0o077 == 0,
        "The key directory is accessible to other users"
    );
    let metadata = fs::symlink_metadata(path)?;
    ensure!(
        metadata.is_file() && !metadata.file_type().is_symlink(),
        "The key file is unsafe"
    );
    ensure!(
        metadata.permissions().mode() & 0o077 == 0,
        "The key file is accessible to other users"
    );
    ensure!(
        metadata.len() <= 256,
        "The saved VirusTotal key is too large"
    );
    fs::read(path).with_context(|| {
        format!(
            "Could not read the saved VirusTotal key at {}",
            path.display()
        )
    })
}

#[cfg(target_os = "linux")]
fn save_private_file(path: &std::path::Path, key: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    use std::time::{SystemTime, UNIX_EPOCH};
    let parent = path.parent().context("The key path has no parent")?;
    fs::create_dir_all(parent)?;
    let directory = fs::symlink_metadata(parent)?;
    ensure!(
        directory.is_dir() && !directory.file_type().is_symlink(),
        "The key directory is unsafe"
    );
    fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
    ensure!(
        fs::metadata(parent)?.permissions().mode() & 0o077 == 0,
        "The key directory does not enforce private permissions"
    );
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let temporary = parent.join(format!(".virustotal-key-{}-{nonce}", std::process::id()));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)?;
        ensure!(
            file.metadata()?.permissions().mode() & 0o077 == 0,
            "The key file does not enforce private permissions"
        );
        file.write_all(key)?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        Ok::<(), anyhow::Error>(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.with_context(|| format!("Could not save the VirusTotal key at {}", path.display()))
}

fn checked_key(raw: String) -> Result<String> {
    let key = raw.trim().trim_start_matches('\u{feff}').trim();
    ensure!(
        !key.is_empty() && key.len() <= 256 && key.is_ascii() && !key.chars().any(char::is_control),
        "VirusTotal API key is empty or invalid"
    );
    Ok(key.to_owned())
}

#[cfg(windows)]
fn protect(input: &[u8]) -> Result<Vec<u8>> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let mut bytes = input.to_vec();
    let source = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let success = unsafe {
        CryptProtectData(
            &source,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    bytes.fill(0);
    if success == 0 {
        bail!(
            "Windows could not encrypt the VirusTotal key: {}",
            std::io::Error::last_os_error()
        );
    }
    copy_and_free(output)
}

#[cfg(windows)]
fn unprotect(input: &[u8]) -> Result<Vec<u8>> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    ensure!(
        !input.is_empty() && input.len() <= 4096,
        "Saved VirusTotal key is invalid"
    );
    let source = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into()?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let success = unsafe {
        CryptUnprotectData(
            &source,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if success == 0 {
        bail!(
            "Windows could not open the saved VirusTotal key: {}",
            std::io::Error::last_os_error()
        );
    }
    copy_and_free(output)
}

#[cfg(windows)]
fn copy_and_free(
    blob: windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB,
) -> Result<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    let result = if blob.cbData == 0 || blob.pbData.is_null() {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(blob.pbData, blob.cbData as usize).to_vec() }
    };
    if !blob.pbData.is_null() {
        unsafe { std::slice::from_raw_parts_mut(blob.pbData, blob.cbData as usize).fill(0) };
        unsafe { LocalFree(blob.pbData.cast()) };
    }
    Ok(result)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn protect(_: &[u8]) -> Result<Vec<u8>> {
    bail!("Saving a VirusTotal key is not supported on this operating system")
}

#[cfg(not(any(windows, target_os = "linux")))]
fn unprotect(_: &[u8]) -> Result<Vec<u8>> {
    bail!("Reading a saved VirusTotal key is not supported on this operating system")
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn dpapi_round_trip() {
        let encrypted = super::protect(b"test-only-key").unwrap();
        assert_ne!(encrypted, b"test-only-key");
        assert_eq!(super::unprotect(&encrypted).unwrap(), b"test-only-key");
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use super::{read_private_file, save_private_file, KEY_FILE};
    use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

    #[test]
    fn saved_key_is_private_and_rejects_broad_permissions() {
        let root = PathBuf::from(std::env::temp_dir()).join(format!(
            "kkudrok-key-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = root.join(KEY_FILE);
        save_private_file(&path, b"test-only-key").unwrap();
        assert_eq!(
            fs::metadata(&root).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(read_private_file(&path).unwrap(), b"test-only-key");
        save_private_file(&path, b"replacement-key").unwrap();
        assert_eq!(read_private_file(&path).unwrap(), b"replacement-key");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_private_file(&path).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
