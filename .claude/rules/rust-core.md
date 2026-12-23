---
paths:
  - "src-tauri/**"
---

# The Native Core (`src-tauri/`)

Does only what must happen on the PC: sign-in and tokens, the chosen
instance, windows and tray, saving files, local folders for the KI-Chat,
the quick bar's shortcut, dictation, the meeting recorder and the
background poller.

```bash
npm run rust:fmt     # cargo fmt --check
npm run rust:lint    # clippy --all-targets -D warnings (pedantic on)
npm run rust:test
```

`tauri::generate_context!` embeds the built UI; run `npm run build` once
before clippy on a fresh checkout.

## Shape

| Module | Holds |
| --- | --- |
| `lib.rs` | Plugins, setup (instance → HTTP capability → `AuthManager` → `Folders`), close-to-tray, command list |
| `commands.rs` | Every command the web view may call, kept thin (check → call the module → `AppResult`); names mirror `COMMANDS` |
| `error.rs` | `AppError` → `{code, message}`; `code` is stable and the UI branches on it |
| `http.rs` | The core's own HTTP: `client()` (timeout, no redirects, https-only), `CLIENT_HEADER` + `CAPABILITIES`, `Authorized`, `Form` (the one multipart builder), `read_limited` (capped bodies) |
| `config.rs` | Address rules (`parse_platform_url`), `endpoint()`, optional build lock `UNIAIKIT_PLATFORM_URL` |
| `instance.rs` | `Session` state, `instance.json`, the address check (`probe`, `read_config`) |
| `auth/` | PKCE + loopback sign-in, token exchange, single-flight refresh, revoke; `store.rs` keys the refresh token by instance |
| `files.rs` | „Als Datei speichern“: save dialog → one-time token → write; never overwrites (`create_new`, numbered names), never saves a type that runs (`RUNNABLE_TYPES` → `file_type_refused`) |
| `tool_folders.rs` | Tool folders (docs/architecture.md#tool-folders): `ToolFolders` (picked folders by opaque token), `list_folder` (extension filter, noise counted, links never followed), `resolve_file`/`read_file` (relative path checked against the folder), `relation` (same/inside/contains), the last folders per tool under `toolfolders.<tool>`; result files go through `tool_folder_target` (`Saves::remember_result`: safe name, no type that runs), so the write never overwrites |
| `uninstall.rs` | `--forget-sign-in`: `installer/hooks.nsh` starts the app with it when the uninstaller deletes the app data; signs out before the Tauri builder runs, so no window opens and a running app is not asked |
| `documents.rs` | The text editor's local files (docs/architecture.md#text-editor): open/save dialog → opaque handle; `document_save` only through a handle and only while the size+mtime stamp matches (`file_changed`); temp file + rename, keeps CRLF/BOM, text only (`not_text`), 5 MiB |
| `tray.rs` | Tray menu; closing the main window hides it; entries that come and go (`set_unread`, `set_running`, `set_credits`, `set_quick_bar`) with tooltip lines |
| `quit.rs` | „Beenden“ in the tray (docs/architecture.md#text-editor): `Quit` knows only whether something is unsaved (`app_set_unsaved`); then `app://quit-requested` asks the view, which ends the app with `app_quit`. A view that has not answered cannot hold it: „Beenden“ once more ends it |
| `autostart.rs` | Start with Windows (docs/architecture.md#start-with-windows): one value under the current user's `Run` key, behind `Entry` so that tests use a fake and never the registry; `--hidden` keeps the main window hidden (`take_hidden`, read in `lib.rs`) |
| `activity.rs` | `CreditsTarget` (`/me`; one toast when `credits.low` turns true), `RunsTarget` (`/runs/`; toast when a tool run finishes unfocused), `QuickBarTarget` and `NibPetTarget` (switches only) |
| `window_titles.rs` | The native titles of the small windows in the account's language: `current` when one is built, `set_language` from the poller; the mini timer's and Nib's pages get it as `?lang=` (`page`) and, on a change, as `window://language` |
| `quick_bar.rs` | The quick bar: shortcut from `settings.quick_bar*` while offered (`shortcut_taken`), window built once then shown/hidden, destroyed on sign-out; `clipboard_offer` (only while `settings.quick_bar_clipboard`, never with a `SECRET_FORMATS` mark); capability `quick-bar` |
| `store.rs` | Local app data (docs/architecture.md#local-data): `<instance>/store/<account>/<key>.json`, atomic, capped (bytes and keys); web view only `WEB_NAMESPACES`; `epoch` guards `bind_account` against a wipe in between |
| `notify.rs` | `notify::notify` raises every toast (honors `settings.notifications`); clicks emit `app://navigate` to `main`; no web-facing command |
| `poller.rs` | One single-flight task (`Poller`): binds the store (`/me`, epoch-checked), reads switches, runs `PollTarget`s with backoff (`InboxTarget`, `DictationTarget`, `LearningTarget`, the four in `activity.rs`, `reminders::CalendarTarget`, `flashcard_reminder::FlashcardTarget` and `course_deadline_reminder::CourseDeadlineTarget`) |
| `timer.rs` | The Lerneinheit timer (`Timers`): state machine on an injectable `Clock`, kept as `timer.learning` in the store; `timer://tick`/`timer://state`, tray line + items, toast at 0 |
| `mini_timer.rs` | The optional always-on-top mini timer window (`settings.learning_mini_timer`, off by default): opened/closed on every timer change and by `store_set` of its key; capability `learning-timer` |
| `nib_pet.rs` | Nib on the desktop: an optional transparent always-on-top window (`settings.nib_pet`, off by default) while `features.nib` is on; `PetStatus` (unread, Lerneinheit, finished runs, dictation listening, skin, `settings.nib_pet_wander`) as `nib-pet://status` to its window only, fed by `poller`, `activity`, `timer` and `dictation/overlay`; idle seconds from the cursor only (`device_query`); `nib_pet_open` maps chat/inbox/result to routes in the core; `nib_pet_step` moves only this window inside its work area; „Ausblenden“ turns the setting off; not tracked by window-state; the speech bubble (`say`, `Bubbles`): `nib-pet://bubble` carries only `{id, kind}`, the window reads it with `nib_pet_bubble`, the action's route stays in the core; `expand` grows the window inside its work area for a bubble or the menu; capability `nib-pet` |
| `nib_timer.rs` | Nib's own timer (`NibTimer`, 1–240 min, local to this PC), apart from `timer.rs` but on its `Clock`: kept as `timer.nib`, survives restart, wakes only for the end; at 0 a sticky `timer_done` bubble, or a toast while the pet's window is closed |
| `reminders.rs` | Nib's appointment reminders: `CalendarTarget` (poller; `GET …/calendar/upcoming/` while `features.calendar_reminders` and `settings.nib_pet_reminders`; `pending` → one `refresh_calendar=true`), `Reminders` (managed scheduler, wall clock every ≤ 60 s): lead-time and start bubbles via `nib_pet::say` (one per look), toast for the others, when the pet is closed or a waiting bubble keeps its place; fired set `reminders.fired` (core namespace, pruned after the end); all-day appointments skipped; `shutdown` on sign-out |
| `elevation.rs` | Whether the target window runs at a higher integrity level than the app (read only); dictation's paste and Nibdive's input ask before they send |
| `webview_profile.rs` | Clears the web view's own profile (cookies, storage, cache) on sign-out and instance switch |
| `flashcard_reminder.rs`, `course_deadline_reminder.rs` | Poll targets: cards due (at most one toast in 20 h, `reminders.flashcards_last`) and course deadlines today or tomorrow (`reminders.course_deadlines`), each while its feature and `settings.nib_pet_reminders` are on |
| `screen_agent/` | Nibdive (docs/architecture.md#nibdive): `act` (one `screen_act` call: capture, input, frame post), `actions`/`keys` (argument limits, key whitelist, `risky`), `guard` (deny list, takeover, `HandsRest`, Esc Esc), `capture`/`change`/`mapping` (frame only when the screen changed), `input`, `ink` (marks in the click-through `agent-ink` window), `pill` (window, states, shortcuts), `pane`/`aim`/`controls` (UI Automation: web pane, aimed click, named controls, each with a time limit), `voice` (spoken task, recognized with the dictation model); frames never reach the web view; capabilities `agent-pill` and `agent-ink` |
| `retention.rs` | The 30-day limits while the app runs: a minute after start and every 24 h (5 min while nobody is signed in) the sweep of kept file versions (`InstanceFolders::sweep_old_versions`), `Meetings::sweep_old_audio` and the pruning of `nib.transcript` in the store (`AppStore::update_value`, under the write lock); the number matches `TRANSCRIPT_KEEP_DAYS` in `src/features/nib/transcript.ts` |
| `updater.rs` | App updates (docs/architecture.md#updates): `update_check`/`update_download`/`update_install` (download and install apart, so the person can save in between) over `tauri-plugin-updater` (GitHub `latest.json`, minisign-checked, passive NSIS), off in a locked build (`enabled()`); checks 30 s after start and every 12 h, one toast per version; `on_before_exit` stops a recording before the installer's `exit(0)` |
| `learning.rs` | `LearningTarget` (state + overview every 5 min while `learning_assistant` is on) and `SessionReminder`: one toast at the next planned session's `starts_at`, rescheduled on every read |
| `dictation/` | Push-to-talk (docs/architecture.md#dictation): `binding`/`hotkey` (global shortcut + `device_query` polling), `capture` (cpal), `engine`/`sherpa` (worker, VAD chunks), `models`/`download`/`archive` (shared `speech-models/<sha256>/`), `paste`, `overlay` (pill with Stopp/Abbrechen, placed per `overlayPosition`, not tracked by window-state; the mic test lives in `mod.rs`), `pipeline` (local/server/auto), `runs` (the platform's recognition and cleanup runs, docs/architecture.md#dictation), `settings` (`dictation.*` keys) |
| `meetings/` | The meeting recorder (docs/architecture.md#meeting-recorder): `capture`/`mixer`/`recorder`/`wav` (cpal WASAPI, 16 kHz mono WAV on disk), `storage` (per instance and account, survives sign-out), `transcribe` (parts on the platform or on this PC), `document` (the shared `.meeting.json`) |
| `folders/` | Local folders: `ToolCode`/`ToolError` (the wire's `error_code`), per-instance state |
| `folders/grants.rs` | The signed-in account's grants (`grants/<account key>.json`, atomic writes, kept on sign-out), the deny list of never-grantable folders |
| `folders/resolve.rs` | Relative path → place inside the canonical grant root; the security checks (escapes, links, Windows names) |
| `folders/tools/` | The tools: `read.rs` (list, read, search, text for diffs), `write.rs` (`write_file`), `ops.rs` (move, copy, make, delete), `autorun.rs` (places and types that run by themselves) |
| `folders/execute.rs` | One `tool_request`: ids, grant, tool and arguments checked (`tools::validate`) → optional download → on a blocking thread, a delete, an overwrite or something new that would run by itself (`tools::destructive`) waits for the core's own yes/no dialog (`confirm.rs`, BUG-0351), then the tool → answer posted |
| `folders/upload.rs` | `postToolResult` (multipart via `http::Form`) and `downloadToolContent` (same-instance URLs only, size-capped) |

## Rules

- No `unwrap()`/`expect()` outside `run()`'s final start; return `AppResult`.
- No `println!`/`dbg!`/`todo!` (denied by lints); log with `log::`.
- A command that touches the disk, the credential store or the network is
  `async` (a synchronous command runs on the main thread). Blocking file
  work inside one goes through `spawn_blocking`, as `folders::execute` does.
- Tool failures are `ToolError { code: ToolCode, .. }`; a new code is a new
  `ToolCode` variant (and wording in `src/lib/errorMessage.ts`), never a
  string literal. Messages never hold a path or file content.
- A new error variant gets a snake_case `code` in `AppError::code` and a
  wording in `src/lib/errorMessage.ts`. Messages are English and for logs,
  except `client_outdated`, which carries the platform's `detail`.
- The core's own requests use `http::client()` and send `http::CLIENT_HEADER`
  (exception: `updater.rs`, whose plugin has its own client with timeouts
  set there and follows GitHub's download redirects; it talks to GitHub,
  never to the instance);
  token requests go through `http::Authorized` (one refresh after a 401).
  `http::CAPABILITIES` must match `CAPABILITIES` in `src/app/services.tsx`.
- Build URLs under the instance with `config::endpoint(base, "path")`, never
  `Url::join("/path")` (it drops a base path like `/kit`).
- HTTP to the platform from the web view is allowed by a capability added at
  startup for exactly the current instance. A new instance means a restart
  (`instance_select`), never a widened scope.
- Refresh is single-flight (`refresh_gate`); the rotated refresh token is
  saved before the access token is handed out; when the Credential Manager
  refuses it three times it is kept in memory for the session (the stale
  stored one deleted, a toast says to sign in after the next start), never
  dropped: the old one is already dead on the server.
- Never log tokens, codes or URLs with queries (`reqwest::Error::without_url`).
- The web view never names a path. Files are written only to a place the
  person just picked in a dialog the core showed (`save_choose` returns a
  token, `save_write` consumes it once; the bytes come as a raw IPC body,
  the token in the `x-save-token` header). Dialog and opener run from Rust,
  so the web view gets no `dialog:*` or `opener:*` permission.
- Local folders: the web view names a folder only by grant id (`folder_add`
  shows the dialog); every tool path is relative and checked in
  `folders/resolve.rs` against the canonical grant root on each call.
  Compare places on disk through `resolve::real_place` (canonical, stored
  case), never raw paths: Windows names are case-insensitive.
  `delete_files` only ever recycles (`trash` >= 5.4.2, which leaves an item
  in place where there is no bin); never add a path that removes outright.
  Resolve only the parent of an item to delete, so a link is trashed itself.
  The core posts tool results itself, so a read file's bytes never enter
  the web view, and a `content_url` must stay on the instance's origin and
  base path before the token goes with it.
- Toasts only through `notify::notify` (never the plugin's builder
  directly), so the person's switch holds; the web view gets no
  `notification:*` permission and no command to raise one (toast texts
  come from the core or the platform). Anything polled goes in a
  `PollTarget` in `poller.rs`, never a second loop or a second refresh.
  The one exception is `updater::start`: update checks must run while
  nobody is signed in, when the poller is stopped (docs/architecture.md#updates).
- App commands are checked against capabilities: `build.rs` lists every
  command in the app manifest (`COMMANDS`), and `capabilities/default.json`
  grants the generated `allow-<command>` permissions to `main`: every command
  except those of the small windows (`screen_execute`, `screen_stop`, the
  `agent_pill_*` commands other than `agent_pill_open`, `agent_ink_*`,
  `quick_bar_clipboard`, the overlay's two and Nib's desktop window's
  thirteen). Do not add those to `main`. The overlay (`capabilities/dictation-overlay.json`) may
  listen and call `dictation_overlay_stop`/`dictation_overlay_cancel`,
  nothing else, and is on the window-state plugin's denylist (docs/architecture.md#dictation); the mini timer window (`capabilities/learning-timer.json`)
  may listen and call `timer_state`/`timer_pause`/`timer_resume`/`timer_stop`,
  nothing else; Nib's desktop window (`capabilities/nib-pet.json`) may
  listen, drag itself and call `nib_pet_idle_seconds`/`nib_pet_status`/
  `nib_pet_open`/`nib_pet_step`/`nib_pet_hide`/`nib_pet_bubble`/
  `nib_pet_bubble_dismiss`/`nib_pet_bubble_act`/`nib_pet_expand` and
  `nib_timer_start`/`nib_timer_pause`/`nib_timer_resume`/`nib_timer_stop`,
  nothing else; its status and bubble signal go out with
  `emit_to(nib_pet::PET_WINDOW, …)`. Nibdive's pill (`capabilities/agent-pill.json`)
  may listen and call `app_info`, the token reads (`auth_access_token`,
  `auth_refresh`, `auth_has_session`), `screen_execute`/`screen_stop`,
  the `agent_pill_*` commands and `agent_ink_clear`/`agent_ink_preview`;
  the ink window (`capabilities/agent-ink.json`) may listen and call
  `agent_ink_get`, nothing else. The quick bar (`capabilities/quick-bar.json`) may listen, hide
  itself and call `app_info`, the token commands but sign-in/out,
  `open_external`, the three `save_*` commands and `quick_bar_clipboard`
  (granted to no other window); it shares the runtime
  HTTP scope with `main` (`platform_http_capability`). App-wide events go out with
  `emit_to(tray::MAIN_WINDOW, …)`, the overlay's with
  `emit_to(overlay::OVERLAY_WINDOW, …)`, the timer's also with
  `emit_to(mini_timer::MINI_WINDOW, …)`; never a bare `emit`.
- `emit_to` addresses a window; it does **not** isolate events. Tauri 2
  also delivers an event emitted to `main` to any web view whose script
  listens with `{ target: "main" }`, so the overlay, the mini timer and
  Nib's desktop window (all granted `core:event:allow-listen`) could hear main's events. This
  is a documented decision, not a gap to close with more `emit_to`. So:
  **an event payload carries nothing sensitive**: no tokens, codes or URLs
  with queries, no message or transcript text, no file content or paths,
  no personal content. Sensitive data reaches the main window only as a
  command's return value (commands are checked per window). An event says
  that something changed; the UI asks for the details by command.
- Dictation's platform settings are fetched by the core (`DictationTarget`,
  `dictation_refresh_config`), never taken from the web view; model URLs
  must pass `download::source_allowed`.
- `build.rs` pins the SHA-256 of sherpa-onnx's archive and DLLs and of
  `resources/silero_vad.onnx` (docs/architecture.md#dictation); a new version means new
  hashes there and in docs/building.md.
- Local data only through `store::AppStore` (docs/architecture.md#local-data); never tokens or
  file contents there. A key the web view may touch needs its namespace in
  `store::WEB_NAMESPACES` and in `src/platform/browserLocal.ts`.
- A new command: add it to `generate_handler!`, to `COMMANDS` in
  `build.rs` (the app manifest), its `allow-<command>` permission to
  `capabilities/default.json`, to `COMMANDS` in `src/platform/tauri.ts`
  (or the area's map: `DICTATION_COMMANDS` in `tauriDictation.ts`,
  `MEETING_COMMANDS` in `tauriMeetings.ts`, `OVERLAY_COMMANDS` in
  `overlay.ts`), to the `PlatformBridge` interface and to the
  browser stand-in.
