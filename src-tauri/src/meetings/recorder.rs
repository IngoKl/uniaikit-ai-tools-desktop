//! The running recording: one thread that mixes the sources by the clock
//! and writes the audio to disk as it arrives.
//!
//! - A new part file every [`PART_SECONDS`]; the header's sizes are
//!   rewritten and the file synced every [`CHECKPOINT_EVERY`].
//! - Paused time is not recorded: the queues are emptied and the clock
//!   stands still. Time the PC slept is not recorded either
//!   ([`mixer::MAX_TICK_GAP`]).
//! - A stop or pause first writes what the cushion still held back.
//! - It stops by itself when the disk is nearly full ([`STOP_FREE_BYTES`])
//!   or after [`MAX_SECONDS`], and reports why.
//! - Every ~200 ms it tells the main window the levels and the time
//!   (`meeting://live`, no audio).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use super::capture::{Kind, Shared, Source};
use super::mixer::{self, MAX_QUEUE_SAMPLES};
use super::storage;
use super::wav::{WavWriter, RATE};
use super::{MeetingLive, StopReason, LIVE_EVENT};
use crate::dictation::audio;
use crate::tray;

/// Length of one part file (10 minutes, ~19 MB).
pub const PART_SECONDS: u64 = 600;
/// How often the header is brought up to date and the file synced.
const CHECKPOINT_EVERY: Duration = Duration::from_secs(5);
/// How often the free disk space is checked.
const DISK_EVERY: Duration = Duration::from_secs(5);
/// Below this the live status warns (`lowDisk`).
pub const WARN_FREE_BYTES: u64 = 500 * 1024 * 1024;
/// Below this the recording stops by itself.
const STOP_FREE_BYTES: u64 = 200 * 1024 * 1024;
/// The longest recording (8 hours).
pub const MAX_SECONDS: u64 = 8 * 60 * 60;
const TICK: Duration = Duration::from_millis(100);
const LIVE_EVERY: Duration = Duration::from_millis(200);

/// Shared with the commands.
#[derive(Default)]
pub struct Control {
    pub stop: Arc<AtomicBool>,
    pub paused: AtomicBool,
}

/// A source as the recorder holds it.
pub struct Input {
    pub kind: Kind,
    pub source: Source,
}

fn free_bytes(dir: &Path) -> Option<u64> {
    fs4::available_space(dir).ok()
}

/// Whether there is room to start (or keep) recording.
pub fn has_room(dir: &Path, needed: u64) -> bool {
    free_bytes(dir).is_none_or(|free| free >= needed)
}

struct Parts {
    dir: PathBuf,
    index: usize,
    writer: WavWriter,
}

impl Parts {
    fn open(dir: &Path) -> std::io::Result<Self> {
        let writer = WavWriter::create(&dir.join(storage::audio_name(1)))?;
        Ok(Self { dir: dir.to_owned(), index: 1, writer })
    }

