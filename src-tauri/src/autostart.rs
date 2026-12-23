//! „Mit Windows starten“: whether the app starts when the person signs in to
//! Windows, hidden in the tray, so that reminders, the quick bar's shortcut
//! and dictation are there without opening it.
//!
//! - Off until the person turns it on in Einstellungen. Windows keeps the
//!   setting, not the app: it is one value under the current user's `Run`
//!   key ([`VALUE`]), so the switch shows what Windows will do.
//! - Windows' own settings (Apps → Autostart, the Task-Manager) leave that
//!   value and mark it under `StartupApproved`. Off there is off here, and
//!   turning it on here takes the mark away.
//! - The uninstaller removes the value: Tauri's NSIS template deletes the one
//!   named like the product, except while it updates the app.
//! - Windows starts the app with [`HIDDEN_ARG`], and `lib.rs` then keeps the
//!   main window hidden. That holds for this start only: a restart (an
//!   update, another instance) repeats the start arguments but shows the
//!   window ([`take_hidden`]).
//!
//! The registry sits behind [`Entry`], so tests never touch the real one.

use std::ffi::OsString;
use std::path::Path;

use crate::error::{AppError, AppResult};

/// Starts the app without its window.
pub const HIDDEN_ARG: &str = "--hidden";
/// The registry value's name: `productName` in `tauri.conf.json`, which the
/// uninstaller looks for.
const VALUE: &str = "UniAiKit";

/// This app's entry in the current user's autostart.
trait Entry {
    /// The command Windows runs at sign-in.
    fn command(&self) -> AppResult<Option<String>>;
    /// Writes the command, or removes it.
    fn set_command(&self, command: Option<&str>) -> AppResult<()>;
    /// What Windows' own settings noted about the entry.
    fn mark(&self) -> AppResult<Option<Vec<u8>>>;
    fn clear_mark(&self) -> AppResult<()>;
}

/// What Windows runs: `exe` in quotes, as its path may hold spaces.
fn command_for(exe: &Path) -> String {
    format!("\"{}\" {HIDDEN_ARG}", exe.display())
}

fn own_command() -> AppResult<String> {
    std::env::current_exe()
        .map(|exe| command_for(&exe))
        .map_err(|error| AppError::Internal(format!("the app's own path: {error}")))
}

/// Whether the entry starts `command`: a mark with an odd first byte (`03`;
/// `02` is on) means it was switched off in Windows.
fn starts(entry: &impl Entry, command: &str) -> AppResult<bool> {
    let ours = entry.command()?.is_some_and(|kept| kept.eq_ignore_ascii_case(command));
    let off = entry.mark()?.is_some_and(|mark| mark.first().is_some_and(|first| first % 2 == 1));
    Ok(ours && !off)
}

fn change(entry: &impl Entry, command: &str, on: bool) -> AppResult<()> {
    if on {
        entry.clear_mark()?;
    }
    entry.set_command(on.then_some(command))
}

/// Whether Windows starts this app at sign-in. Reads the registry; call it
/// off the main thread.
pub fn is_on() -> AppResult<bool> {
    starts(&Registry, &own_command()?)
}

/// Turns the start with Windows on or off.
pub fn set(on: bool) -> AppResult<()> {
    change(&Registry, &own_command()?, on)
}

/// Takes [`HIDDEN_ARG`] out of the start arguments and says whether it was
/// there.
pub fn take_hidden(args: &mut Vec<OsString>) -> bool {
    let given = args.len();
    args.retain(|arg| arg != HIDDEN_ARG);
    args.len() < given
}

/// The real entry (Windows only; elsewhere never there).
struct Registry;

#[cfg(windows)]
mod windows_impl {
    use winsafe::{co, RegistryValue, SysResult, HKEY};

    use super::{AppError, AppResult, Entry, Registry, VALUE};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    /// `None` when the key or the value is not there.
    fn found<T>(result: SysResult<T>) -> AppResult<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(co::ERROR::FILE_NOT_FOUND) => Ok(None),
            Err(error) => Err(AppError::Internal(format!("the autostart entry: {error}"))),
        }
    }

    fn read(key: &str) -> AppResult<Option<RegistryValue>> {
        found(
            HKEY::CURRENT_USER
                .RegOpenKeyEx(Some(key), co::REG_OPTION::default(), co::KEY::QUERY_VALUE)
                .and_then(|key| key.RegQueryValueEx(Some(VALUE))),
        )
    }

    fn delete(key: &str) -> AppResult<()> {
        found(
            HKEY::CURRENT_USER
                .RegOpenKeyEx(Some(key), co::REG_OPTION::default(), co::KEY::SET_VALUE)
                .and_then(|key| key.RegDeleteValue(Some(VALUE))),
        )
        .map(|_| ())
    }

    impl Entry for Registry {
        fn command(&self) -> AppResult<Option<String>> {
            Ok(match read(RUN)? {
                Some(RegistryValue::Sz(command) | RegistryValue::ExpandSz(command)) => {
                    Some(command)
                }
                _ => None,
            })
        }

        fn set_command(&self, command: Option<&str>) -> AppResult<()> {
            let Some(command) = command else { return delete(RUN) };
            let value = RegistryValue::Sz(command.to_owned());
            HKEY::CURRENT_USER
                .RegCreateKeyEx(RUN, None, co::REG_OPTION::default(), co::KEY::SET_VALUE, None)
                .and_then(|(key, _)| key.RegSetValueEx(Some(VALUE), value))
                .map_err(|error| AppError::Internal(format!("the autostart entry: {error}")))
        }

        fn mark(&self) -> AppResult<Option<Vec<u8>>> {
            Ok(match read(APPROVED)? {
                Some(RegistryValue::Binary(mark)) => Some(mark),
                _ => None,
            })
        }

        fn clear_mark(&self) -> AppResult<()> {
            delete(APPROVED)
        }
    }
}

