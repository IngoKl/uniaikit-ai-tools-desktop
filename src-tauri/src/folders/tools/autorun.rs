//! What needs the person's yes before it lands in a folder: what runs by
//! itself once it is in place, so nobody has to open it, and new programs.
//!
//! - Everything in `.git`: hooks run on a commit, a checkout or a merge,
//!   and `config` can name programs Git starts.
//! - `tasks.json` in `.vscode`: VS Code can run its tasks as the folder
//!   opens.
//! - A profile or a module in `PowerShell` or `WindowsPowerShell`: the
//!   shell loads them from there as it starts or needs them.
//! - `.Rprofile` and `startup.m`: R and MATLAB run them as they start in
//!   the folder.
//! - A shortcut or another type whose ending Explorer never shows
//!   ([`HIDDEN_ENDINGS`]): it reads as the document it is named after.
//!
//! A program ([`PROGRAM_ENDINGS`]) runs only when somebody opens it, but
//! nobody can read what it does, so a new one needs the yes too. Moving or
//! copying a file that is a program already makes no new one.
//!
//! A script anywhere else runs only when somebody starts it.
//!
//! The names of the place decide, never what is there: an earlier call can
//! have prepared the rest. So a folder that takes one of these names counts
//! too, whatever it holds.

use std::path::Path;

use super::Destructive;
use crate::folders::resolve::real_place;
use crate::folders::ToolError;

/// The types whose ending Explorer never shows, not even to a person who
/// turned endings on, and that start something when opened: shortcuts to a
/// program, an address or a search, and the old program type `.pif`.
const HIDDEN_ENDINGS: &[&str] = &[
    "appref-ms",
    "library-ms",
    "lnk",
    "pif",
    "scf",
    "search-ms",
    "searchconnector-ms",
    "tvlink",
    "url",
    "website",
];

/// Programs, their libraries and installers.
const PROGRAM_ENDINGS: &[&str] =
    &["appx", "appxbundle", "com", "cpl", "dll", "exe", "msi", "msix", "msixbundle", "msp", "scr"];

/// Whether something new at `path` under `root` needs the person's yes:
/// it would run by itself, or it is a program and `from`, the file it is
/// made of, was none. A place that cannot be told is `false`: the call
/// fails there anyway.
pub(super) fn needs_yes(root: &Path, path: &Path, from: Option<&Path>) -> bool {
    real_place(root, path)
        .is_ok_and(|place| runs_at(&place) || (is_program(&place) && !from.is_some_and(is_program)))
}

/// Whether `items`, targets as a call names them, are all programs that do
/// not run by themselves: the dialog then asks about a program.
pub(in crate::folders) fn only_programs(items: &[String]) -> bool {
    items.iter().map(Path::new).all(|item| is_program(item) && !runs_at(item))
}

fn is_program(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| PROGRAM_ENDINGS.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// Refuses something new at `path` that needs the person's yes, unless they
/// agreed to it (`to`: the target as the call names it; `from`: the file it
/// is moved or copied from).
pub(super) fn check(
    root: &Path,
    path: &Path,
    from: Option<&Path>,
    to: &str,
    confirmed: Option<&Destructive>,
) -> Result<(), ToolError> {
    let agreed =
        matches!(confirmed, Some(Destructive::Autorun(items)) if items.iter().any(|i| i == to));
    if agreed || !needs_yes(root, path, from) {
        Ok(())
    } else {
        Err(ToolError::not_confirmed())
    }
}

fn runs_at(place: &Path) -> bool {
    // Windows names are case-insensitive.
    let names: Vec<String> =
        place.iter().map(|name| name.to_string_lossy().to_lowercase()).collect();
    let names: Vec<&str> = names.iter().map(String::as_str).collect();
    let a_module = |pair: &[&str]| matches!(pair, ["powershell" | "windowspowershell", "modules"]);
    if names.contains(&".git") || names.windows(2).any(a_module) {
        return true;
    }
    match names.as_slice() {
        [.., ".vscode" | "powershell" | "windowspowershell"] | [.., ".vscode", "tasks.json"] => {
            true
        }
        [.., "powershell" | "windowspowershell", name] if name.ends_with("profile.ps1") => true,
        [.., ".rprofile" | "startup.m"] => true,
        [.., name] => {
            name.rsplit_once('.').is_some_and(|(_, ending)| HIDDEN_ENDINGS.contains(&ending))
        }
        [] => false,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use std::path::Path;

    use super::{needs_yes, only_programs};
    use crate::folders::tests::{link_dir, TempDir};

    #[test]
    fn knows_the_places_and_types_that_run_by_themselves() {
        let dir = TempDir::new();
        let root = dir.canonical();
        for path in [
            ".git/hooks/pre-commit",
            ".git/config",
            "Projekt/.GIT/hooks/post-merge",
            "Projekt/.git",
            ".vscode/tasks.json",
            "Projekt/.vscode",
            "PowerShell/Microsoft.PowerShell_profile.ps1",
            "WindowsPowerShell/profile.ps1",
            "powershell/modules/PSReadLine/PSReadLine.psm1",
            "PowerShell",
            "Rechnung.pdf.lnk",
            "Scans/Start.URL",
            "Bescheid.pdf.pif",
            "Kurs.searchConnector-ms",
            ".Rprofile",
            "Auswertung/.RPROFILE",
            "MATLAB/startup.m",
        ] {
            assert!(needs_yes(&root, &root.join(path), None), "{path}");
        }
        for path in [
            "aufraeumen.ps1",
            "Skripte/start.bat",
            "profile.ps1",
            "PowerShell/uebung.ps1",
            "tasks.json",
            ".vscode/settings.json",
            ".gitignore",
            ".github/workflows/ci.yml",
            "url",
            "Links.txt",
            "auswertung.R",
            "Rprofile.txt",
            "MATLAB/start.m",
            "exe",
        ] {
            assert!(!needs_yes(&root, &root.join(path), None), "{path}");
        }
    }

    #[test]
    fn a_new_program_needs_a_yes_and_a_moved_one_does_not() {
        let dir = TempDir::new();
        let root = dir.canonical();
        for path in ["setup.exe", "Tools/Setup.MSI", "helfer.dll", "schoner.scr"] {
            let place = root.join(path);
            assert!(needs_yes(&root, &place, None), "{path}");
            assert!(needs_yes(&root, &place, Some(Path::new("notiz.txt"))), "{path}");
            assert!(!needs_yes(&root, &place, Some(Path::new("Downloads/alt.exe"))), "{path}");
        }
        // Where it would run by itself, a program that was one before counts too.
        let hook = root.join(".git/hooks/pre-commit.exe");
        assert!(needs_yes(&root, &hook, Some(Path::new("alt.exe"))));
    }

    #[test]
    fn tells_programs_from_what_runs_by_itself() {
        let items = |names: &[&str]| names.iter().map(|&n| n.to_owned()).collect::<Vec<_>>();
        assert!(only_programs(&items(&["setup.exe", "a/b.dll"])));
        assert!(!only_programs(&items(&["setup.exe", "a.lnk"])));
        assert!(!only_programs(&items(&[".git/hooks/x.exe"])));
    }

    #[test]
    fn a_link_does_not_hide_the_place() {
        let dir = TempDir::new();
        let root = dir.canonical();
        fs::create_dir_all(root.join(".git")).unwrap_or_default();
        if !link_dir(&root.join("alias"), &root.join(".git")) {
            return;
        }
        assert!(needs_yes(&root, &root.join("alias").join("hooks").join("pre-commit"), None));
    }
}
