# Dictation

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/dictation/` (`capture.rs`, `pipeline.rs`, `runs.rs`, `catalog.rs`, `download.rs`, `archive.rs`, `models.rs`, `paste.rs`, `hotkey.rs`, `settings.rs`), `src-tauri/build.rs`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [GDPR](../frameworks/gdpr.md).

Push-to-talk dictation: the person holds a button, speaks, lets go, and the text
is pasted at the cursor in any app. Design:
[architecture: Dictation](../../architecture.md#dictation). The platform
decides whether dictation is offered, which models it lists and whether
recognition on the platform is allowed
([Operator Settings](../operator-privacy-notice/settings.md)).

## Where Recognition Happens

| Mode        | Audio                                                                                                                         | Text                           | Credits             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------- |
| Lokal       | Stays on the PC; recognized with the installed sherpa-onnx model                                                              | Stays on the PC until pasted   | None                |
| Server      | The recording leaves the PC as a WAV file built in memory and is sent to the instance as an ordinary run (`transcription-v1`) | Comes back as the run's result | Charged             |
| Automatisch | Local when a model is installed and the PC is fast enough, else as in Server                                                  | As in the mode used            | As in the mode used |

- Server mode and the optional cleanup run exist only while the operator
  switches them on (`desktop_dictation_server_enabled` and
  `desktop_dictation_cleanup_enabled`, both off by default); local dictation
  needs `desktop_dictation_enabled`. In Automatisch the settings say that the
  recording leaves the PC when a model is missing or the PC is too slow
  („Fehlt ein Sprachmodell oder ist dieser Computer zu langsam, verlässt deine
  Aufnahme den Computer“).
- The cleanup run sends only the transcript text, as the run's `text`.
- Dictation is off until the person turns it on, and the engine ships on
  Lokal. What the platform keeps of a platform run is in
  [Desktop App Runs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/api-runs.md);
  the legal basis for voice recordings sent to a speech provider is an item of
  the platform's [Operator Decisions](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/decisions.md#legal-bases-per-feature).

## What the App Reads and Keeps

| Data                           | Where                                                                                                                                                                                                                                   | Kept                                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Microphone audio               | Captured with WASAPI (16 kHz mono) while the button is held                                                                                                                                                                             | In memory only; never in the web view, a log or on disk. In Server mode the audio is posted from the core                              |
| The pressed button             | Watched by a global shortcut or by polling the key state; only the bound key is compared, nothing is recorded                                                                                                                           | Not kept                                                                                                                               |
| The focused window             | Noted at the press, checked again before the paste, so the text never lands in another window                                                                                                                                           | Not kept                                                                                                                               |
| The clipboard                  | The text is put on it with Windows' flags that keep it out of clipboard history and the cloud clipboard, Ctrl+V is sent, the previous text is restored                                                                                  | The previous text is held in memory for the moment of the paste; an image or other non-text content there is replaced and not restored |
| The dictated text              | Pasted at the cursor                                                                                                                                                                                                                    | Not stored by the app                                                                                                                  |
| Settings and a speed benchmark | The local store (`dictation.settings`: the trigger button, the microphone id, the language, the engine mode, the model id, the cleanup switch, the overlay position; `dictation.benchmark`: the measured speed of the model on this PC) | Wiped on sign-out                                                                                                                      |
| Speech models                  | `%LOCALAPPDATA%\de.uniaikit.desktop\speech-models\<sha256>\`                                                                                                                                                                            | Shared by all accounts on the PC; they survive sign-out and are removed in the settings or with the folder                             |

Right before the keystrokes the core asks UI Automation whether the focused
element is a password field (only that flag is read, never the field's name or
content). If it is, nothing is pasted or typed, the text stays on the clipboard
and a toast says so. Just before that, `src-tauri/src/elevation.rs` reads the
integrity level of the token of the foreground window's process and of the
app's own process (read only; the process id of the window in front, then
`OpenProcess` with `PROCESS_QUERY_LIMITED_INFORMATION` and `OpenProcessToken`
with `TOKEN_QUERY`, through the `winsafe` crate). Nothing is written to that
process and nothing is stored or sent; only the comparison is used. If the
window runs at a higher level (an administrator window: UIPI), no input is sent,
the text stays on the clipboard and a toast says why. When Windows still refuses
the input, the text also stays on the clipboard and a toast says that the window
takes no input (`src-tauri/src/dictation/paste.rs`;
[architecture](../../architecture.md#dictation)).

## Model Downloads

The core downloads a model only from the catalog the platform sent
(`GET /api/v1/dictation/config/`); the web view names a model by id, never by
URL. A model must be an engine this build runs, at most 3 GiB, and from a
public `https` name: no IP address, `localhost`, `.local`, `.internal` or
single-label name, no credentials in the URL, no port other than the default
(or the instance's own on its own host). The platform chooses the host
(`desktop_dictation_model_source`; empty uses the default source), so
the hosts depend on the instance; the examples in the catalog code are GitHub
and Hugging Face. At most five redirects are followed, each checked: the same
host, or from GitHub to its release CDN and from Hugging Face to its own CDN.

The download sends no token, no cookie and no client header, so nothing in the
request names the person or the instance; the host sees the PC's IP address
and the request, as any web host would. Integrity comes from a SHA-256 check
against the catalog's value before unpacking, and the archive is unpacked
without path escapes. The speech engine's DLLs and the bundled voice-activity
model are checked against SHA-256 values pinned in `build.rs` when the app is
built.

## Gaps

### Open Items

- The password check is a best effort: when UI Automation fails, takes longer
  than 300 ms or the program does not expose the flag (a web page whose
  accessibility tree is not built yet, a custom-drawn field), the field counts
  as an ordinary one and the dictation is pasted
  (`src-tauri/src/dictation/paste.rs`).
- An elevated window is noticed ahead of the paste from its process token. If
  that process cannot be opened for the query, the elevation is unknown and the
  app only notices a refusal when Windows reports it (UIPI); input that Windows
  drops without an error is then not noticed
  (`src-tauri/src/elevation.rs`, `src-tauri/src/dictation/paste.rs`).
- A refused paste leaves the dictated text on the clipboard (excluded from the
  history and the cloud clipboard) until something else replaces it.
- The app accepts any public `https` host a platform catalog names
  (`src-tauri/src/dictation/catalog.rs`).

### Operator Checks

- Operator decision needed: the model source and the legal basis for voice
  recordings sent to a speech provider
  ([Operator Decisions](../operator-privacy-notice/decisions.md#dictation)).
