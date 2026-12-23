//! Where a dictation is recognized (Lokal / Server / Automatisch) and the
//! seams to the platform: speech recognition (`transcription-v1`) and the
//! optional cleanup (`dictation-cleanup-v1`), both ordinary runs.
//!
//! The runs themselves live in [`super::runs`].

use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};

use super::engine::Benchmark;
use super::{paste, DictationCode};

/// The person's choice of engine.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineMode {
    /// Recognized on this PC only.
    #[default]
    Local,
    /// Recognized by the platform (audio leaves the PC, costs credits).
    Server,
    /// Local when a model is installed and the PC is fast enough, else the platform.
    Auto,
}

/// Where one dictation is recognized.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Local,
    Server,
    /// Automatisch, a model is installed but its speed is unknown: measure first.
    BenchmarkFirst,
}

/// What [`choose_route`] needs to know.
#[derive(Clone, Copy, Debug)]
pub struct RouteInput {
    pub mode: EngineMode,
    /// A usable model is installed.
    pub model_ready: bool,
    /// `DictationConfig.server.available` (`features.dictation_server`).
    pub server_available: bool,
    pub benchmark: Option<Benchmark>,
}

/// Picks where to recognize, or the reason it cannot happen.
pub fn choose_route(input: RouteInput) -> Result<Route, DictationCode> {
    match input.mode {
        EngineMode::Local if input.model_ready => Ok(Route::Local),
        EngineMode::Local => Err(DictationCode::ModelNotInstalled),
        EngineMode::Server if input.server_available => Ok(Route::Server),
        EngineMode::Server => Err(DictationCode::ServerNotAvailable),
        EngineMode::Auto => match (input.model_ready, input.benchmark, input.server_available) {
            (true, Some(bench), _) if bench.fast_enough() => Ok(Route::Local),
            (true, Some(_), true) | (false, _, true) => Ok(Route::Server),
            // Slow, but nothing better: local it is.
            (true, Some(_), false) => Ok(Route::Local),
            (true, None, _) => Ok(Route::BenchmarkFirst),
            (false, _, false) => Err(DictationCode::ModelNotInstalled),
        },
    }
}

/// A boxed future, so the seams stay object-safe.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The platform's side of dictation ([`super::runs::PlatformRuns`] in the
/// app, a fake in tests).
pub trait RemoteSpeech: Send + Sync {
    /// Recognizes a WAV recording with a run of `tool_id` (`transcription-v1`).
    fn transcribe<'a>(
        &'a self,
        tool_id: &'a str,
        wav: Vec<u8>,
    ) -> BoxFuture<'a, Result<String, DictationCode>>;
    /// Tidies a transcript with a run of `tool_id` (`dictation-cleanup-v1`); only text leaves the PC.
    fn clean_up<'a>(
        &'a self,
        tool_id: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, Result<String, DictationCode>>;
}

/// The text to paste after the optional cleanup: the cleaned text, or the
/// raw transcript on any failure (an error, an empty answer).
pub async fn clean_or_raw(remote: &dyn RemoteSpeech, tool_id: &str, text: String) -> String {
    match remote.clean_up(tool_id, &text).await {
        Ok(cleaned) if !cleaned.trim().is_empty() => cleaned,
        Ok(_) => text,
        Err(code) => {
            log::info!("dictation cleanup skipped: {}", code.as_str());
            text
        }
    }
}