#[cfg(not(windows))]
impl Entry for Registry {
    fn command(&self) -> AppResult<Option<String>> {
        Ok(None)
    }

    fn set_command(&self, _command: Option<&str>) -> AppResult<()> {
        Err(AppError::Internal("the app starts with Windows only".into()))
    }

    fn mark(&self) -> AppResult<Option<Vec<u8>>> {
        Ok(None)
    }

    fn clear_mark(&self) -> AppResult<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    const COMMAND: &str = r#""C:\Users\Kim Ode\AppData\Local\UniAiKit\UniAiKit.exe" --hidden"#;

    #[derive(Default)]
    struct Fake {
        command: RefCell<Option<String>>,
        mark: RefCell<Option<Vec<u8>>>,
    }

    impl Entry for Fake {
        fn command(&self) -> AppResult<Option<String>> {
            Ok(self.command.borrow().clone())
        }

        fn set_command(&self, command: Option<&str>) -> AppResult<()> {
            *self.command.borrow_mut() = command.map(ToOwned::to_owned);
            Ok(())
        }

        fn mark(&self) -> AppResult<Option<Vec<u8>>> {
            Ok(self.mark.borrow().clone())
        }

        fn clear_mark(&self) -> AppResult<()> {
            *self.mark.borrow_mut() = None;
            Ok(())
        }
    }

    fn config() -> serde_json::Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap_or_default()
    }

    #[test]
    fn is_off_until_turned_on_and_leaves_nothing_when_turned_off() -> AppResult<()> {
        let entry = Fake::default();
        assert!(!starts(&entry, COMMAND)?);

        change(&entry, COMMAND, true)?;
        assert!(starts(&entry, COMMAND)?);

        change(&entry, COMMAND, false)?;
        assert!(!starts(&entry, COMMAND)?);
        assert_eq!(entry.command()?, None);
        change(&entry, COMMAND, false)?;
        Ok(())
    }

    #[test]
    fn what_was_switched_off_in_windows_is_off_until_turned_on_here() -> AppResult<()> {
        let entry = Fake::default();
        change(&entry, COMMAND, true)?;

        *entry.mark.borrow_mut() = Some(vec![2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert!(starts(&entry, COMMAND)?);
        *entry.mark.borrow_mut() = Some(vec![3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
        assert!(!starts(&entry, COMMAND)?);

        change(&entry, COMMAND, true)?;
        assert!(starts(&entry, COMMAND)?);
        Ok(())
    }

    #[test]
    fn an_entry_that_starts_another_program_is_not_ours() -> AppResult<()> {
        let entry = Fake::default();
        change(&entry, r#""D:\Alt\UniAiKit.exe" --hidden"#, true)?;
        assert!(!starts(&entry, COMMAND)?);
        // Windows does not tell upper from lower case in a path.
        assert!(starts(&entry, r#""d:\alt\uniaikit.exe" --hidden"#)?);
        Ok(())
    }

    #[test]
    fn the_command_is_quoted_and_starts_hidden() {
        let exe = Path::new(r"C:\Users\Kim Ode\AppData\Local\UniAiKit\UniAiKit.exe");
        assert_eq!(command_for(exe), COMMAND);
    }

    #[test]
    fn a_hidden_start_does_not_carry_over_to_a_restart() {
        let mut args: Vec<OsString> = vec!["UniAiKit.exe".into(), HIDDEN_ARG.into()];
        assert!(take_hidden(&mut args));
        assert_eq!(args, ["UniAiKit.exe"]);
        assert!(!take_hidden(&mut args), "started by the person");
    }

    #[test]
    fn the_uninstaller_finds_the_entry_by_the_products_name() {
        assert_eq!(config()["productName"], VALUE);
    }

    #[test]
    fn the_main_window_opens_hidden_and_lib_rs_shows_it() {
        assert_eq!(config()["app"]["windows"][0]["visible"], false);
    }
}
