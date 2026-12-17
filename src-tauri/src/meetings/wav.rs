//! The recording's files: 16 kHz mono 16-bit WAV, written as the audio
//! arrives. The header's sizes are rewritten every few seconds, so a file
//! cut off by a crash is still playable up to its last checkpoint, and
//! [`repair`] fixes the rest from the file's length.
//!
//! The recorder writes a plain 44-byte header, so a sample's place in a
//! part is always `44 + 2 × index`; [`Timeline`] reads across the parts as
//! one recording.

use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// The recording's sample rate.
pub const RATE: u32 = 16_000;
/// Bytes per sample (mono, 16 bit).
const SAMPLE_BYTES: u64 = 2;
/// The header [`header`] writes.
pub const HEADER_BYTES: u64 = 44;

/// A WAV header for `data_bytes` of 16 kHz mono 16-bit PCM. Sizes beyond
/// what the format holds are capped (a part is far smaller).
pub fn header(data_bytes: u64) -> [u8; 44] {
    let data = u32::try_from(data_bytes).unwrap_or(u32::MAX - 36);
    let mut out = [0_u8; 44];
    out[0..4].copy_from_slice(b"RIFF");
    out[4..8].copy_from_slice(&data.saturating_add(36).to_le_bytes());
    out[8..12].copy_from_slice(b"WAVE");
    out[12..16].copy_from_slice(b"fmt ");
    out[16..20].copy_from_slice(&16_u32.to_le_bytes());
    out[20..22].copy_from_slice(&1_u16.to_le_bytes());
    out[22..24].copy_from_slice(&1_u16.to_le_bytes());
    out[24..28].copy_from_slice(&RATE.to_le_bytes());
    out[28..32].copy_from_slice(&(RATE * 2).to_le_bytes());
    out[32..34].copy_from_slice(&2_u16.to_le_bytes());
    out[34..36].copy_from_slice(&16_u16.to_le_bytes());
    out[36..40].copy_from_slice(b"data");
    out[40..44].copy_from_slice(&data.to_le_bytes());
    out
}

/// One sample as 16-bit PCM.
#[allow(clippy::cast_possible_truncation)]
fn to_i16(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * 32_767.0).round() as i16
}

/// A whole WAV file in memory from 16-bit samples (one part to upload).
pub fn encode(samples: &[i16]) -> Vec<u8> {
    let data = samples.len() as u64 * SAMPLE_BYTES;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(&header(data));
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

/// Samples in a part file of `file_len` bytes.
pub fn samples_in(file_len: u64) -> u64 {
    file_len.saturating_sub(HEADER_BYTES) / SAMPLE_BYTES
}

/// A part being recorded.
pub struct WavWriter {
    file: BufWriter<File>,
    data_bytes: u64,
}

impl WavWriter {
    /// Creates a new part; never replaces an existing file.
    pub fn create(path: &Path) -> io::Result<Self> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        let mut file = BufWriter::with_capacity(64 * 1024, file);
        file.write_all(&header(0))?;
        Ok(Self { file, data_bytes: 0 })
    }

    pub fn write(&mut self, samples: &[f32]) -> io::Result<()> {
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        for sample in samples {
            bytes.extend_from_slice(&to_i16(*sample).to_le_bytes());
        }
        self.file.write_all(&bytes)?;
        self.data_bytes += bytes.len() as u64;
        Ok(())
    }

    /// Samples written to this part.
    pub fn samples(&self) -> u64 {
        self.data_bytes / SAMPLE_BYTES
    }

    /// Writes the buffered audio and the current sizes, and asks the disk to keep them.
    pub fn checkpoint(&mut self) -> io::Result<()> {
        self.file.flush()?;
        let data_bytes = self.data_bytes;
        let file = self.file.get_mut();
        let head = header(data_bytes);
        file.seek(SeekFrom::Start(4))?;
        file.write_all(&head[4..8])?;
        file.seek(SeekFrom::Start(40))?;
        file.write_all(&head[40..44])?;
        file.seek(SeekFrom::End(0))?;
        file.sync_data()
    }

    pub fn finish(mut self) -> io::Result<()> {
        self.checkpoint()
    }
}

/// Fixes a part's header after a crash: the sizes follow the file's length
/// (an odd trailing byte is cut off). Answers the samples in the part.
pub fn repair(path: &Path) -> io::Result<u64> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let len = file.metadata()?.len();
    if len < HEADER_BYTES {
        file.set_len(0)?;
        file.write_all(&header(0))?;
        file.sync_data()?;
        return Ok(0);
    }
    let data = (len - HEADER_BYTES) / SAMPLE_BYTES * SAMPLE_BYTES;
    if HEADER_BYTES + data != len {
        file.set_len(HEADER_BYTES + data)?;
    }
    file.seek(SeekFrom::Start(0))?;
    file.write_all(&header(data))?;
    file.sync_data()?;
    Ok(data / SAMPLE_BYTES)
}