/// `text` as it is pasted: cleaned ([`paste::sanitize`]) and without line
/// breaks or spaces at its end. A last line break is an Enter: it sends the
/// chat message or runs the console line the person only meant to write.
/// Breaks inside the text stay.
pub fn to_paste(text: &str) -> String {
    paste::sanitize(text).trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const FAST: Benchmark = Benchmark { real_time_factor: 0.06, load_seconds: 2.0 };
    const SLOW: Benchmark = Benchmark { real_time_factor: 0.9, load_seconds: 9.0 };

    fn route(
        mode: EngineMode,
        model_ready: bool,
        server_available: bool,
        benchmark: Option<Benchmark>,
    ) -> Result<Route, DictationCode> {
        choose_route(RouteInput { mode, model_ready, server_available, benchmark })
    }

    #[test]
    fn local_needs_a_model() {
        assert_eq!(route(EngineMode::Local, true, false, None), Ok(Route::Local));
        assert_eq!(
            route(EngineMode::Local, false, true, None),
            Err(DictationCode::ModelNotInstalled)
        );
    }

    #[test]
    fn server_needs_the_platform_switch() {
        assert_eq!(route(EngineMode::Server, true, true, None), Ok(Route::Server));
        assert_eq!(
            route(EngineMode::Server, true, false, None),
            Err(DictationCode::ServerNotAvailable)
        );
    }

    #[test]
    fn automatic_measures_once_then_picks() {
        assert_eq!(route(EngineMode::Auto, true, true, None), Ok(Route::BenchmarkFirst));
        assert_eq!(route(EngineMode::Auto, true, true, Some(FAST)), Ok(Route::Local));
        assert_eq!(
            route(EngineMode::Auto, true, true, Some(SLOW)),
            Ok(Route::Server),
            "a slow PC falls back"
        );
        assert_eq!(
            route(EngineMode::Auto, true, false, Some(SLOW)),
            Ok(Route::Local),
            "no server: slow local"
        );
        assert_eq!(
            route(EngineMode::Auto, false, true, None),
            Ok(Route::Server),
            "no model: the platform"
        );
        assert_eq!(
            route(EngineMode::Auto, false, false, None),
            Err(DictationCode::ModelNotInstalled)
        );
    }

    /// Answers the cleanup from a script.
    struct FakeRemote(Result<String, DictationCode>);

    impl RemoteSpeech for FakeRemote {
        fn transcribe<'a>(
            &'a self,
            _tool_id: &'a str,
            _wav: Vec<u8>,
        ) -> BoxFuture<'a, Result<String, DictationCode>> {
            Box::pin(async { Err(DictationCode::ServerFailed) })
        }

        fn clean_up<'a>(
            &'a self,
            _tool_id: &'a str,
            _text: &'a str,
        ) -> BoxFuture<'a, Result<String, DictationCode>> {
            let answer = self.0.clone();
            Box::pin(async move { answer })
        }
    }

    #[tokio::test]
    async fn cleanup_failures_paste_the_raw_transcript() {
        let raw = || "äh also hallo".to_owned();
        let tool = "dictation-cleanup-v1";
        assert_eq!(clean_or_raw(&FakeRemote(Ok("Hallo.".into())), tool, raw()).await, "Hallo.");
        assert_eq!(clean_or_raw(&FakeRemote(Ok("  \n".into())), tool, raw()).await, raw());
        for code in [
            DictationCode::ServerFailed,
            DictationCode::InsufficientCredits,
            DictationCode::NotConfigured,
        ] {
            assert_eq!(clean_or_raw(&FakeRemote(Err(code)), tool, raw()).await, raw());
        }
    }

    #[tokio::test]
    async fn the_pasted_text_never_ends_in_an_enter() {
        let tool = "dictation-cleanup-v1";
        let cleaned = FakeRemote(Ok("git status\r\n \n".into()));
        let text = clean_or_raw(&cleaned, tool, "git status".to_owned()).await;
        assert_eq!(to_paste(&text), "git status");
        let failed = FakeRemote(Err(DictationCode::ServerFailed));
        let text = clean_or_raw(&failed, tool, "Hallo Nib,\nbis gleich.\n".to_owned()).await;
        assert_eq!(to_paste(&text), "Hallo Nib,\nbis gleich.");
    }

    #[test]
    fn automatic_without_a_server_never_sends_audio() {
        for benchmark in [None, Some(FAST), Some(SLOW)] {
            let chosen = route(EngineMode::Auto, true, false, benchmark);
            assert_ne!(chosen, Ok(Route::Server), "{benchmark:?}");
        }
        assert_eq!(
            route(EngineMode::Local, false, true, None),
            Err(DictationCode::ModelNotInstalled),
            "Lokal never falls back to the platform"
        );
    }
}
