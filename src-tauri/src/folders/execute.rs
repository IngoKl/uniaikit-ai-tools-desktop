//! One `tool_request`, from the web view's hand-off to the platform's answer.
//!
//! 1. The grant is looked up and re-checked (`grants.rs`); a missing grant
//!    is answered `grant_missing`.
//! 2. A `write_file` that names `content_url` gets its bytes first, and
//!    only for a writable grant (a read-only folder downloads nothing).
//! 3. The tool runs on a blocking thread (`tools::run`), never on the async
//!    runtime.
//! 4. The answer, success or refusal, is posted to the platform
//!    (`upload::post_result`). A refused call is answered, never run.
//!
//! The web view gets only a [`LocalToolOutcome`]: ok or a code, and the
//! path touched, for the activity log.

use super::tools::{self, Tool};
use super::upload::{self, Answer};
use super::{InstanceFolders, LocalToolOutcome, LocalToolRequest, ToolCode, ToolError};
use crate::error::{AppError, AppResult};
use crate::http::Authorized;

/// Runs `request` on its grant and answers the platform. `Err` only when
/// the tool's thread could not run at all.
pub async fn execute(
    folders: &InstanceFolders,
    client: &Authorized<'_>,
    request: LocalToolRequest,
) -> AppResult<LocalToolOutcome> {
    let answer = match run(folders, client, &request).await? {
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
        tools::run(tool, &args, &grant, &versions, downloaded)
    })
    .await
    .map_err(|e| AppError::Internal(format!("the folder tool did not finish: {e}")))
}
