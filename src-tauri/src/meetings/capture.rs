//! The recording's sources: a microphone and the PC's own sound.
//!
//! Each source runs on its own thread with its own `cpal` stream (WASAPI):
//! the microphone as an input stream, the PC's sound as an input stream on
//! an output device, which WASAPI records as loopback. Each converts what
//! arrives to 16 kHz mono and appends it to its queue; the recorder takes
//! from the queues by the clock (`mixer.rs`).
//!
//! A source whose device fails (unplugged, the driver restarted) is marked
//! lost and rebuilt every few seconds, on the default device if the chosen
//! one is gone; the recording goes on with silence meanwhile.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;

use super::mixer::MAX_QUEUE_SAMPLES;
use super::MeetingCode;
use crate::dictation::audio;
use crate::dictation::sherpa::Resampler;

/// How long a source waits before it tries a failed device again.
const RETRY_EVERY: Duration = Duration::from_secs(2);
/// How long the first stream may take to start.
const START_TIMEOUT: Duration = Duration::from_secs(5);
/// A queue the recorder stopped taking from is capped here (memory).
const HARD_QUEUE_CAP: usize = 4 * MAX_QUEUE_SAMPLES;

/// A device for the pickers.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct MeetingDevices {
    pub microphones: Vec<AudioDevice>,
    pub outputs: Vec<AudioDevice>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Microphone,
    System,
}

impl Kind {
    fn unavailable(self) -> MeetingCode {
        match self {
            Self::Microphone => MeetingCode::MicrophoneUnavailable,
            Self::System => MeetingCode::SystemAudioUnavailable,
        }
    }
}

fn device_id(device: &cpal::Device) -> Option<String> {
    device.id().ok().map(|id| id.to_string())
}

fn list(kind: Kind) -> Vec<AudioDevice> {
    let host = cpal::default_host();
    let (default, devices) = match kind {
        Kind::Microphone => (host.default_input_device(), host.input_devices()),
        Kind::System => (host.default_output_device(), host.output_devices()),
    };
    let default_id = default.as_ref().and_then(device_id);
    let Ok(devices) = devices else { return Vec::new() };
    let mut found: Vec<AudioDevice> = devices
        .filter_map(|device| {
            let id = device_id(&device)?;
            Some(AudioDevice {
                is_default: Some(&id) == default_id.as_ref(),
                name: device.to_string(),
                id,
            })
        })
        .collect();
    found.sort_by_key(|d| !d.is_default);
    found
}

/// The microphones and output devices, the defaults first.
pub fn devices() -> MeetingDevices {
    MeetingDevices { microphones: list(Kind::Microphone), outputs: list(Kind::System) }
}

fn find_device(kind: Kind, id: Option<&str>) -> Option<cpal::Device> {
    let host = cpal::default_host();
    if let Some(id) = id {
        let devices = match kind {
            Kind::Microphone => host.input_devices(),
            Kind::System => host.output_devices(),
        };
        let found =
            devices.ok().and_then(|mut all| all.find(|d| device_id(d).as_deref() == Some(id)));
        if found.is_some() {
            return found;
        }
        log::info!("a chosen recording device is gone; using the default one");
    }
    match kind {
        Kind::Microphone => host.default_input_device(),
        Kind::System => host.default_output_device(),
    }
}

/// What a source shares with the recorder.
#[derive(Default)]
pub struct Shared {
    pub queue: VecDeque<f32>,
    /// The device failed and is not back yet.
    pub lost: bool,
}

/// A running source; ends when the recording's stop flag is set.
pub struct Source {
    pub shared: Arc<Mutex<Shared>>,
    thread: Option<JoinHandle<()>>,
}

impl Source {
    /// Opens the device and starts the stream; fails when the first stream
    /// does not run within a few seconds.
    pub fn start(
        kind: Kind,
        device: Option<String>,
        stop: Arc<AtomicBool>,
    ) -> Result<Self, MeetingCode> {
        let shared = Arc::new(Mutex::new(Shared::default()));
        let (ready, started) = mpsc::sync_channel(1);
        let thread_shared = shared.clone();
        let thread = std::thread::Builder::new()
            .name("meeting-capture".into())
            .spawn(move || run(kind, device.as_deref(), &thread_shared, &stop, &ready))
            .map_err(|_| kind.unavailable())?;
        match started.recv_timeout(START_TIMEOUT) {
            Ok(true) => Ok(Self { shared, thread: Some(thread) }),
            _ => Err(kind.unavailable()),
        }
    }

