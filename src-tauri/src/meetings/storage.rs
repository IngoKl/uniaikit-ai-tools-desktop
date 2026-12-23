//! Where recordings live and what is kept about them.
//!
//! `<local data>/<instance key>/meetings/<account key>/<id>/`:
//!
//! - `meeting.json`: [`MeetingFile`] (title, state, sources, the
//!   transcription's plan and progress, the analyses), written atomically;
//! - `audio-0001.wav`, `audio-0002.wav`, …: the audio, a part per ten minutes;
//! - `transcript/piece-0001.md`, …: each transcribed part as it arrives;
//! - `transcript.md`: the whole transcript (joined, or the person's edit);
//! - `analyses/<id>.md`: analysis results;
//! - `recording.meeting.json`: the recording in the platform's meeting
//!   format (`document.rs`), kept current with the above.
//!
//! Every id from the web view passes [`valid_id`] before it names a folder.
//! Unlike the local store, nothing here is wiped on sign-out (docs/architecture.md#meeting-recorder).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};

use super::wav;

pub const MEETING_FILE: &str = "meeting.json";
pub const TRANSCRIPT_FILE: &str = "transcript.md";
pub const TRANSCRIPT_DIR: &str = "transcript";
pub const ANALYSES_DIR: &str = "analyses";
/// Longest title kept.
pub const MAX_TITLE_CHARS: usize = 200;
const MAX_ID_CHARS: usize = 64;
const FORMAT_VERSION: u32 = 1;
/// How long a recording's audio is kept (the same 30 days as the earlier
/// versions of replaced files, `folders::KEEP_VERSIONS`). The transcript,
/// the analyses and the title stay until the person deletes the recording.
pub const KEEP_AUDIO: Duration = Duration::from_secs(30 * 24 * 3600);

/// Whether `id` may name a recording or an analysis: `^[A-Za-z0-9_-]{1,64}$`.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_CHARS
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A new random id (16 URL-safe characters).
pub fn new_id() -> String {
    let mut bytes = [0_u8; 12];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// A title as kept: control characters become spaces, whitespace is
/// collapsed, at most [`MAX_TITLE_CHARS`]. May be empty (the UI then names
/// the recording after its start time).
pub fn clean_title(title: &str) -> String {
    let spaced: String = title.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    spaced.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_TITLE_CHARS).collect()
}

pub fn audio_name(index: usize) -> String {
    format!("audio-{index:04}.wav")
}

pub fn piece_name(index: usize) -> String {
    format!("piece-{:04}.md", index + 1)
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Recording,
    Paused,
    Saved,
    Interrupted,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Recording => "recording",
            Self::Paused => "paused",
            Self::Saved => "saved",
            Self::Interrupted => "interrupted",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptStatus {
    #[default]
    None,
    Running,
    Partial,
    Done,
    Failed,
}

impl TranscriptStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Running => "running",
            Self::Partial => "partial",
            Self::Done => "done",
            Self::Failed => "failed",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Sources {
    pub microphone: bool,
    pub system: bool,
}

/// One part of the recording to transcribe: samples `start..end`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Piece {
    pub start: u64,
    pub end: u64,
    pub done: bool,
}

/// How the recording was cut for transcription; kept so a resumed
/// transcription sends the same parts.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub max_samples: u64,
    pub total_samples: u64,
    pub pieces: Vec<Piece>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptFile {
    #[serde(default)]
    pub status: TranscriptStatus,
    #[serde(default)]
    pub plan: Option<Plan>,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub error_detail: Option<String>,
    #[serde(default)]
    pub edited: bool,
    /// How the transcript came about: `platform`, `local` or `manual`.
    #[serde(default)]
    pub engine: Option<String>,
    /// The platform's transcription tool, when it was `platform`.
    #[serde(default)]
    pub tool_id: Option<String>,
}

/// Whether and how the recording is shared with the platform. Once
/// shared, the platform copy leads.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    #[serde(default)]
    pub shared: bool,
    /// The meeting's id on the platform (`MeetingDocument.header.id`).
    #[serde(default)]
    pub uuid: Option<String>,
    /// The platform's revision at the last sync; `None` before the first.
    #[serde(default)]
    pub revision: Option<u64>,
    /// `document::content_hash` at the last sync.
    #[serde(default)]
    pub synced: Option<String>,
}

