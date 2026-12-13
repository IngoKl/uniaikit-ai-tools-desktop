//! The core's own requests for local folders: answering a `tool_request`
//! (`POST /api/v1/runs/{run_id}/tool-results/`, multipart) and fetching the
//! bytes a `write_file` names (`content_url`, `downloadToolContent`).
//!
//! Both go through [`Authorized`] (bearer token, client header, one retry
//! after a 401). A `content_url` must lie on the instance's own origin and
//! under its base path, so the token never goes elsewhere.
//! The multipart body is built here: the HTTP plugin's reqwest has no
//! multipart feature enabled.

use std::time::Duration;

use serde_json::Value;
use tauri_plugin_http::reqwest::Method;
use url::Url;

use super::tools::{ToolOutput, MAX_DOWNLOAD_BYTES};
use super::{ToolCode, ToolError};
use crate::config;
use crate::http::{Authorized, Body};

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

/// Posts the answer to a call (`postToolResult`).
pub async fn post_result(
    client: &Authorized<'_>,
    base: &Url,
    run_id: &str,
    call_id: &str,
    answer: &Answer,
) -> Result<(), UploadCode> {
    if !is_plain_id(run_id) || !is_plain_id(call_id) {
        return Err(ToolCode::BadArguments.as_str().to_owned());
    }
    let url = config::endpoint(base, &format!("api/v1/runs/{run_id}/tool-results/"))
        .ok_or_else(|| UPLOAD_FAILED.to_owned())?;
    let body = multipart_body(call_id, answer);
    let response = client
        .send(Method::POST, &url, Some(&body))
        .await
        .map_err(|error| error.code().to_owned())?;
    if response.status().is_success() {
        return Ok(());
    }
    let status = response.status();
    let code = response
        .bytes()
        .await
        .ok()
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

/// One form field's header line: the name and, for a file, its name.
fn disposition(name: &str, filename: Option<&str>) -> String {
    let clean = |value: &str| -> String {
        value.chars().map(|c| if matches!(c, '"' | '\\' | '\r' | '\n') { '_' } else { c }).collect()
    };
    match filename {
        Some(file) => format!("form-data; name=\"{name}\"; filename=\"{}\"", clean(file)),
        None => format!("form-data; name=\"{name}\""),
    }
}

/// The `ToolResultForm` as a `multipart/form-data` body.
pub fn multipart_body(call_id: &str, answer: &Answer) -> Body {
    let boundary = format!("uniaikit-{:032x}", rand::random::<u128>());
    let mut body = Vec::new();
    let mut part =
        |name: &str, filename: Option<&str>, content_type: Option<&str>, value: &[u8]| {
            body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
            body.extend_from_slice(
                format!("Content-Disposition: {}\r\n", disposition(name, filename)).as_bytes(),
            );
            if let Some(content_type) = content_type {
                body.extend_from_slice(format!("Content-Type: {content_type}\r\n").as_bytes());
            }
            body.extend_from_slice(b"\r\n");
            body.extend_from_slice(value);
            body.extend_from_slice(b"\r\n");
        };
    part("call_id", None, None, call_id.as_bytes());
    match answer {
        Answer::Ok(output) => {
            part("outcome", None, None, b"ok");
            let json = serde_json::to_vec(&output.result).unwrap_or_else(|_| b"{}".to_vec());
            part("result", None, Some("application/json"), &json);
            if let Some((name, bytes)) = &output.file {
                part("file", Some(name), Some("application/octet-stream"), bytes);
            }
        }
        Answer::Error(error) => {
            part("outcome", None, None, b"error");
            part("error_code", None, None, error.code.as_str().as_bytes());
            part("error_message", None, None, error.message.as_bytes());
        }
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Body { content_type: format!("multipart/form-data; boundary={boundary}"), bytes: body }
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
    fn ids_are_plain() {
        assert!(is_plain_id("3f2a-b_9"));
        assert!(!is_plain_id("../x"));
        assert!(!is_plain_id(""));
    }
}
