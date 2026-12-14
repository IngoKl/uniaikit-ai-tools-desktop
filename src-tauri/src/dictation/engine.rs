//! The speech engine behind a trait, and the worker thread that owns it.
//!
//! Loading Parakeet takes about 2 s and 1 GB of memory, so the model is
//! loaded on the first dictation and dropped after [`IDLE_UNLOAD`] without
//! one. All of it runs on one worker thread: the UI and the hotkey never
//! wait for it, and only one recognition runs at a time.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use super::audio::{self, SpeechDetector, MODEL_RATE};
use super::DictationCode;

/// The model is dropped after this long without a dictation.
pub const IDLE_UNLOAD: Duration = Duration::from_secs(5 * 60);

/// A loaded speech model.
pub trait SpeechEngine: Send {
    /// Recognises one stretch of audio (mono, `sample_rate`), at most about
    /// 20 s; longer audio goes through [`transcribe_long`].
    fn transcribe(&mut self, samples: &[f32], sample_rate: u32) -> Result<String, DictationCode>;
}

/// Loads an engine from an installed model folder.
pub type Loader = Box<dyn Fn(&Path) -> Result<Box<dyn SpeechEngine>, DictationCode> + Send>;
/// Makes the speech detector for long recordings.
pub type DetectorFactory = Box<dyn Fn() -> Box<dyn SpeechDetector> + Send>;

/// Recognises a whole recording: split at pauses into chunks of at most
/// 20 s, each normalised in volume, the texts joined with spaces. Silence
/// alone gives an empty text.
pub fn transcribe_long(
    engine: &mut dyn SpeechEngine,
    detector: &mut dyn SpeechDetector,
    samples: &[f32],
) -> Result<String, DictationCode> {
    let spans = detector.speech_spans(samples, MODEL_RATE);
    let mut texts = Vec::new();
    for chunk in audio::plan_model_chunks(&spans, samples.len()) {
        let normalized = audio::normalize(&samples[chunk]);
        let text = engine.transcribe(&normalized, MODEL_RATE)?;
        let text = text.trim();
        if !text.is_empty() {
            texts.push(text.to_owned());
        }
    }
    Ok(texts.join(" "))
}

/// The outcome of the one-off speed check (`Automatisch`).
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Benchmark {
    /// Seconds of compute per second of audio (lower is faster).
    pub real_time_factor: f32,
    pub load_seconds: f32,
}

/// Fast enough when a 10 s dictation takes at most about 3 s.
pub const MAX_REAL_TIME_FACTOR: f32 = 0.3;

impl Benchmark {
    pub fn fast_enough(self) -> bool {
        self.real_time_factor <= MAX_REAL_TIME_FACTOR
    }
}

/// The audio the speed check recognises: 8 s of a voice-like signal.
fn benchmark_audio() -> Vec<f32> {
    #[allow(clippy::cast_precision_loss)]
    (0..(8 * MODEL_RATE as usize))
        .map(|i| {
            let t = i as f32 / MODEL_RATE as f32;
            let envelope = (t * 3.0 * std::f32::consts::TAU).sin().abs();
            0.2 * envelope
                * ((t * 180.0 * std::f32::consts::TAU).sin()
                    + 0.5 * (t * 720.0 * std::f32::consts::TAU).sin())
        })
        .collect()
}

enum Job {
    Transcribe {
        model: PathBuf,
        samples: Vec<f32>,
        reply: oneshot::Sender<Result<String, DictationCode>>,
    },
    Benchmark {
        model: PathBuf,
        reply: oneshot::Sender<Result<Benchmark, DictationCode>>,
    },
    Unload,
}

/// Handle to the worker thread.
pub struct EngineWorker {
    jobs: Mutex<Sender<Job>>,
}

struct Loaded {
    model: PathBuf,
    engine: Box<dyn SpeechEngine>,
}

impl EngineWorker {
    /// Starts the worker; `idle` is how long a loaded model is kept unused.
    pub fn start(loader: Loader, detector: DetectorFactory, idle: Duration) -> Self {
        let (sender, receiver) = mpsc::channel();
        let spawned = std::thread::Builder::new()
            .name("dictation-engine".into())
            .spawn(move || run(&receiver, &loader, &detector, idle));
        if let Err(error) = spawned {
            log::error!("cannot start the dictation engine thread: {error}");
        }
        Self { jobs: Mutex::new(sender) }
    }

    fn send(&self, job: Job) -> Result<(), DictationCode> {
        self.jobs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .send(job)
            .map_err(|_| DictationCode::EngineFailed)
    }

    /// Recognises 16 kHz mono audio with the model in `model`.
    pub async fn transcribe(
        &self,
        model: PathBuf,
        samples: Vec<f32>,
    ) -> Result<String, DictationCode> {
        let (reply, answer) = oneshot::channel();
        self.send(Job::Transcribe { model, samples, reply })?;
        answer.await.map_err(|_| DictationCode::EngineFailed)?
    }

    /// Measures load time and speed with the model in `model`.
    pub async fn benchmark(&self, model: PathBuf) -> Result<Benchmark, DictationCode> {
        let (reply, answer) = oneshot::channel();
        self.send(Job::Benchmark { model, reply })?;
        answer.await.map_err(|_| DictationCode::EngineFailed)?
    }

    /// Drops the loaded model now (e.g. before deleting it).
    pub fn unload(&self) {
        let _ = self.send(Job::Unload);
    }
}