/// An analysis result kept with a recording (also its wire shape, `SavedAnalysis`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedAnalysis {
    pub id: String,
    pub tool_id: String,
    pub tool_name: String,
    pub run_id: Option<String>,
    pub created_at_ms: u64,
}

/// `meeting.json`.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingFile {
    pub version: u32,
    pub id: String,
    pub title: String,
    pub created_at_ms: u64,
    pub sources: Sources,
    pub state: State,
    #[serde(default)]
    pub transcript: TranscriptFile,
    /// Newest first.
    #[serde(default)]
    pub analyses: Vec<SavedAnalysis>,
    #[serde(default)]
    pub share: Share,
    /// Samples of audio the age sweep ([`sweep_audio`]) deleted, so the
    /// recording keeps its length; `None` while its audio is whole.
    #[serde(default)]
    pub audio_removed_samples: Option<u64>,
}

impl MeetingFile {
    pub fn new(id: String, title: String, created_at_ms: u64, sources: Sources) -> Self {
        Self {
            version: FORMAT_VERSION,
            id,
            title,
            created_at_ms,
            sources,
            state: State::Recording,
            transcript: TranscriptFile::default(),
            analyses: Vec::new(),
            share: Share::default(),
            audio_removed_samples: None,
        }
    }
}

/// Writes `bytes` to `path` through a temporary file and a rename.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, bytes)?;
    fs::rename(&temporary, path).inspect_err(|_| {
        let _ = fs::remove_file(&temporary);
    })
}

pub fn read_meeting(dir: &Path) -> io::Result<MeetingFile> {
    let bytes = fs::read(dir.join(MEETING_FILE))?;
    serde_json::from_slice(&bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

pub fn write_meeting(dir: &Path, meeting: &MeetingFile) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(meeting)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    write_atomic(&dir.join(MEETING_FILE), &bytes)
}

/// The recording's audio parts, in order.
pub fn audio_parts(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut parts: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name().and_then(|n| n.to_str()).is_some_and(|name| {
                name.len() == 14
                    && name.starts_with("audio-")
                    && name.get(10..) == Some(".wav")
                    && name[6..10].bytes().all(|b| b.is_ascii_digit())
            })
        })
        .collect();
    parts.sort();
    parts
}

/// Bytes on disk and samples of the recording's audio.
pub fn audio_size(dir: &Path) -> (u64, u64) {
    audio_parts(dir).iter().fold((0, 0), |(bytes, samples), path| {
        let len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        (bytes + len, samples + wav::samples_in(len))
    })
}

/// Fixes the headers of every part (after a crash).
pub fn repair_audio(dir: &Path) {
    for part in audio_parts(dir) {
        if let Err(error) = wav::repair(&part) {
            log::warn!("a recording's part could not be repaired: {:?}", error.kind());
        }
    }
}

/// Deletes the audio of every recording older than `max_age` under `base`
/// (`<instance>/meetings`, one folder per account) and notes the length it
/// had. A recording that `busy` names (the one being made, or one being
/// transcribed, which reads its parts) keeps its audio; one left
/// `recording` or `paused` by a crash does not. The transcript, analyses
/// and title of any stay. Best effort: a part that cannot be deleted is
/// tried again at the next sweep.
pub fn sweep_audio(base: &Path, max_age: Duration, now_ms: u64, busy: &dyn Fn(&str) -> bool) {
    let Ok(accounts) = fs::read_dir(base) else { return };
    let limit = u64::try_from(max_age.as_millis()).unwrap_or(u64::MAX);
    for account in accounts.filter_map(Result::ok).map(|entry| entry.path()) {
        for dir in meeting_dirs(&account) {
            let Ok(mut meeting) = read_meeting(&dir) else { continue };
            if busy(&meeting.id) || now_ms.saturating_sub(meeting.created_at_ms) <= limit {
                continue;
            }
            let (_, samples) = audio_size(&dir);
            let mut all_gone = true;
            for part in audio_parts(&dir) {
                all_gone &= fs::remove_file(part).is_ok();
            }
            if samples > 0 && all_gone {
                meeting.audio_removed_samples =
                    Some(meeting.audio_removed_samples.unwrap_or(0) + samples);
                if write_meeting(&dir, &meeting).is_err() {
                    log::warn!("a swept recording's length could not be noted");
                }
            }
        }
    }
}

