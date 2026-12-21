//! The core's own requests for local folders: answering a `tool_request`
//! (`POST /api/v1/runs/{run_id}/tool-results/`, multipart) and fetching the
//! bytes a `write_file` names (`content_url`, `downloadToolContent`).
//!
//! Both go through [`Authorized`] (bearer token, client header, one retry
//! after a 401). A `content_url` must lie on the instance's own origin and
//! under its base path, so the token never goes elsewhere.
//! The multipart body is built with [`Form`] (the HTTP plugin's reqwest
//! has no multipart feature enabled).

use std::time::Duration;

use serde_json::Value;
use tauri_plugin_http::reqwest::Method;
use url::Url;

use super::tools::{ToolOutput, MAX_DOWNLOAD_BYTES};
use super::{ToolCode, ToolError};
use crate::config;
use crate::http::{self, Authorized, Body, Form};

/// How long one answer or download may take.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

/// The answer to one call.
pub enum Answer {
    Ok(ToolOutput),
    Error(ToolError),
}

/// Run ids, call ids and error codes go into URLs, form fields and logs:
/// plain tokens only.
pub fn is_plain_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Why an answer did not reach the platform: a code for the UI (an open
/// set: the platform's own `error` when it sent a plain one).
pub type UploadCode = String;

const UPLOAD_FAILED: &str = "upload_failed";
/// An error answer is a small JSON object; more is not read.
const MAX_ERROR_BYTES: usize = 16 * 1024;

/// Posts the answer to a call (`postToolResult`).
pub async fn post_result(
    client: &Authorized<'_>,
    base: &Url,
    run_id: &str,
    call_id: &str,
    answer: &Answer,
) -> Result<(), UploadCode> {
    post_result_as(client, base, run_id, call_id, answer, OCTET_STREAM).await
}

/// The content type of a folder tool's file.
const OCTET_STREAM: &str = "application/octet-stream";

/// [`post_result`] with the content type of the answer's file (the
/// Nibdive's frame is `image/jpeg`).
pub async fn post_result_as(
    client: &Authorized<'_>,
    base: &Url,
    run_id: &str,
    call_id: &str,
    answer: &Answer,
    file_type: &str,
) -> Result<(), UploadCode> {
    if !is_plain_id(run_id) || !is_plain_id(call_id) {
        return Err(ToolCode::BadArguments.as_str().to_owned());
    }
    let url = config::endpoint(base, &format!("api/v1/runs/{run_id}/tool-results/"))
        .ok_or_else(|| UPLOAD_FAILED.to_owned())?;
    let body = multipart_body_as(call_id, answer, file_type);
    let response = client
        .send(Method::POST, &url, Some(&body))
        .await
        .map_err(|error| error.code().to_owned())?;
    if response.status().is_success() {
        return Ok(());
    }
    let status = response.status();
    let mut response = response;
    let code = http::read_limited(&mut response, MAX_ERROR_BYTES)
        .await
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|body| body.get("error").and_then(Value::as_str).map(str::to_owned))
        .filter(|code| is_plain_id(code))
        .unwrap_or_else(|| UPLOAD_FAILED.to_owned());
    log::warn!("posting a tool result failed: {status} {code}");
    Err(code)
}

/// The bytes behind a `content_url` (`downloadToolContent`), checked
/// against the announced `size` and [`MAX_DOWNLOAD_BYTES`].
pub async fn download(
    client: &Authorized<'_>,
    base: &Url,
    content_url: &str,
    size: Option<u64>,
) -> Result<Vec<u8>, ToolError> {
    let too_large = || ToolError::too_large("the file is too large to write");
    let url = same_instance_url(base, content_url)
        .ok_or_else(|| ToolError::bad_arguments("`content_url` is not on this platform"))?;
    if size.is_some_and(|size| size > MAX_DOWNLOAD_BYTES) {
        return Err(too_large());
    }
    let mut response = client.send(Method::GET, &url, None).await.map_err(|error| {
        ToolError::new(ToolCode::IoError, format!("download failed: {}", error.code()))
    })?;
    if !response.status().is_success() {
        return Err(ToolError::new(
            ToolCode::IoError,
            format!("download answered {}", response.status()),
        ));
    }
    if response.content_length().is_some_and(|len| len > MAX_DOWNLOAD_BYTES) {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| ToolError::new(ToolCode::IoError, "the download broke off"))?
    {
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 > MAX_DOWNLOAD_BYTES {
            return Err(too_large());
        }
    }
    if size.is_some_and(|size| size != bytes.len() as u64) {
        return Err(ToolError::new(ToolCode::IoError, "the download is not the announced size"));
    }
    Ok(bytes)
}

