//! One `tool_request`, from the web view's hand-off to the platform's answer.
//!
//! The request comes from the web view, so nothing in it is trusted:
//!
//! 1. Run and call ids must be plain tokens, or nothing runs and nothing
//!    is posted (`bad_arguments`).
//! 2. The grant is looked up and re-checked (`grants.rs`); a missing grant
//!    is answered `grant_missing`. Only the tools this client knows run
//!    (`unknown_tool`), and only with arguments of the contract's shape
//!    whose paths all stay inside the grant (`tools::validate`).
//! 3. A `write_file` that names `content_url` gets its bytes first, and
//!    only for a writable grant (a read-only folder downloads nothing).
//! 4. On a blocking thread: a call that needs the person
//!    (`tools::destructive`: a delete, a write onto an existing file,
//!    something new that would run by itself) waits for their answer to
//!    the core's own dialog (`Confirm`); a no is answered
//!    `not_confirmed`. Then the tool runs (`tools::run`), never on the
//!    async runtime. Whatever the folder mode, the web view cannot skip
//!    the question (BUG-0351).
//! 5. The answer, success or refusal, is posted to the platform
//!    (`upload::post_result`). A refused call is answered, never run.
//!
//! The web view gets only a [`LocalToolOutcome`]: ok or a code, and the
//! path touched, for the activity log.

use super::tools::{self, Destructive, Tool};
use super::upload::{self, Answer};
use super::{InstanceFolders, LocalToolOutcome, LocalToolRequest, ToolCode, ToolError};
use crate::error::{AppError, AppResult};
use crate::http::Authorized;

/// Asks the person to confirm what a call would do; `true` is a yes. Runs
/// on a blocking thread, so it may wait for a dialog.
pub type Confirm = Box<dyn FnOnce(&Destructive, &std::path::Path) -> bool + Send>;

/// Runs `request` on its grant and answers the platform. `Err` only when
/// the tool's thread could not run at all.
pub async fn execute(
    folders: &InstanceFolders,
    client: &Authorized<'_>,
    request: LocalToolRequest,
    confirm: Confirm,
) -> AppResult<LocalToolOutcome> {
    if !upload::is_plain_id(&request.run_id) || !upload::is_plain_id(&request.call_id) {
        return Ok(LocalToolOutcome {
            ok: false,
            code: Some(ToolCode::BadArguments.as_str().to_owned()),
            path: None,
        });
    }
    let answer = match run(folders, client, &request, confirm).await? {
        Ok(output) => Answer::Ok(output),
        Err(error) => Answer::Error(error),
    };
    let (ok, code, path) = match &answer {
        Answer::Ok(output) => (true, None, output.path.clone()),
        Answer::Error(error) => (false, Some(error.code.as_str().to_owned()), None),
    };
    let posted =
        upload::post_result(client, &folders.base, &request.run_id, &request.call_id, &answer)
            .await;
    Ok(match posted {
        Ok(()) => LocalToolOutcome { ok, code, path },
        Err(upload_code) => LocalToolOutcome { ok: false, code: Some(upload_code), path },
    })
}

async fn run(
    folders: &InstanceFolders,
    client: &Authorized<'_>,
    request: &LocalToolRequest,
    confirm: Confirm,
) -> AppResult<Result<tools::ToolOutput, ToolError>> {
    let Some(grant) = folders.grants.root(&request.grant) else {
        return Ok(Err(ToolError::new(ToolCode::GrantMissing, "the folder is no longer granted")));
    };
    let Some(tool) = Tool::parse(&request.tool) else {
        return Ok(Err(ToolError::new(
            ToolCode::UnknownTool,
            "this client does not run that tool",
        )));
    };
    if let Err(error) = tools::validate(tool, &request.args) {
        return Ok(Err(error));
    }
    let downloaded = match tools::download_of(tool, &request.args) {
        Some(_) if !grant.writable => return Ok(Err(ToolError::read_only())),
        Some(wanted) => {
            match upload::download(client, &folders.base, wanted.url, wanted.size).await {
                Ok(bytes) => Some(bytes),
                Err(error) => return Ok(Err(error)),
            }
        }
        None => None,
    };
    let versions = folders.versions_dir();
    let args = request.args.clone();
    tauri::async_runtime::spawn_blocking(move || {
        gated(tool, &args, &grant, &versions, downloaded, confirm)
    })
    .await
    .map_err(|e| AppError::Internal(format!("the folder tool did not finish: {e}")))
}