/// Deletes a recording for good: its folder with the audio parts, the
/// transcript and its pieces, the analyses and the meeting document. Not
/// the Recycle Bin: nothing of the recording stays recoverable there. A
/// folder that is already gone counts as deleted.
pub fn delete_recording(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// The recordings' folders under an account's root (those with a `meeting.json`).
pub fn meeting_dirs(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name().and_then(|n| n.to_str()).is_some_and(valid_id)
                && path.join(MEETING_FILE).is_file()
        })
        .collect()
}

/// The transcript text, `None` when there is none.
pub fn read_transcript(dir: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(dir.join(TRANSCRIPT_FILE)) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// The transcript so far: the whole one, or the parts done until now.
pub fn current_transcript(dir: &Path, meeting: &MeetingFile) -> io::Result<Option<String>> {
    if let Some(text) = read_transcript(dir)? {
        return Ok(Some(text));
    }
    let Some(plan) = &meeting.transcript.plan else { return Ok(None) };
    let pieces = read_pieces(dir, plan)?;
    if pieces.is_empty() {
        return Ok(None);
    }
    Ok(Some(join_pieces(&pieces)))
}

/// The texts of the parts done, in order.
pub fn read_pieces(dir: &Path, plan: &Plan) -> io::Result<Vec<String>> {
    let mut texts = Vec::new();
    for (index, piece) in plan.pieces.iter().enumerate() {
        if piece.done {
            texts.push(fs::read_to_string(dir.join(TRANSCRIPT_DIR).join(piece_name(index)))?);
        }
    }
    Ok(texts)
}

/// The parts' texts joined to one transcript: trimmed, empty ones left out,
/// a blank line between.
pub fn join_pieces(pieces: &[String]) -> String {
    pieces.iter().map(|p| p.trim()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folders::tests::TempDir;

    #[test]
    fn ids_are_plain() {
        assert!(valid_id("abc-DEF_123"));
        assert!(valid_id(&new_id()));
        for bad in ["", "..", "a/b", "a\\b", "a.b", "ä", &"x".repeat(65)] {
            assert!(!valid_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn titles_are_cleaned_and_may_be_empty() {
        assert_eq!(clean_title("  Team\n  Meeting\t "), "Team Meeting");
        assert_eq!(clean_title(""), "");
        assert_eq!(clean_title(&"a".repeat(300)).chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn the_transcript_joins_parts_with_blank_lines() {
        let pieces = vec!["  Erster Teil. \n".into(), "   ".into(), "Zweiter Teil.".into()];
        assert_eq!(join_pieces(&pieces), "Erster Teil.\n\nZweiter Teil.");
    }

    #[test]
    fn meeting_files_round_trip_and_parts_are_found_in_order() {
        let dir = TempDir::new();
        let meeting = MeetingFile::new(
            "abc".into(),
            "T".into(),
            5,
            Sources { microphone: true, system: false },
        );
        write_meeting(dir.0.as_path(), &meeting).unwrap_or_else(|_| unreachable!());
        let read = read_meeting(dir.0.as_path()).unwrap_or_else(|_| unreachable!());
        assert_eq!(read.state, State::Recording);
        assert_eq!(read.transcript.status, TranscriptStatus::None);
        for name in ["audio-0002.wav", "audio-0001.wav", "audio-x.wav", "notes.txt"] {
            fs::write(dir.0.as_path().join(name), wav::header(0)).unwrap_or_default();
        }
        let names: Vec<String> = audio_parts(dir.0.as_path())
            .iter()
            .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
            .collect();
        assert_eq!(names, vec!["audio-0001.wav", "audio-0002.wav"]);
    }

    #[test]
    fn the_sweep_deletes_old_audio_and_keeps_the_rest() {
        let base = TempDir::new();
        let account = base.0.as_path().join("account");
        let make = |id: &str, created: u64, state: State| {
            let dir = account.join(id);
            fs::create_dir_all(&dir).unwrap_or_default();
            let mut meeting = MeetingFile::new(id.into(), "T".into(), created, Sources::default());
            meeting.state = state;
            write_meeting(&dir, &meeting).unwrap_or_default();
            fs::write(dir.join(TRANSCRIPT_FILE), "Hallo").unwrap_or_default();
            fs::write(dir.join(audio_name(1)), wav::header(0)).unwrap_or_default();
            dir
        };
        let day = 24 * 3600 * 1000;
        let now = 100 * day;
        let old = make("old", now - 31 * day, State::Saved);
        let young = make("young", now - 29 * day, State::Saved);
        let live = make("live", now - 40 * day, State::Paused);
        let crashed = make("crashed", now - 40 * day, State::Recording);
        let transcribing = make("transcribing", now - 40 * day, State::Saved);

        sweep_audio(base.0.as_path(), KEEP_AUDIO, now, &|id| id == "transcribing" || id == "live");

        assert!(audio_parts(&old).is_empty(), "old audio is gone");
        assert_eq!(read_transcript(&old).ok().flatten().as_deref(), Some("Hallo"));
        assert!(read_meeting(&old).is_ok_and(|m| m.state == State::Saved));
        assert_eq!(audio_parts(&young).len(), 1);
        assert_eq!(audio_parts(&live).len(), 1, "a recording in progress is never swept");
        assert!(audio_parts(&crashed).is_empty(), "a crashed recording ages like any other");
        assert_eq!(audio_parts(&transcribing).len(), 1, "audio being transcribed is never swept");
    }

    #[test]
    fn a_deleted_recording_is_gone_with_every_file() {
        let base = TempDir::new();
        let dir = base.0.as_path().join("account").join("gone");
        fs::create_dir_all(dir.join(TRANSCRIPT_DIR)).unwrap_or_default();
        fs::create_dir_all(dir.join(ANALYSES_DIR)).unwrap_or_default();
        let meeting = MeetingFile::new("gone".into(), "T".into(), 1, Sources::default());
        write_meeting(&dir, &meeting).unwrap_or_default();
        fs::write(dir.join(audio_name(1)), wav::header(0)).unwrap_or_default();
        fs::write(dir.join(audio_name(2)), wav::header(0)).unwrap_or_default();
        fs::write(dir.join(TRANSCRIPT_FILE), "Hallo").unwrap_or_default();
        fs::write(dir.join(TRANSCRIPT_DIR).join("piece-0001.md"), "Hallo").unwrap_or_default();
        fs::write(dir.join(ANALYSES_DIR).join("a.md"), "Notiz").unwrap_or_default();
        fs::write(dir.join("recording.meeting.json"), "{}").unwrap_or_default();
        let keep = base.0.as_path().join("account").join("keep");
        fs::create_dir_all(&keep).unwrap_or_default();
        fs::write(keep.join(MEETING_FILE), "{}").unwrap_or_default();

        assert!(delete_recording(&dir).is_ok());

        assert!(!dir.exists(), "the whole folder is gone");
        assert!(keep.join(MEETING_FILE).is_file(), "other recordings stay");
        assert!(delete_recording(&dir).is_ok(), "a second delete is not an error");
    }

    #[test]
    fn the_sweep_notes_the_length_it_removed() {
        let base = TempDir::new();
        let dir = base.0.as_path().join("account").join("old");
        fs::create_dir_all(&dir).unwrap_or_default();
        let mut meeting = MeetingFile::new("old".into(), "T".into(), 0, Sources::default());
        meeting.state = State::Saved;
        write_meeting(&dir, &meeting).unwrap_or_default();
        let mut audio = wav::header(2 * 16_000 * 2).to_vec();
        audio.extend(vec![0_u8; 2 * 16_000 * 2]);
        fs::write(dir.join(audio_name(1)), audio).unwrap_or_default();
        let (_, samples) = audio_size(&dir);
        assert!(samples > 0);

        sweep_audio(base.0.as_path(), KEEP_AUDIO, 40 * 24 * 3600 * 1000, &|_| false);
        sweep_audio(base.0.as_path(), KEEP_AUDIO, 40 * 24 * 3600 * 1000, &|_| false);

        let after = read_meeting(&dir).unwrap_or_else(|_| unreachable!());
        assert_eq!(after.audio_removed_samples, Some(samples), "noted once");
        assert_eq!(audio_size(&dir), (0, 0));
    }
}
