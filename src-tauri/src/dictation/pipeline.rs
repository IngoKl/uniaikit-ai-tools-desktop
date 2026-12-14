//! Where a dictation is recognised (Lokal / Server / Automatisch) and the
//! seams to the platform: speech recognition (`transcription-v1`) and the
//! optional cleanup (`dictation-cleanup-v1`), both ordinary runs.
//!
//! The runs need contract 1.2.0 in the generated client and the run
//! machinery; until that is wired, [`PlatformRuns`] answers
//! `server_not_available` and the UI keeps those options disabled.

use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};

use super::engine::Benchmark;
use super::DictationCode;

/// The person's choice of engine.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineMode {
    /// Recognised on this PC only.
    #[default]
    Local,
    /// Recognised by the platform (audio leaves the PC, costs credits).
    Server,
    /// Local when a model is installed and the PC is fast enough, else the platform.
    Auto,
}

/// Where one dictation is recognised.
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
    /// `DictationConfig.server.available` (and the run seam is wired).
    pub server_available: bool,
    pub benchmark: Option<Benchmark>,
}

/// Picks where to recognise, or the reason it cannot happen.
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

/// The platform's side of dictation.
pub trait RemoteSpeech: Send + Sync {
    /// Recognises a WAV recording with a run of `tool_id` (`transcription-v1`).
    fn transcribe<'a>(
        &'a self,
        tool_id: &'a str,
        wav: Vec<u8>,
        language: &'a str,
    ) -> BoxFuture<'a, Result<String, DictationCode>>;
    /// Tidies a transcript with a run of `tool_id` (`dictation-cleanup-v1`); only text leaves the PC.
    fn clean_up<'a>(
        &'a self,
        tool_id: &'a str,
        text: &'a str,
    ) -> BoxFuture<'a, Result<String, DictationCode>>;
    /// Whether the runs can be started from this build at all.
    fn wired(&self) -> bool;
}

/// The platform runs, until contract 1.2.0 is synced: not available.
#[derive(Debug, Default)]
pub struct PlatformRuns;

impl RemoteSpeech for PlatformRuns {
    fn transcribe<'a>(
        &'a self,
        _tool_id: &'a str,
        _wav: Vec<u8>,
        _language: &'a str,
    ) -> BoxFuture<'a, Result<String, DictationCode>> {
        Box::pin(async { Err(DictationCode::ServerNotAvailable) })
    }

    fn clean_up<'a>(
        &'a self,
        _tool_id: &'a str,
        _text: &'a str,
    ) -> BoxFuture<'a, Result<String, DictationCode>> {
        Box::pin(async { Err(DictationCode::CleanupNotAvailable) })
    }

    fn wired(&self) -> bool {
        false
    }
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

    #[tokio::test]
    async fn the_platform_seam_answers_not_available_until_wired() {
        let runs = PlatformRuns;
        assert!(!runs.wired());
        assert_eq!(
            runs.transcribe("transcription-v1", vec![], "de").await,
            Err(DictationCode::ServerNotAvailable)
        );
        assert_eq!(
            runs.clean_up("dictation-cleanup-v1", "äh hallo").await,
            Err(DictationCode::CleanupNotAvailable)
        );
    }
}
