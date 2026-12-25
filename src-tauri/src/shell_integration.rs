use std::path::Path;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum ShellError {
    #[error("Explorer context menu integration is only available on Windows.")]
    UnsupportedPlatform,
    #[error("Could not determine the current application path: {0}")]
    CurrentExe(String),
    #[error("Could not update the Windows registry (HKCU): {0}")]
    Registry(String),
}

/// Membentuk command registry yang selalu mengapit path exe dan argumen `%1` dengan tanda kutip.
pub fn format_explorer_command(exe_path: &Path) -> String {
    format!("\"{}\" \"%1\"", exe_path.display())
}

#[cfg(windows)]
mod platform {
    use std::env;
    use std::io;

    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    use super::{format_explorer_command, ShellError};

    const FILE_KEY: &str = r"Software\Classes\*\shell\rustyHash";
    const DIR_KEY: &str = r"Software\Classes\Directory\shell\rustyHash";
    const MENU_LABEL: &str = "Calculate hash with rustyHash";

    fn register_key(hkcu: &RegKey, subkey_path: &str, exe_str: &str, cmd: &str) -> io::Result<()> {
        let (key, _) = hkcu.create_subkey_with_flags(subkey_path, KEY_WRITE)?;
        key.set_value("", &MENU_LABEL)?;
        key.set_value("Icon", &format!("\"{exe_str}\",0"))?;
        let (cmd_key, _) = key.create_subkey_with_flags("command", KEY_WRITE)?;
        cmd_key.set_value("", &cmd)?;
        Ok(())
    }

    fn delete_key_if_exists(hkcu: &RegKey, subkey_path: &str) -> io::Result<()> {
        match hkcu.delete_subkey_all(subkey_path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }

    pub fn set_enabled(enabled: bool) -> Result<bool, ShellError> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if enabled {
            let exe_path = env::current_exe().map_err(|e| ShellError::CurrentExe(e.to_string()))?;
            let exe_str = exe_path.to_string_lossy().into_owned();
            let cmd = format_explorer_command(&exe_path);

            register_key(&hkcu, FILE_KEY, &exe_str, &cmd)
                .map_err(|e| ShellError::Registry(e.to_string()))?;
            register_key(&hkcu, DIR_KEY, &exe_str, &cmd)
                .map_err(|e| ShellError::Registry(e.to_string()))?;
            Ok(true)
        } else {
            delete_key_if_exists(&hkcu, FILE_KEY)
                .map_err(|e| ShellError::Registry(e.to_string()))?;
            delete_key_if_exists(&hkcu, DIR_KEY)
                .map_err(|e| ShellError::Registry(e.to_string()))?;
            Ok(false)
        }
    }

    pub fn is_enabled() -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        hkcu.open_subkey_with_flags(FILE_KEY, KEY_READ).is_ok()
            && hkcu.open_subkey_with_flags(DIR_KEY, KEY_READ).is_ok()
    }
}

#[cfg(not(windows))]
mod platform {
    use super::ShellError;

    pub fn set_enabled(_enabled: bool) -> Result<bool, ShellError> {
        Err(ShellError::UnsupportedPlatform)
    }

    pub fn is_enabled() -> bool {
        false
    }
}

pub fn set_context_menu_enabled(enabled: bool) -> Result<bool, ShellError> {
    platform::set_enabled(enabled)
}

pub fn is_context_menu_enabled() -> bool {
    platform::is_enabled()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_quotes_exe_with_spaces() {
        let path = Path::new(r"C:\Program Files\rustyHash\rustyHash.exe");
        assert_eq!(
            format_explorer_command(path),
            r#""C:\Program Files\rustyHash\rustyHash.exe" "%1""#
        );
    }
}