    /// Waits for the thread after the stop flag was set.
    pub fn join(mut self) {
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn lock(shared: &Mutex<Shared>) -> std::sync::MutexGuard<'_, Shared> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

type Chunk = Vec<f32>;

fn build_stream<T: cpal::SizedSample + Send + 'static>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    convert: fn(&[T]) -> Vec<f32>,
    chunks: SyncSender<Chunk>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream, cpal::Error> {
    let channels = usize::from(config.channels);
    device.build_input_stream::<T, _, _>(
        *config,
        move |data: &[T], _| {
            // Never block the audio thread: a full queue drops the chunk.
            let _ = chunks.try_send(audio::downmix(&convert(data), channels));
        },
        move |error| {
            log::warn!("a recording stream failed: {error}");
            failed.store(true, Ordering::SeqCst);
        },
        None,
    )
}

/// A running stream with the resampler for its rate.
struct Open {
    _stream: cpal::Stream,
    resampler: Resampler,
}

fn open(
    kind: Kind,
    device: Option<&str>,
    chunks: SyncSender<Chunk>,
    failed: &Arc<AtomicBool>,
) -> Option<Open> {
    let device = find_device(kind, device)?;
    let supported = match kind {
        Kind::Microphone => device.default_input_config(),
        Kind::System => device.default_output_config(),
    }
    .ok()?;
    let config = supported.config();
    let resampler = Resampler::to_model_rate(config.sample_rate)?;
    let failed = failed.clone();
    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => {
            build_stream::<f32>(&device, &config, <[f32]>::to_vec, chunks, failed)
        }
        cpal::SampleFormat::I16 => {
            build_stream::<i16>(&device, &config, audio::i16_to_f32, chunks, failed)
        }
        cpal::SampleFormat::U16 => {
            build_stream::<u16>(&device, &config, audio::u16_to_f32, chunks, failed)
        }
        other => {
            log::warn!("unsupported recording sample format {other:?}");
            return None;
        }
    }
    .ok()?;
    stream.play().ok()?;
    Some(Open { _stream: stream, resampler })
}

fn push(shared: &Mutex<Shared>, samples: Vec<f32>) {
    let mut shared = lock(shared);
    shared.queue.extend(samples);
    if shared.queue.len() > HARD_QUEUE_CAP {
        let excess = shared.queue.len() - HARD_QUEUE_CAP;
        shared.queue.drain(..excess);
    }
}

/// Sleeps up to `pause`, waking early when the recording stops.
fn wait(stop: &AtomicBool, pause: Duration) {
    let until = Instant::now() + pause;
    while Instant::now() < until && !stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn run(
    kind: Kind,
    device: Option<&str>,
    shared: &Mutex<Shared>,
    stop: &AtomicBool,
    ready: &SyncSender<bool>,
) {
    let mut first = true;
    while !stop.load(Ordering::SeqCst) {
        // About 10 s of buffers between the audio thread and this one.
        let (chunks, incoming) = mpsc::sync_channel::<Chunk>(1024);
        let failed = Arc::new(AtomicBool::new(false));
        let Some(stream) = open(kind, device, chunks, &failed) else {
            if first {
                let _ = ready.send(false);
                return;
            }
            lock(shared).lost = true;
            wait(stop, RETRY_EVERY);
            continue;
        };
        if first {
            let _ = ready.send(true);
            first = false;
        }
        lock(shared).lost = false;
        loop {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            if failed.load(Ordering::SeqCst) {
                break;
            }
            match incoming.recv_timeout(Duration::from_millis(50)) {
                Ok(chunk) => push(shared, stream.resampler.process(&chunk, false)),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        drop(stream);
        lock(shared).lost = true;
        wait(stop, RETRY_EVERY);
    }
}
