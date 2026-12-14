# 0011 — Overlay with controls, microphone test

**Status:** Accepted (2026-12-14). Replaces the „Overlay“ point of
[0008](0008-local-speech-engine.md).

## Context

The dictation overlay of decision 0008 took no clicks and called no
command. People asked for three things: to see how long they have been
speaking, to stop or drop a recording without the button (useful in toggle
mode and for the Copilot key), and to choose where the pill sits. They also
could not check a microphone or audio interface before dictating, and a
device plugged in while the settings were open did not show up.

Two bugs came from the window-state plugin tracking the overlay: it restored
the pill's visibility at start (an empty „Hört zu …“ that never went away,
even with the main window closed to the tray) and its saved position, which
kept the core from placing it.

## Decision

- **Not tracked by the window-state plugin.** The overlay is on its
  denylist (`lib.rs`); the core places it every time it appears, on the
  monitor with the mouse pointer, at the person's position
  (`DictationSettings.overlayPosition`: bottom or top, left, centre or
  right; bottom centre by default). Its web view starts hidden until the
  core says what to show.
- **Elapsed time** in the pill (`OverlayState::Listening.elapsed`, whole
  seconds; decoration, not announced).
- **Stopp and Abbrechen.** The pill takes clicks (it is no longer
  click-through) but still never takes the focus (`focusable(false)`,
  `WS_EX_NOACTIVATE`). Its capability grants exactly
  `dictation_overlay_stop` (recognise and paste, as letting go would) and
  `dictation_overlay_cancel` (drop the audio unheard; status outcome
  `cancelled`). Both take no argument, return nothing and do nothing when
  nothing records. `main` is not granted them. The dictation button
  stays the keyboard way to stop; the overlay is not focusable and so has
  no keyboard path of its own.
- **Microphone test** in Einstellungen › Diktieren
  (`dictation_mic_test`, `main` only): the core opens the chosen microphone
  with a zero-second buffer, so **no audio is kept**, and emits only the
  level (`dictation:mic-level`, `{level, active}`) to `main`. It ends when
  asked, when the view closes or the window is hidden, when the chosen
  microphone changes (it restarts on the new one), when a dictation starts
  (dictation wins) and by itself after 60 seconds. A test while a
  dictation records is refused (`microphone_busy`).
- **Device list refresh.** Windows gives `cpal` no change notice, so the
  settings view reads the list again every 3 seconds and on focus. A
  chosen microphone that is missing is named as such; the core already
  falls back to the default one.

## Consequences

- The overlay is no longer listen-only. Its two commands can at worst end
  or drop the person's own recording, and its events still carry nothing
  sensitive (rule in `.claude/rules/rust-core.md`).
- Whether a click in a `WS_EX_NOACTIVATE` window that hosts WebView2 leaves
  the foreground window alone has to be checked on real Windows builds. If
  it does not, the paste guard of 0008 holds: the text stays on the
  clipboard and the toast says so.
- The microphone test briefly shows Windows' „microphone in use“ indicator,
  as dictation does.
