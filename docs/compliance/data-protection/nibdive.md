# Nibdive on the PC

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/screen_agent/` (`act.rs`, `capture.rs`, `change.rs`, `controls.rs`, `guard.rs`, `input.rs`, `pill.rs`, `ink.rs`, `voice.rs`, `keys.rs`), `src-tauri/src/elevation.rs`, `src/features/desktopAgent/`, `src-tauri/src/store.rs`, `docs/architecture.md`
Last verified: 2026-12-23

Deep dive for [GDPR](../frameworks/gdpr.md).

Nibdive lets a vision model operate the PC for one task the person typed or
spoke. The loop runs on the platform; the app takes the screenshots, runs the
mouse and keyboard actions the model names and sends the results back. This
page is the PC side. What the platform and the model provider do with a frame
is in the platform's
[Desktop App: Nibdive](../../../../uniaikit-ai-tools/docs/compliance/data-protection/desktop-agent.md),
the authoritative page; its table of what is sent where is not repeated here.
Design: [architecture: Nibdive](../../architecture.md#nibdive).

## When the Screen Is Captured

- **Only while a task runs.** The app captures only as the answer to a
  `screen_act` call the platform sends within a running task. An open pill, an
  idle pill or a finished task captures nothing, and there is no timer that
  captures on its own.
- **One monitor.** The monitor that held the pill when the task started (the
  primary one when none does), for the whole task. Other monitors are not
  captured.
- **The first frame always, later ones only on change.** The first frame of a
  task is always sent. After each batch of actions the app waits until the
  screen settles, then compares gray cell averages of it with the last frame
  the platform got; it encodes and sends a new frame only when enough cells
  moved by more than 24 gray levels (`screen_agent/change.rs`): more than three
  thousandths of a 64 by 36 thumbnail, or more 4 px cells than a 48th of the
  longer edge. The small cells are there for thin things: on a 4K screen the
  outline of a shape or a white menu over a white page averages away in the
  thumbnail, and the model would redraw what it cannot see. A blinking caret or
  a clock does not count. When
  the screen did not change, the answer says so and carries no image.
- **Frame size.** A JPEG of the monitor, scaled so its longer edge is at most
  1280 px and at quality 70 unless the platform asks otherwise (the platform
  sets both, `UNIAIKIT_SCREEN_AGENT_CAPTURE_MAX_EDGE` and `_QUALITY`; the app
  accepts 320 to 4096 px). A frame over 1.5 MB is re-encoded at lower quality.
- **Never to disk, log or web view.** The frame lives in memory in the core and
  is posted from there; the web view learns only `{ok, code}`.

## What Else Leaves the PC

| Data                                                               | When                                        | Notes                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The task text                                                      | When the task starts                        | Typed, or spoken and recognized on the PC ([Voice](#voice))                                                                                                                                                                                                                                                                                       |
| Earlier tasks of the pill session                                  | With each new task of the same pill session | At most ten entries of at most 500 characters (the task and its outcome), kept in the web view's memory only; closing the pill ends the session and drops them                                                                                                                                                                                    |
| Names of controls                                                  | With each new frame                         | Read through Windows UI Automation from the window in front and the taskbar: name, kind and box, at most 80, each name cut to 80 characters; never a field's value, nothing of a password field. The lookup is given up after 400 ms and then sends no list. A name can repeat text the screen shows, such as a tab's or a taskbar button's title |
| The foreground program                                             | After each batch                            | The executable's file name only, such as `powerpnt.exe`; never a path or a window title; `web-pane` for a web pane inside an Office window                                                                                                                                                                                                        |
| Timing                                                             | After each batch                            | Milliseconds spent capturing, acting and waiting; no content                                                                                                                                                                                                                                                                                      |
| Whether the screen changed, how many actions ran, the frame's size | After each batch                            | Numbers                                                                                                                                                                                                                                                                                                                                           |
| The person's yes or no to a confirmation                           | When the person answers                     | A boolean in the run                                                                                                                                                                                                                                                                                                                              |

The platform may send the model's actions with typed text; the app types
them on the PC and keeps no copy. Arguments have strict limits, and typed text
has no line breaks or control characters.

## Safeguards in the Core

| Safeguard                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                            | Source                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Sensitive-window list              | When the foreground window belongs to a password manager (KeePass, KeePassXC, Bitwarden, 1Password, LastPass, Dashlane, Enpass, NordPass, RoboForm, Proton Pass, Keeper) or to a credential or consent prompt, Windows Security or the Windows sign-in screen, nothing is captured and the call fails with `sensitive_window`. Checked before the batch, between actions and on the settled frame before it is encoded                                  | `guard.rs`               |
| The list's reach                   | The list looks at the foreground window only. A password manager, a mail window or a document that is visible on the monitor but not in front is in the frame; the list is names of programs and covers nothing else                                                                                                                                                                                                                                    | `guard.rs`               |
| Administrator windows              | Before a click, drag, scroll, typing or key press the core compares the integrity level of the window that would get it (under the pointer; for text and keys the one in front) with its own. A higher one fails the step with `elevated_window` and nothing is sent; a level that cannot be read does not block                                                                                                                                        | `input.rs`, `act.rs`     |
| Pill and ink excluded from capture | The pill and the ink window are created content-protected, so the model does not see them or its own marks                                                                                                                                                                                                                                                                                                                                              | `pill.rs`, `ink.rs`      |
| Takeover stops it                  | Moving the mouse, pressing a key or a button during a task ends it (`user_took_over`)                                                                                                                                                                                                                                                                                                                                                                   | `guard.rs`               |
| Esc twice                          | Two presses within one second stop the task, wherever the focus is, while the agent acts. The thread only looks at whether Escape is down                                                                                                                                                                                                                                                                                                               | `guard.rs`               |
| Stop in the pill                   | „Stopp“ ends the task and removes the ink                                                                                                                                                                                                                                                                                                                                                                                                               | `pill.rs`                |
| Confirmation                       | The platform's gate asks before risky steps. The core adds a backstop: a key combination that closes, deletes or sends (Delete, Ctrl or Alt with F4, Ctrl with W, Q or D, Ctrl+Esc, Enter with Ctrl or Alt, Alt with anything but Tab and the arrows) runs only with the person's yes. The list of what the platform asks about is the platform's ([Controls](../../../../uniaikit-ai-tools/docs/compliance/data-protection/desktop-agent.md#controls)) | `keys.rs`, `act.rs`      |
| Hands off after a yes              | After a yes, a batch starts only once no key or button is down and the cursor has rested for 300 ms, so answering is no takeover                                                                                                                                                                                                                                                                                                                        | `guard.rs`               |
| „Ohne Rückfrage“                   | A switch per task; the pill then sends `confirmations: risky` and the platform asks only before the big risks. The core's key backstop, the takeover, Esc Esc and the sensitive-window stop stay                                                                                                                                                                                                                                                        | `useDesktopAgentTurn.ts` |
| „Zeigen“ mode                      | The model may only write and draw on the screen and wait; the core also refuses any other action                                                                                                                                                                                                                                                                                                                                                        | `actions.rs`             |

## Voice

The pill's microphone button listens; opening the pill listens too when the
person switched on „Nach dem Öffnen zuhören“ (`settings.desktop_agent_voice`,
off by default, so the microphone never opens unasked). The microphone is the
one chosen under dictation, else the Windows default, and the pill names it.
The audio is recognized on the PC with the installed dictation model; without
one the pill says so and the person types. Nothing leaves the PC before the
task starts, audio and words are never logged or written, and the words reach
only the pill. Listening ends after 1.2 seconds of quiet following speech, 8
seconds without speech or 30 seconds; Esc, typing or hiding the pill cancels
it. While it listens, the pill shows a row with a level meter and an „Abbrechen“ button.

## Notice and Switches

Nibdive is offered only when the platform's switch `features.computer_use` and
the person's `settings.desktop_agent` are both on (both off by default); the
person can also open it from the Nib view. The first time the pill opens, a
notice says that a language model drives Nibdive, that it sees the screen
while it works and that the images go to the language model the institution
approved, named with its provider (`computer_use_model` in the `getMe` answer),
through the instance's host, and are not stored (`desktopAgent.noticeModel`;
a platform that sends no model gets `desktopAgent.notice`, which names the
host only); „Verstanden“ is kept
as `ui.desktop_agent_notice_seen`, which the sign-out wipe clears, so the
notice returns after the next sign-in. The settings repeat that a language
model drives Nibdive.

## Kept on the PC

Two settings (`settings.desktop_agent`, the shortcut and the position), the
voice switch and the notice flag, in the local store
([Local Data](local-data.md)). The pill keeps in memory the last five spoken
lines of the agent, ten history entries and a bounded activity list, and drops
them when it closes. No frame, control name, typed text, audio or task text is
written anywhere.

## Gaps

### Open Items

- The deny list and the confirmation rules reduce what the model can see and
  do and do not remove it: they see program names and the labels the model
  gives, and what the screen shows can mislead the model
  (`src-tauri/src/screen_agent/guard.rs`).
- The sensitive-window list looks at the foreground window only; a password
  manager, a mail window or a document visible but not in front is in the frame.
- Everything on the screen reaches the provider of the run while the task
  runs, including other people's messages, documents and personal data.

### Operator Checks

- Operator decision needed: whether that exposure is acceptable and what staff
  are told ([Operator Decisions](../operator-privacy-notice/decisions.md#nibdive)).
- The exposure is summarized in [Risk Assessment](../risk-assessment/feature-exposure.md); the
  EU AI Act reading is in [EU AI Act](../frameworks/eu-ai-act.md#gaps).
