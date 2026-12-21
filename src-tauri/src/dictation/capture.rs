//! The microphone: `cpal` (WASAPI) at the device's own rate, downmixed to
//! mono and resampled to 16 kHz as it arrives. The audio stays in memory
//! and goes only to the engine (or, in server mode, to the platform run);
//! it is never written to disk or to a log.

use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::thread::JoinHandle;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;

use super::audio::{self, MODEL_RATE};
use super::sherpa::Resampler;
use super::DictationCode;

/// How often the level meter is reported.
const LEVEL_EVERY: Duration = Duration::from_millis(60);

/// A microphone for the picker.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Microphone {
    /// Stable id (`cpal`'s device id), kept in the settings.
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// The input devices, the system default first.
pub fn microphones() -> Vec<Microphone> {
    let host = cpal::default_host();
    let default_id = host.default_input_device().and_then(|d| d.id().ok()).map(|id| id.to_string());
    let Ok(devices) = host.input_devices() else { return Vec::new() };
    let mut list: Vec<Microphone> = devices
        .filter_map(|device| {
            let id = device.id().ok()?.to_string();
            Some(Microphone {
                is_default: Some(&id) == default_id.as_ref(),
                name: device.to_string(),
                id,
            })
        })
        .collect();
    list.sort_by_key(|m| !m.is_default);
    list
}

/// The name of the microphone a recording with `id` opens (the chosen one,
/// or the default when it is gone or none is chosen), `None` when there is
/// none. For the person to see which microphone listens.
pub fn device_name(id: Option<&str>) -> Option<String> {
    find_device(id).map(|device| device.to_string())
}

fn find_device(id: Option<&str>) -> Option<cpal::Device> {
    let host = cpal::default_host();
    if let Some(id) = id {
        let found = host.input_devices().ok().and_then(|mut devices| {
            devices.find(|d| d.id().is_ok_and(|known| known.to_string() == id))
        });
        if found.is_some() {
            return found;
        }
        log::info!("the chosen microphone is gone; using the default one");
    }
    host.default_input_device()
}

enum Control {
    Stop,
}

/// A running recording. Dropping it without [`Recording::finish`] discards
/// the audio.
pub struct Recording {
    control: SyncSender<Control>,
    thread: Option<JoinHandle<Result<Vec<f32>, DictationCode>>>,
}

impl Recording {
    /// Starts recording from `device` (`None`: the default microphone).
    /// `on_level` gets the meter value (0..1) every ~60 ms; at most
    /// `max_seconds` of audio are kept.
    pub fn start(
        device: Option<String>,
        max_seconds: u32,
        on_level: Box<dyn Fn(f32) + Send>,
    ) -> Result<Self, DictationCode> {
        let (control, controls) = mpsc::sync_channel(1);
        let (ready, started) = mpsc::sync_channel(1);
        let thread = std::thread::Builder::new()
            .name("dictation-capture".into())
            .spawn(move || record(device.as_deref(), max_seconds, &on_level, &controls, &ready))
            .map_err(|_| DictationCode::MicrophoneUnavailable)?;
        // The stream is built on the capture thread (a cpal stream may not
        // move between threads); wait until it runs or fails.
        match started.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(Self { control, thread: Some(thread) }),
            Ok(Err(code)) => Err(code),
            Err(_) => {
                let _ = control.try_send(Control::Stop);
                Err(DictationCode::MicrophoneUnavailable)
            }
        }
    }

    /// Stops and returns the audio: 16 kHz mono.
    pub fn finish(mut self) -> Result<Vec<f32>, DictationCode> {
        let _ = self.control.try_send(Control::Stop);
        self.thread
            .take()
            .ok_or(DictationCode::MicrophoneUnavailable)?
            .join()
            .map_err(|_| DictationCode::MicrophoneUnavailable)?
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        let _ = self.control.try_send(Control::Stop);
    }
}

/// Builds a stream that sends mono chunks of `T` samples, converted to f32.
fn build_stream<T: cpal::SizedSample + Send + 'static>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    convert: fn(&[T]) -> Vec<f32>,
    chunks: SyncSender<Vec<f32>>,
) -> Result<cpal::Stream, cpal::Error> {
    let channels = usize::from(config.channels);
    device.build_input_stream::<T, _, _>(
        *config,
        move |data: &[T], _| {
            // Never block the audio thread: a full queue drops the chunk.
            let _ = chunks.try_send(audio::downmix(&convert(data), channels));
        },
        |error| log::warn!("microphone stream error: {error}"),
        None,
    )
}

fn record(
    device: Option<&str>,
    max_seconds: u32,
    on_level: &dyn Fn(f32),
    controls: &Receiver<Control>,
    ready: &SyncSender<Result<(), DictationCode>>,
) -> Result<Vec<f32>, DictationCode> {
    let fail = |code: DictationCode| {
        let _ = ready.send(Err(code));
        Err(code)
    };
    let Some(device) = find_device(device) else {
        return fail(DictationCode::MicrophoneUnavailable);
    };
    let Ok(supported) = device.default_input_config() else {
        return fail(DictationCode::MicrophoneUnavailable);
    };
    let config = supported.config();
    let Some(resampler) = Resampler::to_model_rate(config.sample_rate) else {
        return fail(DictationCode::MicrophoneUnavailable);
    };
    // About 10 s of buffers between the audio thread and this one.
    let (chunks, incoming) = mpsc::sync_channel::<Vec<f32>>(1024);
    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => build_stream::<f32>(&device, &config, <[f32]>::to_vec, chunks),
        cpal::SampleFormat::I16 => build_stream::<i16>(&device, &config, audio::i16_to_f32, chunks),
        cpal::SampleFormat::U16 => build_stream::<u16>(&device, &config, audio::u16_to_f32, chunks),
        other => {
            log::warn!("unsupported microphone sample format {other:?}");
            return fail(DictationCode::MicrophoneUnavailable);
        }
    };
    let Ok(stream) = stream else { return fail(DictationCode::MicrophoneUnavailable) };
    if stream.play().is_err() {
        return fail(DictationCode::MicrophoneUnavailable);
    }
    let _ = ready.send(Ok(()));

    let max_samples = max_seconds as usize * MODEL_RATE as usize;
    let mut samples: Vec<f32> = Vec::with_capacity(MODEL_RATE as usize * 30);
    let mut meter: Vec<f32> = Vec::new();
    let mut last_level = std::time::Instant::now();
    loop {
        match controls.try_recv() {
            Ok(Control::Stop) | Err(mpsc::TryRecvError::Disconnected) => break,
            Err(mpsc::TryRecvError::Empty) => {}
        }
        match incoming.recv_timeout(Duration::from_millis(20)) {
            Ok(chunk) => {
                meter.extend_from_slice(&chunk);
                if samples.len() < max_samples {
                    samples.extend(resampler.process(&chunk, false));
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if last_level.elapsed() >= LEVEL_EVERY {
            on_level(audio::level(&meter));
            meter.clear();
            last_level = std::time::Instant::now();
        }
    }
    drop(stream);
    // What is still queued belongs to the recording.
    while let Ok(chunk) = incoming.try_recv() {
        if samples.len() < max_samples {
            samples.extend(resampler.process(&chunk, false));
        }
    }
    samples.extend(resampler.process(&[], true));
    samples.truncate(max_samples);
    Ok(samples)
}
