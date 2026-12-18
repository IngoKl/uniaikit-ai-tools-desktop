//! The local engine: NVIDIA Parakeet TDT (int8) through sherpa-onnx's own
//! safe Rust bindings, and silero VAD to split long recordings at pauses.
//! The FFI lives in the `sherpa-onnx` crate; this module has no `unsafe`.

use std::ops::Range;
use std::path::{Path, PathBuf};

use sherpa_onnx::{
    LinearResampler, OfflineRecognizer, OfflineRecognizerConfig, SileroVadModelConfig,
    VadModelConfig, VoiceActivityDetector,
};

use super::archive;
use super::audio::{EnergyDetector, SpeechDetector, MODEL_RATE};
use super::engine::SpeechEngine;
use super::DictationCode;

/// Threads for recognition: the spike measured 4 as the sweet spot.
fn threads() -> i32 {
    let available = std::thread::available_parallelism().map_or(2, std::num::NonZero::get);
    i32::try_from(available.clamp(1, 4)).unwrap_or(4)
}

fn path_string(path: &Path) -> Option<String> {
    path.to_str().map(str::to_owned)
}

/// Parakeet TDT, loaded from an installed model folder.
pub struct SherpaParakeet {
    recognizer: OfflineRecognizer,
}

impl SherpaParakeet {
    pub fn load(dir: &Path) -> Result<Self, DictationCode> {
        let files = archive::transducer_files(dir)?;
        let mut config = OfflineRecognizerConfig::default();
        let model = &mut config.model_config;
        // sherpa-onnx takes UTF-8 paths; a profile folder with other names fails here.
        model.transducer.encoder =
            Some(path_string(&files.encoder).ok_or(DictationCode::EngineFailed)?);
        model.transducer.decoder =
            Some(path_string(&files.decoder).ok_or(DictationCode::EngineFailed)?);
        model.transducer.joiner =
            Some(path_string(&files.joiner).ok_or(DictationCode::EngineFailed)?);
        model.tokens = Some(path_string(&files.tokens).ok_or(DictationCode::EngineFailed)?);
        model.model_type = Some("nemo_transducer".into());
        model.num_threads = threads();
        let recognizer = OfflineRecognizer::create(&config).ok_or(DictationCode::EngineFailed)?;
        Ok(Self { recognizer })
    }
}

impl SpeechEngine for SherpaParakeet {
    fn transcribe(&mut self, samples: &[f32], sample_rate: u32) -> Result<String, DictationCode> {
        let rate = i32::try_from(sample_rate).map_err(|_| DictationCode::EngineFailed)?;
        let stream = self.recognizer.create_stream();
        stream.accept_waveform(rate, samples);
        self.recognizer.decode(&stream);
        Ok(stream.get_result().map(|r| r.text.trim().to_owned()).unwrap_or_default())
    }
}

/// Speech spans from silero VAD; falls back to [`EnergyDetector`] when the
/// bundled model is missing or fails to load.
pub struct SileroDetector {
    model: Option<PathBuf>,
}

impl SileroDetector {
    pub fn new(model: Option<PathBuf>) -> Self {
        Self { model: model.filter(|path| path.is_file()) }
    }

    fn vad(&self) -> Option<VoiceActivityDetector> {
        let model = path_string(self.model.as_ref()?)?;
        let config = VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: Some(model),
                threshold: 0.5,
                min_silence_duration: 0.3,
                min_speech_duration: 0.25,
                window_size: 512,
                // The VAD itself never hands back more than this in one piece.
                max_speech_duration: 20.0,
            },
            sample_rate: i32::try_from(MODEL_RATE).unwrap_or(16_000),
            num_threads: 1,
            ..VadModelConfig::default()
        };
        VoiceActivityDetector::create(&config, 60.0)
    }
}

fn drain(vad: &VoiceActivityDetector, spans: &mut Vec<Range<usize>>) {
    while !vad.is_empty() {
        if let Some(segment) = vad.front() {
            let start = usize::try_from(segment.start()).unwrap_or(0);
            spans.push(start..start + segment.samples().len());
        }
        vad.pop();
    }
}

