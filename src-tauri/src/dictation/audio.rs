//! Pure audio helpers: mono downmix, the level meter, volume normalization,
//! a simple energy-based speech detector, chunk planning for long
//! recordings and WAV encoding for the server fallback.
//!
//! Audio lives in memory only; nothing here writes it anywhere.

use std::ops::Range;

/// The rate the speech models expect.
pub const MODEL_RATE: u32 = 16_000;
/// Recordings longer than this are split at pauses: single decodes of about
/// a minute drop sentences (spike, docs/architecture.md#dictation).
pub const MAX_CHUNK_SECONDS: f32 = 20.0;
/// Silence kept around speech when cutting, so words are not clipped.
const PAD_SECONDS: f32 = 0.15;

/// Averages interleaved frames into one channel.
pub fn downmix(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    #[allow(clippy::cast_precision_loss)]
    let scale = 1.0 / channels as f32;
    interleaved.chunks_exact(channels).map(|frame| frame.iter().sum::<f32>() * scale).collect()
}

/// Converts 16-bit samples to `-1.0..1.0`.
pub fn i16_to_f32(samples: &[i16]) -> Vec<f32> {
    samples.iter().map(|s| f32::from(*s) / 32_768.0).collect()
}

/// Converts unsigned 16-bit samples (centered at 32768) to `-1.0..1.0`.
pub fn u16_to_f32(samples: &[u16]) -> Vec<f32> {
    samples.iter().map(|s| (f32::from(*s) - 32_768.0) / 32_768.0).collect()
}

fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    #[allow(clippy::cast_precision_loss)]
    let mean = samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32;
    mean.sqrt()
}

/// The meter value for the overlay: RMS on a dB scale, −60 dBFS → 0, 0 dBFS → 1.
pub fn level(samples: &[f32]) -> f32 {
    let value = rms(samples);
    if value <= 1e-6 {
        return 0.0;
    }
    let db = 20.0 * value.log10();
    ((db + 60.0) / 60.0).clamp(0.0, 1.0)
}

/// Brings a segment to a steady loudness: RMS towards −20 dBFS, the gain
/// capped at 20× (26 dB) and the peak kept below 0.95. Near-silence stays
/// as it is, so noise is not blown up.
pub fn normalize(samples: &[f32]) -> Vec<f32> {
    const TARGET_RMS: f32 = 0.1;
    const MAX_GAIN: f32 = 20.0;
    const MAX_PEAK: f32 = 0.95;
    let peak = samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
    let current = rms(samples);
    if peak < 1e-4 || current < 1e-5 {
        return samples.to_vec();
    }
    let gain = (TARGET_RMS / current).min(MAX_GAIN).min(MAX_PEAK / peak);
    samples.iter().map(|s| s * gain).collect()
}

/// Finds the spans that hold speech (sample ranges, sorted, not overlapping).
pub trait SpeechDetector {
    fn speech_spans(&mut self, samples: &[f32], sample_rate: u32) -> Vec<Range<usize>>;
}

/// A fallback detector by frame energy, for when the silero VAD model is
/// missing (and for tests): a 30 ms frame is speech when it is clearly
/// louder than the quietest frames (and at least half as loud as the
/// loudest, so steady speech without pauses counts); gaps under 300 ms do
/// not split.
#[derive(Debug, Default)]
pub struct EnergyDetector;

impl SpeechDetector for EnergyDetector {
    fn speech_spans(&mut self, samples: &[f32], sample_rate: u32) -> Vec<Range<usize>> {
        let frame = (sample_rate as usize * 30 / 1000).max(1);
        let energies: Vec<f32> = samples.chunks(frame).map(rms).collect();
        if energies.is_empty() {
            return Vec::new();
        }
        let mut sorted = energies.clone();
        sorted.sort_by(f32::total_cmp);
        let floor = sorted[sorted.len() / 10];
        let loudest = sorted[sorted.len() - 1];
        let threshold = (floor * 4.0).min(loudest * 0.5).max(loudest * 0.05).max(0.003);
        let max_gap = (sample_rate as usize * 300 / 1000) / frame;

        let mut spans: Vec<Range<usize>> = Vec::new();
        for (index, energy) in energies.iter().enumerate() {
            if *energy < threshold {
                continue;
            }
            let start = index * frame;
            let end = ((index + 1) * frame).min(samples.len());
            match spans.last_mut() {
                Some(last) if start.saturating_sub(last.end) <= max_gap * frame => last.end = end,
                _ => spans.push(start..end),
            }
        }
        spans
    }
}

