//! Mixing the sources by the wall clock.
//!
//! The sources do not deliver at the same pace: a microphone sends steadily,
//! the PC's sound (WASAPI loopback) sends nothing while nothing plays, and
//! two devices' clocks drift apart. So the recorder writes by the wall
//! clock: every tick it writes what time says is due (minus a small
//! cushion), takes that many samples from each source's queue, pads a
//! source that has fewer with silence and trims a queue that ran ahead.

use std::collections::VecDeque;
use std::time::Duration;

use super::wav::RATE;

/// How far the recording trails the clock, so a source's late buffer still lands in time.
pub const CUSHION_SAMPLES: u64 = RATE as u64 / 5;
/// The most a source may run ahead before its oldest samples are dropped (2 s).
pub const MAX_QUEUE_SAMPLES: usize = 2 * RATE as usize;

/// The most one tick adds to the recorded time; the queues hold no more. A
/// longer gap means the PC slept, and sleep counts like a pause.
pub const MAX_TICK_GAP: Duration = Duration::from_secs(2);

/// The recorded time after a tick that came `gap` after the last one.
pub fn recorded_after(recorded: Duration, gap: Duration) -> Duration {
    recorded + gap.min(MAX_TICK_GAP)
}

/// The recorded time in samples.
pub fn clock_samples(recorded: Duration) -> u64 {
    u64::try_from(recorded.as_millis()).unwrap_or(u64::MAX).saturating_mul(u64::from(RATE)) / 1000
}

/// Samples still missing when the recording stops or pauses: everything the
/// clock says, without the cushion.
pub fn tail(clock_samples: u64, written: u64) -> usize {
    usize::try_from(clock_samples.saturating_sub(written)).unwrap_or(0)
}

/// Samples due now: the clock minus the cushion minus what was written.
pub fn due(clock_samples: u64, written: u64) -> usize {
    usize::try_from(clock_samples.saturating_sub(CUSHION_SAMPLES).saturating_sub(written))
        .unwrap_or(0)
}

/// Takes `n` samples from a source's queue: a queue past `max_queue` loses
/// its oldest samples first; a short one is padded with silence.
pub fn take(queue: &mut VecDeque<f32>, n: usize, max_queue: usize) -> Vec<f32> {
    if queue.len() > max_queue {
        let excess = queue.len() - max_queue;
        queue.drain(..excess);
    }
    let mut out: Vec<f32> = queue.drain(..n.min(queue.len())).collect();
    out.resize(n, 0.0);
    out
}

/// Above this the sum is bent softly towards 1 instead of clipping hard.
const KNEE: f32 = 0.8;

fn limit(sample: f32) -> f32 {
    let size = sample.abs();
    if size <= KNEE {
        return sample;
    }
    let bent = KNEE + (1.0 - KNEE) * ((size - KNEE) / (1.0 - KNEE)).tanh();
    bent.copysign(sample)
}

/// Sums the sources sample by sample, softly limited to `-1.0..=1.0`.
pub fn mix(sources: &[Vec<f32>], n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| limit(sources.iter().map(|source| source.get(i).copied().unwrap_or(0.0)).sum()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_what_the_clock_says_minus_the_cushion() {
        assert_eq!(due(0, 0), 0);
        assert_eq!(due(CUSHION_SAMPLES + 1600, 0), 1600);
        assert_eq!(due(CUSHION_SAMPLES + 1600, 1000), 600);
        assert_eq!(due(100, 5000), 0);
    }

    #[test]
    fn a_sleeping_pc_counts_like_a_pause() {
        let before = Duration::from_secs(60);
        let after = recorded_after(before, Duration::from_secs(3600));
        assert_eq!(after, before + MAX_TICK_GAP);
        assert_eq!(
            recorded_after(before, Duration::from_millis(100)),
            Duration::from_millis(60_100)
        );
        // What the first tick after waking writes stays a few seconds.
        assert!(due(clock_samples(after), clock_samples(before)) <= MAX_QUEUE_SAMPLES);
    }

    #[test]
    fn a_short_source_is_padded_with_silence() {
        let mut queue: VecDeque<f32> = [0.5, 0.5].into_iter().collect();
        assert_eq!(take(&mut queue, 4, MAX_QUEUE_SAMPLES), vec![0.5, 0.5, 0.0, 0.0]);
        assert!(queue.is_empty());
        assert_eq!(take(&mut queue, 2, MAX_QUEUE_SAMPLES), vec![0.0, 0.0]);
    }

    #[test]
    fn a_source_that_ran_ahead_loses_its_oldest_samples() {
        let mut queue: VecDeque<f32> = (0_u8..10).map(f32::from).collect();
        assert_eq!(take(&mut queue, 2, 6), vec![4.0, 5.0]);
        assert_eq!(queue.len(), 4);
    }

    #[test]
    fn the_mix_sums_and_never_leaves_the_range() {
        let mixed = mix(&[vec![0.25, 0.9, -0.9], vec![0.25, 0.9, -0.9]], 3);
        assert!((mixed[0] - 0.5).abs() < 1e-6);
        assert!(mixed[1] > 0.8 && mixed[1] <= 1.0);
        assert!(mixed[2] < -0.8 && mixed[2] >= -1.0);
        assert_eq!(mix(&[vec![0.1]], 2), vec![0.1, 0.0]);
    }
}
