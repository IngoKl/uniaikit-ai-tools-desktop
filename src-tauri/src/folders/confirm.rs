//! The question the core asks before some folder calls (BUG-0351).
//!
//! Automatic mode stays automatic, but a delete, a write onto an existing
//! file, something new that would run by itself and a new program always ask
//! the person first, in a dialog the core shows itself (`commands::folder_execute`).
//! The web view cannot answer it or hand in a yes: the answer never leaves
//! the core.
//!
//! Item names come from the model or the disk: they are shown as plain text
//! in a native dialog, a few at most, without bidi overrides (which would
//! reorder what is read), and never logged.

use std::path::Path;

use super::tools::{autorun, Destructive};
use crate::dictation::paste::is_hidden_control;

/// Most item names the dialog lists; the rest are counted.
const MAX_LISTED: usize = 8;

/// A confirmation dialog's texts.
#[derive(Debug, PartialEq, Eq)]
pub struct Prompt {
    pub title: String,
    pub message: String,
    pub yes: String,
    pub no: String,
}

/// The dialog for `what` in the granted folder `root`, in German or English.
pub fn prompt(what: &Destructive, root: &Path, english: bool) -> Prompt {
    let folder = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let no = if english { "Cancel" } else { "Abbrechen" }.to_owned();
    match what {
        Destructive::Delete(items) => {
            let lead = if english {
                format!(
                    "The chat wants to move {} to the Recycle Bin:",
                    count(items.len(), "item", "items")
                )
            } else {
                format!(
                    "Der Chat möchte {} in den Papierkorb verschieben:",
                    count(items.len(), "Element", "Elemente")
                )
            };
            Prompt {
                title: if english { "Confirm Deletion" } else { "Löschen bestätigen" }.to_owned(),
                message: listed(&lead, items, &folder, english),
                yes: if english { "Move to Recycle Bin" } else { "In den Papierkorb" }.to_owned(),
                no,
            }
        }
        Destructive::Autorun(items) => {
            let lead = match (autorun::only_programs(items), items.len(), english) {
                (true, 1, true) => "The chat wants to save a program:",
                (true, _, true) => "The chat wants to save programs:",
                (true, 1, false) => "Der Chat möchte ein Programm ablegen:",
                (true, _, false) => "Der Chat möchte Programme ablegen:",
                (false, _, true) => {
                    "The chat wants to save something that can start programs on your PC \
                     unnoticed:"
                }
                (false, _, false) => {
                    "Der Chat möchte etwas ablegen, das auf deinem PC unbemerkt Programme \
                     starten kann:"
                }
            };
            let only_if = if english {
                "Allow this only if you asked for it."
            } else {
                "Lass das nur zu, wenn du darum gebeten hast."
            };
            Prompt {
                title: if english { "Confirm Save" } else { "Ablegen bestätigen" }.to_owned(),
                message: format!("{}\n\n{only_if}", listed(lead, items, &folder, english)),
                yes: if english { "Allow" } else { "Zulassen" }.to_owned(),
                no,
            }
        }
        Destructive::Replace(path) => {
            let path = as_it_is(path);
            Prompt {
                title: if english { "Confirm Overwrite" } else { "Überschreiben bestätigen" }
                    .to_owned(),
                message: if english {
                    format!("The chat wants to overwrite “{path}” in “{folder}”.")
                } else {
                    format!("Der Chat möchte „{path}“ in „{folder}“ überschreiben.")
                },
                yes: if english { "Overwrite" } else { "Überschreiben" }.to_owned(),
                no,
            }
        }
    }
}

/// `lead`, then the first `items` one per line with the rest counted, then
/// the folder they are in.
fn listed(lead: &str, items: &[String], folder: &str, english: bool) -> String {
    let rest = items.len().saturating_sub(MAX_LISTED);
    let (more, folder_line) = if english {
        (format!("… and {rest} more"), format!("In “{folder}”"))
    } else {
        (format!("… und {rest} weitere"), format!("In „{folder}“"))
    };
    let mut lines = vec![lead.to_owned(), String::new()];
    lines.extend(items.iter().take(MAX_LISTED).map(|i| format!("• {}", as_it_is(i))));
    if rest > 0 {
        lines.push(more);
    }
    lines.push(String::new());
    lines.push(folder_line);
    lines.join("\n")
}