/// Splits a recording into chunks of at most `max_len` samples, cutting in
/// the middle of pauses between speech spans. A single span longer than
/// `max_len` is cut hard. A recording that fits is one chunk; one without
/// speech is none.
#[allow(clippy::single_range_in_vec_init)]
pub fn plan_chunks(
    spans: &[Range<usize>],
    total: usize,
    max_len: usize,
    pad: usize,
) -> Vec<Range<usize>> {
    if spans.is_empty() || total == 0 || max_len == 0 {
        return Vec::new();
    }
    let first = spans[0].start.saturating_sub(pad);
    let last = spans[spans.len() - 1].end.saturating_add(pad).min(total);
    if last - first <= max_len {
        return vec![first..last];
    }
    let mut chunks = Vec::new();
    let mut start = first;
    let mut end = first;
    for (index, span) in spans.iter().enumerate() {
        let span_end = span.end.saturating_add(pad).min(total);
        if span_end - start <= max_len {
            end = span_end;
            continue;
        }
        if end > start {
            // Cut in the middle of the pause before this span.
            let previous_end = spans[index - 1].end;
            let cut = usize::midpoint(previous_end, span.start);
            chunks.push(start..cut);
            start = cut;
        }
        // The span itself may still be too long: cut it hard.
        while span_end - start > max_len {
            chunks.push(start..start + max_len);
            start += max_len;
        }
        end = span_end;
    }
    if end > start {
        chunks.push(start..end);
    }
    chunks.retain(|chunk| !chunk.is_empty());
    chunks
}

/// [`plan_chunks`] with the app's limits for 16 kHz audio.
pub fn plan_model_chunks(spans: &[Range<usize>], total: usize) -> Vec<Range<usize>> {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
    let (max_len, pad) = (
        (MAX_CHUNK_SECONDS * MODEL_RATE as f32) as usize,
        (PAD_SECONDS * MODEL_RATE as f32) as usize,
    );
    plan_chunks(spans, total, max_len, pad)
}