/// Asks first where the call needs the person, then runs it.
fn gated(
    tool: Tool,
    args: &serde_json::Map<String, serde_json::Value>,
    grant: &super::grants::GrantRoot,
    versions: &std::path::Path,
    downloaded: Option<Vec<u8>>,
    confirm: Confirm,
) -> Result<tools::ToolOutput, ToolError> {
    let what = tools::destructive(tool, args, grant);
    if what.as_ref().is_some_and(|what| !confirm(what, &grant.root)) {
        return Err(ToolError::not_confirmed());
    }
    // A yes covers what it was asked about: should a file appear before the
    // write, the tool refuses to replace it.
    tools::run(tool, args, grant, versions, downloaded, what.as_ref())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use serde_json::json;

    use super::*;
    use crate::folders::grants::GrantRoot;
    use crate::folders::tests::TempDir;

    fn granted() -> (TempDir, TempDir, GrantRoot) {
        let dir = TempDir::new();
        let versions = TempDir::new();
        let root = dir.canonical();
        fs::write(root.join("notiz.md"), "# Notiz").unwrap_or_default();
        (dir, versions, GrantRoot { root, writable: true })
    }

    fn answering(yes: bool, asked: &Arc<AtomicUsize>) -> Confirm {
        let asked = Arc::clone(asked);
        Box::new(move |_, _| {
            asked.fetch_add(1, Ordering::SeqCst);
            yes
        })
    }

    fn call(
        grant: &GrantRoot,
        versions: &TempDir,
        tool: Tool,
        value: &serde_json::Value,
        confirm: Confirm,
    ) -> Result<tools::ToolOutput, ToolError> {
        let args = value.as_object().cloned().unwrap_or_default();
        gated(tool, &args, grant, &versions.0, None, confirm)
    }

    #[test]
    fn a_declined_delete_or_overwrite_changes_nothing() {
        let (_dir, versions, grant) = granted();
        let asked = Arc::new(AtomicUsize::new(0));
        let deleted = call(
            &grant,
            &versions,
            Tool::DeleteFiles,
            &json!({"paths": ["notiz.md"]}),
            answering(false, &asked),
        );
        assert_eq!(deleted.err().map(|e| e.code), Some(ToolCode::NotConfirmed));
        let written = call(
            &grant,
            &versions,
            Tool::WriteFile,
            &json!({"path": "notiz.md", "content": "weg"}),
            answering(false, &asked),
        );
        assert_eq!(written.err().map(|e| e.code), Some(ToolCode::NotConfirmed));
        assert_eq!(asked.load(Ordering::SeqCst), 2);
        assert_eq!(
            fs::read_to_string(grant.root.join("notiz.md")).ok().as_deref(),
            Some("# Notiz")
        );
    }

    #[test]
    fn a_confirmed_overwrite_runs() {
        let (_dir, versions, grant) = granted();
        let asked = Arc::new(AtomicUsize::new(0));
        let written = call(
            &grant,
            &versions,
            Tool::WriteFile,
            &json!({"path": "notiz.md", "content": "neu"}),
            answering(true, &asked),
        );
        assert_eq!(written.map(|o| o.result["created"].clone()).ok(), Some(json!(false)));
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert_eq!(fs::read_to_string(grant.root.join("notiz.md")).ok().as_deref(), Some("neu"));
    }

    #[test]
    fn what_would_run_by_itself_waits_for_a_yes() {
        let (_dir, versions, grant) = granted();
        let asked = Arc::new(AtomicUsize::new(0));
        let hook = grant.root.join(".git").join("hooks").join("pre-commit");
        let calls = [
            (Tool::WriteFile, json!({"path": ".git/hooks/pre-commit", "content": "x"})),
            (
                Tool::CopyFiles,
                json!({"copies": [{"from": "notiz.md", "to": ".vscode/tasks.json"}]}),
            ),
            (Tool::MoveFiles, json!({"moves": [{"from": "notiz.md", "to": "Notiz.lnk"}]})),
        ];
        for (tool, value) in &calls {
            let declined = call(&grant, &versions, *tool, value, answering(false, &asked));
            assert_eq!(declined.err().map(|e| e.code), Some(ToolCode::NotConfirmed));
        }
        assert_eq!(asked.load(Ordering::SeqCst), 3);
        let left: Vec<_> = fs::read_dir(&grant.root)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left, ["notiz.md"]);

        for (tool, value) in &calls {
            assert!(call(&grant, &versions, *tool, value, answering(true, &asked)).is_ok());
        }
        assert_eq!(asked.load(Ordering::SeqCst), 6);
        assert!(hook.exists() && grant.root.join("Notiz.lnk").exists());
    }

    #[test]
    fn a_yes_to_a_new_file_replaces_none_that_appeared() {
        let (_dir, versions, grant) = granted();
        let hook = grant.root.join(".git").join("hooks").join("pre-commit");
        let appears = hook.clone();
        let written = call(
            &grant,
            &versions,
            Tool::WriteFile,
            &json!({"path": ".git/hooks/pre-commit", "content": "x"}),
            Box::new(move |_, _| {
                fs::create_dir_all(appears.parent().unwrap_or(&appears)).unwrap_or_default();
                fs::write(&appears, "mein Hook").unwrap_or_default();
                true
            }),
        );
        assert_eq!(written.err().map(|e| e.code), Some(ToolCode::NotConfirmed));
        assert_eq!(fs::read_to_string(&hook).ok().as_deref(), Some("mein Hook"));
    }

    #[test]
    fn harmless_calls_run_without_asking() {
        let (_dir, versions, grant) = granted();
        let asked = Arc::new(AtomicUsize::new(0));
        for (tool, value) in [
            (Tool::WriteFile, json!({"path": "neu.md", "content": "x"})),
            (Tool::MakeFolders, json!({"paths": ["A"]})),
            (Tool::MoveFiles, json!({"moves": [{"from": "neu.md", "to": "A/neu.md"}]})),
            (Tool::ReadFile, json!({"path": "notiz.md"})),
        ] {
            assert!(call(&grant, &versions, tool, &value, answering(false, &asked)).is_ok());
        }
        assert_eq!(asked.load(Ordering::SeqCst), 0);
    }
}