impl SpeechDetector for SileroDetector {
    fn speech_spans(&mut self, samples: &[f32], sample_rate: u32) -> Vec<Range<usize>> {
        let Some(vad) = (sample_rate == MODEL_RATE).then(|| self.vad()).flatten() else {
            return EnergyDetector.speech_spans(samples, sample_rate);
        };
        let mut spans = Vec::new();
        for window in samples.chunks(512) {
            vad.accept_waveform(window);
            drain(&vad, &mut spans);
        }
        vad.flush();
        drain(&vad, &mut spans);
        spans.sort_by_key(|span| span.start);
        spans
    }
}

/// Resamples mono audio to 16 kHz (sherpa-onnx's windowed-sinc resampler).
pub struct Resampler {
    inner: Option<LinearResampler>,
}

impl Resampler {
    pub fn to_model_rate(input_rate: u32) -> Option<Self> {
        if input_rate == MODEL_RATE {
            return Some(Self { inner: None });
        }
        let input = i32::try_from(input_rate).ok()?;
        let output = i32::try_from(MODEL_RATE).ok()?;
        LinearResampler::create(input, output).map(|inner| Self { inner: Some(inner) })
    }

    /// Resamples one chunk; `flush` on the last one.
    pub fn process(&self, samples: &[f32], flush: bool) -> Vec<f32> {
        match &self.inner {
            Some(resampler) => resampler.resample(samples, flush),
            None => samples.to_vec(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::audio::tests::tone;

    #[test]
    fn resampling_to_16_khz_keeps_the_duration() {
        let resampler = Resampler::to_model_rate(48_000);
        let input: Vec<f32> = tone(3.0, 0.3); // 48 000 samples, read as 48 kHz: 1 s
        let output = resampler.map(|r| r.process(&input, true)).unwrap_or_default();
        assert!(output.len().abs_diff(16_000) < 200, "{}", output.len());
        let same = Resampler::to_model_rate(MODEL_RATE).map(|r| r.process(&[0.5], true));
        assert_eq!(same, Some(vec![0.5]));
    }

    #[test]
    fn without_the_vad_model_the_energy_detector_stands_in() {
        let mut detector = SileroDetector::new(Some(PathBuf::from("missing.onnx")));
        let mut signal = tone(1.0, 0.0);
        signal.extend(tone(1.0, 0.3));
        let spans = detector.speech_spans(&signal, MODEL_RATE);
        assert_eq!(spans.len(), 1);
    }

    #[test]
    fn a_folder_without_a_model_does_not_load() {
        assert!(matches!(
            SherpaParakeet::load(Path::new("missing")),
            Err(DictationCode::ModelInvalidArchive)
        ));
    }

    /// Recognizes the spike's German clip with a real model. Run with
    /// `UNIAIKIT_DICTATION_MODEL=<model folder> [UNIAIKIT_DICTATION_WAV=<16 kHz wav>]
    /// cargo test --release -- --ignored real_model`.
    #[test]
    #[ignore = "needs a downloaded model (UNIAIKIT_DICTATION_MODEL)"]
    fn real_model_smoke_test() -> Result<(), DictationCode> {
        let Some(dir) = std::env::var_os("UNIAIKIT_DICTATION_MODEL").map(PathBuf::from) else {
            return Ok(());
        };
        let wav = std::env::var_os("UNIAIKIT_DICTATION_WAV")
            .map_or_else(|| dir.join("test_wavs").join("de.wav"), PathBuf::from);
        let wave = sherpa_onnx::Wave::read(wav.to_str().unwrap_or_default())
            .ok_or(DictationCode::EngineFailed)?;
        let rate = u32::try_from(wave.sample_rate()).map_err(|_| DictationCode::EngineFailed)?;
        let samples = Resampler::to_model_rate(rate)
            .ok_or(DictationCode::EngineFailed)?
            .process(wave.samples(), true);
        let started = std::time::Instant::now();
        let mut engine = SherpaParakeet::load(&dir)?;
        let loaded = started.elapsed();
        let vad = std::env::var_os("UNIAIKIT_DICTATION_VAD").map(PathBuf::from);
        let text = super::super::engine::transcribe_long(
            &mut engine,
            &mut SileroDetector::new(vad),
            &samples,
        )?;
        log::info!(
            "loaded in {loaded:?}, recognized in {:?}",
            started.elapsed().saturating_sub(loaded)
        );
        // The smoke test shows its result on purpose (opt-in, a sample clip).
        #[allow(clippy::print_stderr)]
        {
            eprintln!("load {loaded:?}, total {:?}: {text}", started.elapsed());
        }
        assert!(!text.trim().is_empty());
        Ok(())
    }
}