    /// Writes `samples`, starting a new part at each part boundary.
    fn write(&mut self, mut samples: &[f32]) -> std::io::Result<()> {
        let part_samples = PART_SECONDS * u64::from(RATE);
        while !samples.is_empty() {
            let room = usize::try_from(part_samples - self.writer.samples()).unwrap_or(usize::MAX);
            let (now, rest) = samples.split_at(room.min(samples.len()));
            self.writer.write(now)?;
            samples = rest;
            if self.writer.samples() >= part_samples {
                self.index += 1;
                let next = WavWriter::create(&self.dir.join(storage::audio_name(self.index)))?;
                std::mem::replace(&mut self.writer, next).finish()?;
            }
        }
        Ok(())
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Takes `n` samples from every source and writes their mix; the samples
/// also feed the level meters.
fn write_mix(
    parts: &mut Parts,
    queues: &[Arc<Mutex<Shared>>],
    levels: &mut [Vec<f32>],
    n: usize,
) -> std::io::Result<u64> {
    if n == 0 {
        return Ok(0);
    }
    let taken: Vec<Vec<f32>> = queues
        .iter()
        .map(|shared| mixer::take(&mut lock(shared).queue, n, MAX_QUEUE_SAMPLES))
        .collect();
    for (meter, samples) in levels.iter_mut().zip(&taken) {
        meter.extend_from_slice(samples);
    }
    parts.write(&mixer::mix(&taken, n))?;
    Ok(n as u64)
}

/// Writes everything up to `recorded`, the cushion included, before a pause
/// or stop throws the queues away. Answers the samples written.
fn flush(
    parts: &mut Parts,
    queues: &[Arc<Mutex<Shared>>],
    levels: &mut [Vec<f32>],
    recorded: Duration,
    written: u64,
) -> std::io::Result<u64> {
    let clock = mixer::clock_samples(recorded).min(MAX_SECONDS * u64::from(RATE));
    write_mix(parts, queues, levels, mixer::tail(clock, written))
}

/// Opens the first part; called before the thread starts so a disk that
/// refuses the file fails the start.
pub fn first_part(dir: &Path) -> std::io::Result<PartsHandle> {
    Parts::open(dir).map(PartsHandle)
}

/// The first part, moved into the recording thread.
pub struct PartsHandle(Parts);

/// Records until `control.stop` is set or a limit is reached. Answers why
/// it stopped by itself, `None` when it was told to.
#[allow(clippy::needless_pass_by_value, clippy::too_many_lines)]
pub fn run(
    app: AppHandle,
    id: String,
    parts: PartsHandle,
    inputs: Vec<Input>,
    control: Arc<Control>,
    live: Arc<Mutex<Option<MeetingLive>>>,
) -> Option<StopReason> {
    let PartsHandle(mut parts) = parts;
    let dir = parts.dir.clone();
    let mut written: u64 = 0;
    let mut recorded = Duration::ZERO;
    let mut last_tick = Instant::now();
    let mut last_checkpoint = Instant::now();
    let mut last_disk = Instant::now();
    let mut last_live = Instant::now();
    let mut low_disk = !has_room(&dir, WARN_FREE_BYTES);
    let mut levels: Vec<Vec<f32>> = vec![Vec::new(); inputs.len()];
    let queues: Vec<Arc<Mutex<Shared>>> =
        inputs.iter().map(|input| input.source.shared.clone()).collect();
    let mut was_paused = false;
    let mut reason = None;

    while !control.stop.load(Ordering::SeqCst) {
        std::thread::sleep(TICK);
        let now = Instant::now();
        let paused = control.paused.load(Ordering::SeqCst);
        // The tick that sees the pause still writes what came before it.
        let tick = if paused && was_paused {
            Ok(0)
        } else {
            recorded = mixer::recorded_after(recorded, now - last_tick);
            if paused {
                flush(&mut parts, &queues, &mut levels, recorded, written)
            } else {
                let left = (MAX_SECONDS * u64::from(RATE)).saturating_sub(written);
                let due = mixer::due(mixer::clock_samples(recorded), written)
                    .min(usize::try_from(left).unwrap_or(usize::MAX));
                write_mix(&mut parts, &queues, &mut levels, due)
            }
        };
        match tick {
            Ok(samples) => written += samples,
            Err(error) => {
                log::warn!("a recording could not be written: {:?}", error.kind());
                reason = Some(StopReason::LowDisk);
                break;
            }
        }
        if paused {
            for queue in &queues {
                lock(queue).queue.clear();
            }
        }
        was_paused = paused;
        last_tick = now;

        if now - last_checkpoint >= CHECKPOINT_EVERY {
            last_checkpoint = now;
            if let Err(error) = parts.writer.checkpoint() {
                log::warn!("a recording could not be synced: {:?}", error.kind());
            }
        }
        if now - last_disk >= DISK_EVERY {
            last_disk = now;
            low_disk = !has_room(&dir, WARN_FREE_BYTES);
            if !has_room(&dir, STOP_FREE_BYTES) {
                reason = Some(StopReason::LowDisk);
                break;
            }
        }
        if written >= MAX_SECONDS * u64::from(RATE) {
            reason = Some(StopReason::MaxDuration);
            break;
        }
        if now - last_live >= LIVE_EVERY {
            last_live = now;
            let level_of = |kind: Kind| {
                inputs.iter().zip(&levels).find(|(input, _)| input.kind == kind).map(
                    |(_, meter)| {
                        if paused {
                            0.0
                        } else {
                            audio::level(meter)
                        }
                    },
                )
            };
            let status = MeetingLive {
                id: id.clone(),
                state: if paused { "paused" } else { "recording" },
                elapsed_seconds: written / u64::from(RATE),
                microphone_level: level_of(Kind::Microphone),
                system_level: level_of(Kind::System),
                device_lost: inputs.iter().any(|input| lock(&input.source.shared).lost),
                low_disk,
            };
            let _ = app.emit_to(tray::MAIN_WINDOW, LIVE_EVENT, &status);
            *lock(&live) = Some(status);
            for meter in &mut levels {
                meter.clear();
            }
        }
    }

    let end = mixer::recorded_after(recorded, last_tick.elapsed());
    control.stop.store(true, Ordering::SeqCst);
    // The sources first hand over what they still hold.
    for input in inputs {
        input.source.join();
    }
    if reason.is_none() && !was_paused {
        if let Err(error) = flush(&mut parts, &queues, &mut levels, end, written) {
            log::warn!("a recording's end could not be written: {:?}", error.kind());
        }
    }
    if let Err(error) = parts.writer.finish() {
        log::warn!("a recording's last part could not be closed: {:?}", error.kind());
    }
    *lock(&live) = None;
    let _ = app.emit_to(tray::MAIN_WINDOW, LIVE_EVENT, Option::<MeetingLive>::None);
    reason
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    #[test]
    fn a_stop_writes_what_the_cushion_held_back() {
        let temp = TempDir::new();
        let mut parts = Parts::open(temp.0.as_path()).unwrap_or_else(|_| unreachable!());
        let shared = Arc::new(Mutex::new(Shared::default()));
        lock(&shared).queue.extend(std::iter::repeat_n(0.5, 3200));
        let queues = [shared];
        let mut levels = vec![Vec::new()];
        // One second recorded, all but the last 200 ms written by the ticks.
        let written = u64::from(RATE) - mixer::CUSHION_SAMPLES;

        let flushed =
            flush(&mut parts, &queues, &mut levels, Duration::from_secs(1), written).unwrap_or(0);

        assert_eq!(flushed, mixer::CUSHION_SAMPLES);
        assert_eq!(parts.writer.samples(), mixer::CUSHION_SAMPLES);
        assert!(lock(&queues[0]).queue.is_empty());
    }
}