/// `name` in the order it is stored: what would reorder it shows as `�`.
fn as_it_is(name: &str) -> String {
    name.chars().map(|c| if is_hidden_control(c) { '\u{FFFD}' } else { c }).collect()
}

fn count(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn asks_about_a_delete_in_german_and_counts_the_rest() {
        let items: Vec<String> = (1..=10).map(|i| format!("Datei {i}.txt")).collect();
        let p = prompt(&Destructive::Delete(items), &PathBuf::from("C:/Nutzer/Belege"), false);
        assert_eq!(p.title, "Löschen bestätigen");
        assert!(p
            .message
            .starts_with("Der Chat möchte 10 Elemente in den Papierkorb verschieben:"));
        assert!(p.message.contains("• Datei 8.txt"));
        assert!(!p.message.contains("Datei 9.txt"));
        assert!(p.message.contains("… und 2 weitere"));
        assert!(p.message.ends_with("In „Belege“"));
        assert_eq!((p.yes.as_str(), p.no.as_str()), ("In den Papierkorb", "Abbrechen"));
    }

    #[test]
    fn warns_of_what_would_run_by_itself() {
        let what = Destructive::Autorun(vec!["PowerShell/profile.ps1".into(), "a.lnk".into()]);
        let german = prompt(&what, &PathBuf::from("C:/Nutzer/Dokumente"), false);
        assert_eq!(german.title, "Ablegen bestätigen");
        assert_eq!(
            german.message,
            "Der Chat möchte etwas ablegen, das auf deinem PC unbemerkt Programme starten kann:\n\n\
             • PowerShell/profile.ps1\n• a.lnk\n\nIn „Dokumente“\n\n\
             Lass das nur zu, wenn du darum gebeten hast."
        );
        assert_eq!((german.yes.as_str(), german.no.as_str()), ("Zulassen", "Abbrechen"));
        let english = prompt(&what, &PathBuf::from("/x/Docs"), true);
        assert_eq!(english.title, "Confirm Save");
        assert_eq!(
            english.message,
            "The chat wants to save something that can start programs on your PC unnoticed:\n\n\
             • PowerShell/profile.ps1\n• a.lnk\n\nIn “Docs”\n\n\
             Allow this only if you asked for it."
        );
        assert_eq!((english.yes.as_str(), english.no.as_str()), ("Allow", "Cancel"));
    }

    #[test]
    fn asks_about_a_new_program() {
        let one = Destructive::Autorun(vec!["setup.exe".into()]);
        let german = prompt(&one, &PathBuf::from("C:/Nutzer/Dokumente"), false);
        assert_eq!(
            german.message,
            "Der Chat möchte ein Programm ablegen:\n\n• setup.exe\n\nIn „Dokumente“\n\n\
             Lass das nur zu, wenn du darum gebeten hast."
        );
        let two = Destructive::Autorun(vec!["setup.exe".into(), "b.dll".into()]);
        let english = prompt(&two, &PathBuf::from("/x/Docs"), true);
        assert!(english.message.starts_with("The chat wants to save programs:"));
    }

    #[test]
    fn a_reordering_character_shows_as_a_mark() {
        let what = Destructive::Replace("Rechnung_\u{202E}fdp.cmd".into());
        let p = prompt(&what, &PathBuf::from("/x/Docs"), true);
        assert!(p.message.contains("Rechnung_\u{FFFD}fdp.cmd"), "{}", p.message);
    }

    #[test]
    fn asks_about_an_overwrite_in_english() {
        let p = prompt(&Destructive::Replace("notes.md".into()), &PathBuf::from("/x/Docs"), true);
        assert_eq!(p.title, "Confirm Overwrite");
        assert_eq!(p.message, "The chat wants to overwrite “notes.md” in “Docs”.");
        assert_eq!((p.yes.as_str(), p.no.as_str()), ("Overwrite", "Cancel"));
        let one = prompt(&Destructive::Delete(vec!["a".into()]), &PathBuf::from("/x/Docs"), true);
        assert!(one.message.starts_with("The chat wants to move 1 item to"));
    }
}