/// 16-bit PCM mono WAV, for the server fallback's upload.
pub fn encode_wav(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_len = u32::try_from(samples.len() * 2).unwrap_or(u32::MAX - 36);
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1_u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2_u16.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
        #[allow(clippy::cast_possible_truncation)]
        let value = (sample.clamp(-1.0, 1.0) * 32_767.0) as i16;
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// `seconds` of a 220 Hz tone at `amplitude`, 16 kHz.
    pub fn tone(seconds: f32, amplitude: f32) -> Vec<f32> {
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            clippy::cast_precision_loss
        )]
        let n = (seconds * MODEL_RATE as f32) as usize;
        #[allow(clippy::cast_precision_loss)]
        (0..n)
            .map(|i| {
                amplitude * (i as f32 * 220.0 * std::f32::consts::TAU / MODEL_RATE as f32).sin()
            })
            .collect()
    }

    pub fn silence(seconds: f32) -> Vec<f32> {
        tone(seconds, 0.0)
    }

    const SEC: usize = MODEL_RATE as usize;

    #[test]
    fn downmix_averages_channels() {
        assert_eq!(downmix(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(downmix(&[0.25, 0.5], 1), vec![0.25, 0.5]);
        assert_eq!(i16_to_f32(&[0, -32768]), vec![0.0, -1.0]);
        assert_eq!(u16_to_f32(&[32768]), vec![0.0]);
    }

    #[test]
    fn level_maps_decibels_to_the_meter() {
        assert!(level(&silence(0.1)) < f32::EPSILON);
        let loud = level(&tone(0.1, 0.9));
        let quiet = level(&tone(0.1, 0.01));
        assert!(loud > 0.9 && loud <= 1.0, "{loud}");
        assert!(quiet > 0.0 && quiet < loud, "{quiet}");
    }

    #[test]
    fn normalize_lifts_quiet_speech_within_limits() {
        let quiet = tone(1.0, 0.02);
        let lifted = normalize(&quiet);
        let peak = lifted.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
        assert!((rms(&lifted) - 0.1).abs() < 0.01, "towards −20 dBFS");
        assert!(peak <= 0.95);
        // The gain is capped: a whisper does not become a shout.
        let whisper = normalize(&tone(1.0, 0.001));
        assert!(rms(&whisper) <= 0.001 * 20.0);
        // Near-silence is left alone; loud audio is not clipped.
        assert_eq!(normalize(&silence(0.5)), silence(0.5));
        let loud = normalize(&tone(1.0, 1.0));
        assert!(loud.iter().all(|s| s.abs() <= 0.95 + f32::EPSILON));
    }

    #[test]
    fn the_energy_detector_finds_speech_between_pauses() {
        let mut signal = silence(1.0);
        signal.extend(tone(2.0, 0.3));
        signal.extend(silence(1.0));
        signal.extend(tone(1.0, 0.3));
        let spans = EnergyDetector.speech_spans(&signal, MODEL_RATE);
        assert_eq!(spans.len(), 2, "{spans:?}");
        let close = |a: usize, b: usize| a.abs_diff(b) <= SEC / 20;
        assert!(close(spans[0].start, SEC) && close(spans[0].end, 3 * SEC), "{spans:?}");
        assert!(close(spans[1].start, 4 * SEC) && close(spans[1].end, 5 * SEC), "{spans:?}");
        assert!(EnergyDetector.speech_spans(&[], MODEL_RATE).is_empty());
    }

    #[test]
    fn a_short_recording_is_one_chunk_without_the_silence_around_it() {
        let chunks = plan_chunks(&[SEC..2 * SEC, 3 * SEC..4 * SEC], 6 * SEC, 20 * SEC, 100);
        assert_eq!(chunks, vec![SEC - 100..4 * SEC + 100]);
        assert!(
            plan_chunks(&[], 6 * SEC, 20 * SEC, 100).is_empty(),
            "no speech, nothing to recognize"
        );
    }

    #[test]
    fn a_long_recording_is_cut_in_pauses() {
        // Speech 0–15 s, 16–30 s, 31–40 s: cuts at 15.5 s and 30.5 s.
        let spans = [0..15 * SEC, 16 * SEC..30 * SEC, 31 * SEC..40 * SEC];
        let chunks = plan_chunks(&spans, 41 * SEC, 20 * SEC, 0);
        assert_eq!(
            chunks,
            vec![0..31 * SEC / 2, 31 * SEC / 2..61 * SEC / 2, 61 * SEC / 2..40 * SEC]
        );
        assert!(chunks.iter().all(|c| c.len() <= 20 * SEC));
        // Every speech sample lands in exactly one chunk.
        for span in &spans {
            for sample in [span.start, span.end - 1] {
                assert_eq!(chunks.iter().filter(|c| c.contains(&sample)).count(), 1);
            }
        }
    }

    #[test]
    #[allow(clippy::single_range_in_vec_init)]
    fn a_span_without_pauses_is_cut_hard() {
        let chunks = plan_chunks(&[0..50 * SEC], 50 * SEC, 20 * SEC, 0);
        assert_eq!(chunks, vec![0..20 * SEC, 20 * SEC..40 * SEC, 40 * SEC..50 * SEC]);
    }

    #[test]
    fn detector_and_planner_split_a_synthetic_long_dictation() {
        let mut signal = Vec::new();
        for _ in 0..5 {
            signal.extend(tone(9.0, 0.3));
            signal.extend(silence(0.8));
        }
        let spans = EnergyDetector.speech_spans(&signal, MODEL_RATE);
        let chunks = plan_model_chunks(&spans, signal.len());
        assert!(chunks.len() >= 3, "{chunks:?}");
        assert!(chunks.iter().all(|c| c.len() <= 20 * SEC));
    }

    #[test]
    fn wav_has_a_valid_header() {
        let wav = encode_wav(&[0.0, 1.0, -1.0], 16_000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]), 16_000);
        assert_eq!(u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]), 6);
        assert_eq!(wav.len(), 44 + 6);
        assert_eq!(i16::from_le_bytes([wav[46], wav[47]]), 32_767);
    }
}