/// `content_url` resolved like the UI resolves `events_url` (against the
/// base with a trailing slash); `None` unless it stays on the instance's
/// origin and under its base path.
pub fn same_instance_url(base: &Url, content_url: &str) -> Option<Url> {
    let root = Url::parse(&format!("{}/", config::base_string(base))).ok()?;
    let url = root.join(content_url).ok()?;
    let same_origin = url.scheme() == root.scheme()
        && url.host_str() == root.host_str()
        && url.port_or_known_default() == root.port_or_known_default();
    (same_origin && url.path().starts_with(root.path()) && url.username().is_empty()).then_some(url)
}

/// The `ToolResultForm` as a `multipart/form-data` body.
#[cfg(test)]
pub fn multipart_body(call_id: &str, answer: &Answer) -> Body {
    multipart_body_as(call_id, answer, OCTET_STREAM)
}

/// [`multipart_body`] with the content type of the file part.
pub fn multipart_body_as(call_id: &str, answer: &Answer, file_type: &str) -> Body {
    let form = Form::default().text("call_id", call_id);
    let form = match answer {
        Answer::Ok(output) => {
            let form = form.text("outcome", "ok").json("result", &output.result);
            match &output.file {
                Some((name, bytes)) => form.file("file", name, file_type, bytes),
                None => form,
            }
        }
        Answer::Error(error) => form
            .text("outcome", "error")
            .text("error_code", error.code.as_str())
            .text("error_message", &error.message),
    };
    form.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn content_urls_stay_on_the_instance() {
        let base = Url::parse("https://uni.example.org/kit").unwrap_or_else(|_| unreachable!());
        let ok = |raw: &str| same_instance_url(&base, raw).map(|u| u.to_string());
        assert_eq!(
            ok("/kit/api/v1/runs/r1/tool-content/c1/"),
            Some("https://uni.example.org/kit/api/v1/runs/r1/tool-content/c1/".into())
        );
        assert_eq!(ok("api/v1/x"), Some("https://uni.example.org/kit/api/v1/x".into()));
        assert_eq!(ok("/other/api"), None);
        assert_eq!(ok("https://evil.example.org/kit/x"), None);
        assert_eq!(ok("//evil.example.org/kit/x"), None);
        assert_eq!(ok("http://uni.example.org/kit/x"), None);
        assert_eq!(ok("https://me@uni.example.org/kit/x"), None);
    }

    #[test]
    fn builds_the_tool_result_form() {
        let output = ToolOutput {
            result: json!({"path": "a.pdf"}),
            file: Some(("a\"b.pdf".into(), vec![0, 1, 2])),
            path: None,
        };
        let body = multipart_body("call_1", &Answer::Ok(output));
        let boundary = body.content_type.trim_start_matches("multipart/form-data; boundary=");
        let text = String::from_utf8_lossy(&body.bytes);
        assert!(text.starts_with(&format!("--{boundary}\r\n")));
        assert!(text.contains("name=\"call_id\"\r\n\r\ncall_1\r\n"));
        assert!(text.contains("name=\"outcome\"\r\n\r\nok\r\n"));
        assert!(text.contains("name=\"file\"; filename=\"a_b.pdf\""));
        assert!(text.ends_with(&format!("--{boundary}--\r\n")));

        let body = multipart_body("c", &Answer::Error(ToolError::read_only()));
        let text = String::from_utf8_lossy(&body.bytes);
        assert!(text.contains("name=\"error_code\"\r\n\r\nread_only\r\n"));
    }

    #[test]
    fn the_file_part_may_be_a_jpeg() {
        let output = ToolOutput {
            result: json!({"done": 1}),
            file: Some(("screen.jpg".into(), vec![0xFF, 0xD8])),
            path: None,
        };
        let body = multipart_body_as("c", &Answer::Ok(output), "image/jpeg");
        let text = String::from_utf8_lossy(&body.bytes);
        assert!(text.contains("filename=\"screen.jpg\"\r\nContent-Type: image/jpeg\r\n"));
        let plain =
            ToolOutput { result: json!({}), file: Some(("a.bin".into(), vec![1])), path: None };
        let body = multipart_body("c", &Answer::Ok(plain));
        assert!(
            String::from_utf8_lossy(&body.bytes).contains("Content-Type: application/octet-stream")
        );
    }

    #[test]
    fn ids_are_plain() {
        assert!(is_plain_id("3f2a-b_9"));
        assert!(!is_plain_id("../x"));
        assert!(!is_plain_id(""));
    }
}
