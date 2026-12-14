use std::{fs, io, path::Path};

#[cfg(windows)]
fn transform(input: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    use std::{ptr, slice};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let blob = CRYPT_INTEGER_BLOB {
        cbData: input
            .len()
            .try_into()
            .map_err(|_| io::ErrorKind::InvalidData)?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    // DPAPI owns the result until LocalFree. No machine-wide protection flag:
    // reopening the file requires the same Windows user.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &blob,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &blob,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let data = slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(data)
    }
}

pub fn save(file: &Path, value: &str) -> io::Result<()> {
    use std::io::Write;
    #[cfg(windows)]
    let bytes = transform(value.as_bytes(), true)?;
    #[cfg(not(windows))]
    let bytes = value.as_bytes();
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let temp = file.with_extension(format!("{}.tmp", std::process::id()));
    let mut writer = options.open(&temp)?;
    writer.write_all(&bytes)?;
    writer.sync_all()?;
    drop(writer);
    fs::rename(temp, file)
}
pub fn read(file: &Path) -> io::Result<String> {
    let bytes = fs::read(file)?;
    #[cfg(windows)]
    let bytes = transform(&bytes, false)?;
    String::from_utf8(bytes).map_err(|_| io::ErrorKind::InvalidData.into())
}

#[cfg(test)]
mod tests {
    use super::{read, save};

    #[cfg(windows)]
    #[test]
    fn windows_session_storage_round_trip() {
        let plain = b"synthetic-test";
        let sealed = super::transform(plain, true).unwrap();
        assert_ne!(&sealed, plain);
        assert_eq!(super::transform(&sealed, false).unwrap(), plain);
    }

    #[test]
    fn session_file_round_trip_and_permissions() {
        let unique = format!(
            "contabilpulse-vault-test-{}-{}.bin",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let path = std::env::temp_dir().join(unique);
        let secret = "synthetic-session-value";

        save(&path, secret).unwrap();
        let restored = read(&path).unwrap();
        assert_eq!(restored, secret);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let _ = std::fs::remove_file(&path);
    }
}