fn load<'a>(
    slot: &'a mut Option<Loaded>,
    loader: &Loader,
    model: &Path,
) -> Result<&'a mut Box<dyn SpeechEngine>, DictationCode> {
    if slot.as_ref().is_some_and(|loaded| loaded.model != model) {
        *slot = None;
    }
    if slot.is_none() {
        *slot = Some(Loaded { model: model.to_path_buf(), engine: loader(model)? });
    }
    slot.as_mut().map(|loaded| &mut loaded.engine).ok_or(DictationCode::EngineFailed)
}

fn run(jobs: &Receiver<Job>, loader: &Loader, detector: &DetectorFactory, idle: Duration) {
    let mut current: Option<Loaded> = None;
    loop {
        let job = if current.is_some() {
            match jobs.recv_timeout(idle) {
                Ok(job) => job,
                Err(RecvTimeoutError::Timeout) => {
                    log::info!("dictation model unloaded after idling");
                    current = None;
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
        } else {
            match jobs.recv() {
                Ok(job) => job,
                Err(_) => return,
            }
        };
        match job {
            Job::Transcribe { model, samples, reply } => {
                let result = load(&mut current, loader, &model).and_then(|engine| {
                    transcribe_long(engine.as_mut(), detector().as_mut(), &samples)
                });
                let _ = reply.send(result);
            }
            Job::Benchmark { model, reply } => {
                let started = Instant::now();
                let result = load(&mut current, loader, &model).and_then(|engine| {
                    let load_seconds = started.elapsed().as_secs_f32();
                    let samples = benchmark_audio();
                    let decode = Instant::now();
                    engine.transcribe(&samples, MODEL_RATE)?;
                    #[allow(clippy::cast_precision_loss)]
                    let audio_seconds = samples.len() as f32 / MODEL_RATE as f32;
                    Ok(Benchmark {
                        real_time_factor: decode.elapsed().as_secs_f32() / audio_seconds,
                        load_seconds,
                    })
                });
                let _ = reply.send(result);
            }
            Job::Unload => current = None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::audio::tests::{silence, tone};
    use crate::dictation::audio::EnergyDetector;
    use std::sync::Arc;

    /// Counts loads.
    #[derive(Clone, Default)]
    struct LoadCounter(Arc<Mutex<u32>>);

    impl LoadCounter {
        fn bump(&self) {
            *self.0.lock().unwrap_or_else(PoisonError::into_inner) += 1;
        }
        fn get(&self) -> u32 {
            *self.0.lock().unwrap_or_else(PoisonError::into_inner)
        }
    }

    /// Answers with the chunk's length in seconds.
    struct Echo;
    impl SpeechEngine for Echo {
        fn transcribe(&mut self, samples: &[f32], rate: u32) -> Result<String, DictationCode> {
            #[allow(clippy::cast_precision_loss)]
            Ok(format!("{:.0}s", samples.len() as f32 / rate as f32))
        }
    }

    #[test]
    fn long_audio_is_recognised_in_chunks_and_joined() -> Result<(), DictationCode> {
        let mut signal = Vec::new();
        for _ in 0..3 {
            signal.extend(tone(12.0, 0.3));
            signal.extend(silence(1.0));
        }
        let text = transcribe_long(&mut Echo, &mut EnergyDetector, &signal)?;
        let parts: Vec<&str> = text.split(' ').collect();
        assert_eq!(parts.len(), 3, "{text}");
        assert_eq!(transcribe_long(&mut Echo, &mut EnergyDetector, &silence(3.0))?, "");
        Ok(())
    }

    fn worker(counter: &LoadCounter, idle: Duration) -> EngineWorker {
        let counter = counter.clone();
        EngineWorker::start(
            Box::new(move |_| {
                counter.bump();
                Ok(Box::new(Echo) as Box<dyn SpeechEngine>)
            }),
            Box::new(|| Box::new(EnergyDetector) as Box<dyn SpeechDetector>),
            idle,
        )
    }

    #[tokio::test]
    async fn the_model_loads_once_and_unloads_when_idle() -> Result<(), DictationCode> {
        let counter = LoadCounter::default();
        let worker = worker(&counter, Duration::from_millis(150));
        let model = PathBuf::from("m");
        assert_eq!(worker.transcribe(model.clone(), tone(2.0, 0.3)).await?, "2s");
        assert_eq!(worker.transcribe(model.clone(), tone(3.0, 0.3)).await?, "3s");
        assert_eq!(counter.get(), 1, "kept loaded between dictations");
        tokio::time::sleep(Duration::from_millis(400)).await;
        worker.transcribe(model.clone(), tone(1.0, 0.3)).await?;
        assert_eq!(counter.get(), 2, "loaded again after idling");
        worker.transcribe(PathBuf::from("other"), tone(1.0, 0.3)).await?;
        assert_eq!(counter.get(), 3, "another model replaces the loaded one");
        Ok(())
    }

    #[tokio::test]
    async fn a_failing_load_is_reported() {
        let worker = EngineWorker::start(
            Box::new(|_| Err(DictationCode::EngineFailed)),
            Box::new(|| Box::new(EnergyDetector) as Box<dyn SpeechDetector>),
            IDLE_UNLOAD,
        );
        assert_eq!(
            worker.transcribe(PathBuf::from("m"), tone(1.0, 0.3)).await,
            Err(DictationCode::EngineFailed)
        );
    }

    #[tokio::test]
    async fn the_benchmark_measures_speed() -> Result<(), DictationCode> {
        let counter = LoadCounter::default();
        let result = worker(&counter, IDLE_UNLOAD).benchmark(PathBuf::from("m")).await?;
        assert!(result.real_time_factor >= 0.0 && result.fast_enough());
        assert!(!Benchmark { real_time_factor: 0.8, load_seconds: 2.0 }.fast_enough());
        Ok(())
    }
}