/// The recording's parts read as one stream of samples.
pub struct Timeline {
    parts: Vec<(PathBuf, u64)>,
}

impl Timeline {
    /// The parts in order; their lengths are read now.
    pub fn open(paths: Vec<PathBuf>) -> io::Result<Self> {
        let mut parts = Vec::with_capacity(paths.len());
        for path in paths {
            let len = std::fs::metadata(&path)?.len();
            parts.push((path, samples_in(len)));
        }
        Ok(Self { parts })
    }

    pub fn total(&self) -> u64 {
        self.parts.iter().map(|(_, samples)| samples).sum()
    }

    /// The samples in `start..end` (clamped to the recording).
    pub fn read(&self, start: u64, end: u64) -> io::Result<Vec<i16>> {
        let end = end.min(self.total());
        let mut out = Vec::with_capacity(usize::try_from(end.saturating_sub(start)).unwrap_or(0));
        let mut offset = 0_u64;
        for (path, samples) in &self.parts {
            let part = offset..offset + samples;
            offset += samples;
            let from = start.max(part.start);
            let to = end.min(part.end);
            if from >= to {
                continue;
            }
            let mut file = File::open(path)?;
            file.seek(SeekFrom::Start(HEADER_BYTES + (from - part.start) * SAMPLE_BYTES))?;
            let mut bytes = vec![0_u8; usize::try_from((to - from) * SAMPLE_BYTES).unwrap_or(0)];
            file.read_exact(&mut bytes)?;
            out.extend(bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
        }
        Ok(out)
    }

    /// Writes every part as one WAV file, streaming.
    pub fn write_wav(&self, out: &mut impl Write) -> io::Result<()> {
        out.write_all(&header(self.total() * SAMPLE_BYTES))?;
        for (path, samples) in &self.parts {
            let mut file = File::open(path)?;
            file.seek(SeekFrom::Start(HEADER_BYTES))?;
            let copied = io::copy(&mut file.take(samples * SAMPLE_BYTES), out)?;
            if copied != samples * SAMPLE_BYTES {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "a part shrank"));
            }
        }
        out.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    fn le32(bytes: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
    }

    #[test]
    fn the_header_names_the_format_and_sizes() {
        let head = header(32_000);
        assert_eq!(&head[0..4], b"RIFF");
        assert_eq!(le32(&head, 4), 32_036);
        assert_eq!(le32(&head, 24), 16_000);
        assert_eq!(le32(&head, 40), 32_000);
    }

    #[test]
    fn a_checkpoint_keeps_the_file_playable() {
        let dir = TempDir::new();
        let path = dir.0.as_path().join("audio-0001.wav");
        let mut writer = WavWriter::create(&path).unwrap_or_else(|_| unreachable!());
        writer.write(&[0.5; 100]).unwrap_or_else(|_| unreachable!());
        writer.checkpoint().unwrap_or_else(|_| unreachable!());
        let bytes = std::fs::read(&path).unwrap_or_default();
        assert_eq!(bytes.len(), 44 + 200);
        assert_eq!(le32(&bytes, 40), 200);
        assert_eq!(writer.samples(), 100);
        assert!(WavWriter::create(&path).is_err(), "never replaces a part");
    }

    #[test]
    fn repair_follows_the_files_length() {
        let dir = TempDir::new();
        let path = dir.0.as_path().join("audio-0001.wav");
        let mut bytes = header(0).to_vec();
        bytes.extend_from_slice(&[1_u8; 301]);
        std::fs::write(&path, &bytes).unwrap_or_default();
        assert_eq!(repair(&path).ok(), Some(150));
        let fixed = std::fs::read(&path).unwrap_or_default();
        assert_eq!(fixed.len(), 44 + 300);
        assert_eq!(le32(&fixed, 40), 300);
        assert_eq!(le32(&fixed, 4), 336);

        std::fs::write(&path, [1_u8; 10]).unwrap_or_default();
        assert_eq!(repair(&path).ok(), Some(0));
        assert_eq!(std::fs::read(&path).unwrap_or_default().len(), 44);
    }

    #[test]
    fn the_timeline_reads_across_parts_and_writes_one_file() {
        let dir = TempDir::new();
        let mut paths = Vec::new();
        for (index, samples) in [[1_i16, 2, 3], [4, 5, 6]].iter().enumerate() {
            let path = dir.0.as_path().join(format!("audio-{index}.wav"));
            std::fs::write(&path, encode(samples)).unwrap_or_default();
            paths.push(path);
        }
        let timeline = Timeline::open(paths).unwrap_or_else(|_| unreachable!());
        assert_eq!(timeline.total(), 6);
        assert_eq!(timeline.read(2, 5).unwrap_or_default(), vec![3, 4, 5]);
        assert_eq!(timeline.read(4, 99).unwrap_or_default(), vec![5, 6]);
        let mut out = Vec::new();
        timeline.write_wav(&mut out).unwrap_or_else(|_| unreachable!());
        assert_eq!(out, encode(&[1, 2, 3, 4, 5, 6]));
    }
}
