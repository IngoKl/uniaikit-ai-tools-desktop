//! What runs by itself once it is in place, so nobody has to open it.
//!
//! - Everything in `.git`: hooks run on a commit, a checkout or a merge,
//!   and `config` can name programs Git starts.
//! - `tasks.json` in `.vscode`: VS Code can run its tasks as the folder
//!   opens.
//! - A profile or a module in `PowerShell` or `WindowsPowerShell`: the
//!   shell loads them from there as it starts or needs them.
//! - A shortcut or another type whose ending Explorer never shows
//!   ([`HIDDEN_ENDINGS`]): it reads as the document it is named after.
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

/// Whether something new at `path` under `root` would run by itself. A
/// place that cannot be told is `false`: the call fails there anyway.
pub(super) fn lands(root: &Path, path: &Path) -> bool {
    real_place(root, path).is_ok_and(|place| runs_at(&place))
}

/// Refuses something new at `path` that would run by itself, unless the
/// person agreed to it (`to`: the target as the call names it).
pub(super) fn check(
    root: &Path,
    path: &Path,
    to: &str,
    confirmed: Option<&Destructive>,
) -> Result<(), ToolError> {
    let agreed =
        matches!(confirmed, Some(Destructive::Autorun(items)) if items.iter().any(|i| i == to));
    if agreed || !lands(root, path) {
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
        [.., name] => {
            name.rsplit_once('.').is_some_and(|(_, ending)| HIDDEN_ENDINGS.contains(&ending))
        }
        [] => false,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::lands;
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
        ] {
            assert!(lands(&root, &root.join(path)), "{path}");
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
        ] {
            assert!(!lands(&root, &root.join(path)), "{path}");
        }
    }

    #[test]
    fn a_link_does_not_hide_the_place() {
        let dir = TempDir::new();
        let root = dir.canonical();
        fs::create_dir_all(root.join(".git")).unwrap_or_default();
        if !link_dir(&root.join("alias"), &root.join(".git")) {
            return;
        }
        assert!(lands(&root, &root.join("alias").join("hooks").join("pre-commit")));
    }
}
