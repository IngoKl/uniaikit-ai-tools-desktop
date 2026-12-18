//! A recording as the platform keeps a meeting
//! (`MeetingDocument`; docs/architecture.md#meeting-recorder).
//!
//! Every recording keeps `recording.meeting.json` beside its audio: format
//! `uniaikit.meeting`, version 1, the same file the platform stores in the
//! person's folder „Meetings“ once the recording is shared. It is built from
//! what the recorder keeps (title, transcript, analyses) and keeps what only
//! the document holds (speakers, the speaker of each turn, times) as long as
//! the turn's text stays the same. A document pulled from the platform is
//! written as it came and drives the transcript and analyses.
//!
//! Unknown keys are dropped when read, as the format allows. The audio is
//! never part of it (`audio.kept_on` says where it is).

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io;
use std::path::Path;

use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::storage;

pub const DOCUMENT_FILE: &str = "recording.meeting.json";
pub const FORMAT: &str = "uniaikit.meeting";
pub const VERSION: u32 = 1;
/// About this many characters go into one turn when a long paragraph is cut;
/// the platform takes up to 20 000 per turn.
const TURN_TARGET_CHARS: usize = 1200;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Origin {
    pub app: String,
    pub client_version: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Transcription {
    pub engine: String,
    pub tool_id: String,
    pub model: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Diarization {
    pub method: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Audio {
    pub kept_on: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Header {
    pub format: String,
    pub version: u32,
    pub id: String,
    pub revision: u64,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub recorded_at: Option<String>,
    pub duration_seconds: Option<f64>,
    pub language: String,
    pub origin: Origin,
    pub transcription: Transcription,
    pub diarization: Diarization,
    pub audio: Audio,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Speaker {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Turn {
    pub id: String,
    pub start: Option<f64>,
    pub end: Option<f64>,
    pub speaker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_confidence: Option<f64>,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Transcript {
    pub turns: Vec<Turn>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub tool_id: String,
    pub created_at: String,
    pub markdown: String,
}

/// `MeetingDocument`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Document {
    pub header: Header,
    pub speakers: Vec<Speaker>,
    pub transcript: Transcript,
    pub notes: Vec<Note>,
}

impl Document {
    /// The transcript as plain text: the turns' texts, a blank line between.
    pub fn plain_text(&self) -> String {
        self.transcript
            .turns
            .iter()
            .map(|t| t.text.trim())
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    /// Whether this is a document of the format and version this app reads.
    pub fn readable(&self) -> bool {
        self.header.format == FORMAT && self.header.version <= VERSION && !self.header.id.is_empty()
    }
}

/// What the recorder keeps, for [`build`].
pub struct Local<'a> {
    pub uuid: &'a str,
    pub revision: u64,
    pub title: &'a str,
    pub created_at_ms: u64,
    pub duration_seconds: Option<f64>,
    pub engine: &'a str,
    pub tool_id: &'a str,
    pub model: &'a str,
    pub has_audio: bool,
    pub transcript: Option<&'a str>,
    pub notes: Vec<Note>,
}

/// A new random UUID (version 4), the id a recording has on the platform.
pub fn new_uuid() -> String {
    let mut bytes = [0_u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex(&bytes);
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

/// Milliseconds since the Unix epoch as RFC 3339 in UTC (`…+00:00`).
pub fn iso(ms: u64) -> String {
    let seconds = ms / 1000;
    let days = i64::try_from(seconds / 86_400).unwrap_or(0);
    let rest = seconds % 86_400;
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}+00:00",
        rest / 3600,
        (rest % 3600) / 60,
        rest % 60
    )
}

/// The transcript cut into turns: one per paragraph, a long paragraph cut
/// after a sentence near [`TURN_TARGET_CHARS`].
pub fn split_turns(text: &str) -> Vec<String> {
    let mut turns = Vec::new();
    for paragraph in text.split("\n\n").map(str::trim).filter(|p| !p.is_empty()) {
        let mut current = String::new();
        for sentence in sentences(paragraph) {
            if !current.is_empty()
                && current.chars().count() + sentence.chars().count() > TURN_TARGET_CHARS
            {
                turns.push(std::mem::take(&mut current));
            }
            if !current.is_empty() {
                current.push(' ');
            }
            current.push_str(sentence);
        }
        if !current.is_empty() {
            turns.push(current);
        }
    }
    turns
}

fn sentences(paragraph: &str) -> Vec<&str> {
    let mut found = Vec::new();
    let mut start = 0;
    let mut previous_end = false;
    for (index, c) in paragraph.char_indices() {
        if previous_end && c.is_whitespace() {
            let sentence = paragraph[start..index].trim();
            if !sentence.is_empty() {
                found.push(sentence);
            }
            start = index;
        }
        previous_end = matches!(c, '.' | '!' | '?' | '…');
    }
    let last = paragraph[start..].trim();
    if !last.is_empty() {
        found.push(last);
    }
    found
}

/// The document of a recording. `existing` is the document kept so far: its
/// turns stay as they are while the transcript is unchanged, and a changed
/// transcript keeps the speaker of every turn whose text is still there.
pub fn build(local: &Local<'_>, existing: Option<&Document>) -> Document {
    let kept = existing.filter(|d| d.readable());
    let text = local.transcript.unwrap_or_default();
    let turns = match kept {
        Some(document) if document.plain_text() == text.trim() => document.transcript.turns.clone(),
        _ => rebuilt_turns(text, kept),
    };
    let speakers = kept.map(|d| d.speakers.clone()).unwrap_or_default();
    let diarization = kept
        .map(|d| d.header.diarization.clone())
        .filter(|d| !d.method.is_empty())
        .unwrap_or_else(|| Diarization { method: "none".into() });
    let created_at = iso(local.created_at_ms);
    Document {
        header: Header {
            format: FORMAT.into(),
            version: VERSION,
            id: local.uuid.into(),
            revision: local.revision.max(1),
            title: local.title.into(),
            created_at: created_at.clone(),
            updated_at: kept.map_or_else(|| created_at.clone(), |d| d.header.updated_at.clone()),
            recorded_at: Some(created_at),
            duration_seconds: local.duration_seconds,
            language: kept.map(|d| d.header.language.clone()).unwrap_or_default(),
            origin: kept
                .map(|d| d.header.origin.clone())
                .filter(|o| !o.app.is_empty())
                .unwrap_or_else(|| Origin {
                    app: "desktop".into(),
                    client_version: env!("CARGO_PKG_VERSION").into(),
                }),
            transcription: Transcription {
                engine: local.engine.into(),
                tool_id: local.tool_id.into(),
                model: local.model.into(),
            },
            diarization,
            audio: Audio { kept_on: if local.has_audio { "desktop" } else { "none" }.into() },
        },
        speakers,
        transcript: Transcript { turns },
        notes: local.notes.clone(),
    }
}

fn rebuilt_turns(text: &str, kept: Option<&Document>) -> Vec<Turn> {
    let mut speakers: HashMap<&str, Vec<&Turn>> = HashMap::new();
    if let Some(document) = kept {
        for turn in document.transcript.turns.iter().rev() {
            speakers.entry(turn.text.trim()).or_default().push(turn);
        }
    }
    split_turns(text)
        .into_iter()
        .enumerate()
        .map(|(index, text)| {
            let same = speakers.get_mut(text.as_str()).and_then(Vec::pop);
            Turn {
                id: format!("t{}", index + 1),
                start: same.and_then(|t| t.start),
                end: same.and_then(|t| t.end),
                speaker: same.and_then(|t| t.speaker.clone()),
                speaker_confidence: same.and_then(|t| t.speaker_confidence),
                text,
            }
        })
        .collect()
}

/// What decides whether a recording changed since it was synced: title,
/// speakers, turns and notes (not the revision, times or origin).
pub fn content_hash(document: &Document) -> String {
    let content = serde_json::json!({
        "title": document.header.title,
        "speakers": document.speakers,
        "turns": document.transcript.turns,
        "notes": document.notes,
    });
    let digest = Sha256::digest(content.to_string().as_bytes());
    hex(&digest)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

pub fn read(dir: &Path) -> Option<Document> {
    let bytes = std::fs::read(dir.join(DOCUMENT_FILE)).ok()?;
    serde_json::from_slice::<Document>(&bytes).ok().filter(Document::readable)
}

pub fn write(dir: &Path, document: &Document) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(document)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    storage::write_atomic(&dir.join(DOCUMENT_FILE), &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(transcript: Option<&str>) -> Local<'_> {
        Local {
            uuid: "6f1c2b9e-3c1d-4b7a-9f3e-2d4c5b6a7e8f",
            revision: 0,
            title: "Team",
            created_at_ms: 1_766_000_000_000,
            duration_seconds: Some(12.0),
            engine: "local",
            tool_id: "",
            model: "",
            has_audio: true,
            transcript,
            notes: Vec::new(),
        }
    }

    #[test]
    fn uuids_are_version_4() {
        let id = new_uuid();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(id, new_uuid());
    }

    #[test]
    fn times_are_rfc_3339_in_utc() {
        assert_eq!(iso(0), "1970-01-01T00:00:00+00:00");
        assert_eq!(iso(1_766_000_000_000), "2025-12-17T19:33:20+00:00");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00+00:00");
    }

    #[test]
    fn long_paragraphs_are_cut_after_a_sentence() {
        assert_eq!(split_turns("Eins.\n\n\n\nZwei."), vec!["Eins.", "Zwei."]);
        let long = "Ein Satz mit etwas Text. ".repeat(120);
        let turns = split_turns(&long);
        assert!(turns.len() > 1);
        assert!(turns
            .iter()
            .all(|t| t.chars().count() <= TURN_TARGET_CHARS + 30 && t.ends_with('.')));
        assert!(split_turns("").is_empty());
    }

    #[test]
    fn a_new_document_marks_where_it_came_from_and_where_the_audio_is() {
        let document = build(&local(Some("Hallo.\n\nLos geht's.")), None);
        assert!(document.readable());
        assert_eq!(document.header.revision, 1);
        assert_eq!(document.header.origin.app, "desktop");
        assert_eq!(document.header.audio.kept_on, "desktop");
        assert_eq!(document.header.diarization.method, "none");
        let texts: Vec<&str> = document.transcript.turns.iter().map(|t| t.text.as_str()).collect();
        assert_eq!(texts, vec!["Hallo.", "Los geht's."]);
        assert_eq!(document.plain_text(), "Hallo.\n\nLos geht's.");
    }

    #[test]
    fn speakers_survive_a_rebuild_and_an_edit_of_another_turn() {
        let mut kept = build(&local(Some("Hallo.\n\nLos geht's.")), None);
        kept.speakers = vec![Speaker { id: "s1".into(), label: "Anna".into() }];
        kept.transcript.turns[0].speaker = Some("s1".into());
        kept.transcript.turns[0].start = Some(1.5);
        kept.header.diarization.method = "manual".into();

        let same = build(&local(Some("Hallo.\n\nLos geht's.")), Some(&kept));
        assert_eq!(same.transcript.turns, kept.transcript.turns);
        assert_eq!(content_hash(&same), content_hash(&kept));

        let edited = build(&local(Some("Hallo.\n\nWir fangen an.")), Some(&kept));
        assert_eq!(edited.transcript.turns[0].speaker.as_deref(), Some("s1"));
        assert_eq!(edited.transcript.turns[0].start, Some(1.5));
        assert_eq!(edited.transcript.turns[1].speaker, None);
        assert_eq!(edited.header.diarization.method, "manual");
        assert_ne!(content_hash(&edited), content_hash(&kept));
    }

    #[test]
    fn the_hash_ignores_revision_and_times() {
        let a = build(&local(Some("Hallo.")), None);
        let mut b = a.clone();
        b.header.revision = 7;
        b.header.updated_at = "2030-01-01T00:00:00+00:00".into();
        assert_eq!(content_hash(&a), content_hash(&b));
        b.header.title = "Anders".into();
        assert_ne!(content_hash(&a), content_hash(&b));
    }

    #[test]
    fn a_platform_document_reads_with_unknown_keys_and_nulls() {
        let text = r#"{"header":{"format":"uniaikit.meeting","version":1,"id":"x","revision":3,
            "title":"T","created_at":"a","updated_at":"b","recorded_at":null,"duration_seconds":null,
            "future":1},"speakers":[],"transcript":{"turns":[{"id":"t1","speaker":null,"text":"Hi"}]},
            "notes":[]}"#;
        let document: Document = serde_json::from_str(text).unwrap_or_default();
        assert!(document.readable());
        assert_eq!(document.header.revision, 3);
        assert_eq!(document.plain_text(), "Hi");
        let newer = text.replace("\"version\":1", "\"version\":2");
        let document: Document = serde_json::from_str(&newer).unwrap_or_default();
        assert!(!document.readable());
    }
}
