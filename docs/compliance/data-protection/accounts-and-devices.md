# Accounts and Devices

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/auth/` (`mod.rs`, `oauth.rs`, `store.rs`, `loopback.rs`), `src-tauri/src/http.rs`, `src-tauri/src/instance.rs`, `src-tauri/src/poller.rs`, `src-tauri/src/activity.rs`, `src-tauri/src/notify.rs`, `src-tauri/src/reminders.rs`, `src-tauri/src/flashcard_reminder.rs`, `src-tauri/src/course_deadline_reminder.rs`, `docs/architecture.md`
Last verified: 2026-12-23

Deep dive for [GDPR](../frameworks/gdpr.md).

How the app signs a person in, what it sends with every request and what it
polls in the background. The platform's side (the device row, the consent, the
tokens) is
[Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md).

## Sign-In and Tokens

| Data                                     | Where                                                                                                                                                     | Kept                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The instance address                     | `instance.json` in the app's config folder (`%APPDATA%\de.uniaikit.desktop\`)                                                                             | Until the person switches instance; a build locked to one instance carries it  |
| The refresh token                        | Windows Credential Manager, a generic credential „UniAiKit Desktop“ with one entry per instance (`refresh-token <instance>`), through the `keyring` crate | Until sign-out or the platform rejects it; never enters the web view or a file |
| The access token                         | In memory only, short-lived                                                                                                                               | Until it expires or the app closes                                             |
| The authorization code and PKCE verifier | In memory during the sign-in                                                                                                                              | Seconds                                                                        |

- **The sign-in runs in the system browser.** The app opens the platform's
  authorize page and listens on `127.0.0.1` (a loopback port) for the code, with
  PKCE and the scope `desktop`; the person's password is never typed into the
  app. It waits at most five minutes, and the person can cancel. The consent
  page on the platform names the device
  ([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md)).
- **The device name.** The app sends the Windows computer name (`COMPUTERNAME`,
  at most 100 characters; „Windows-PC“ when empty). The platform stores it in
  the device row, where it can name the person or their computer.
- **Every request carries `X-UniAiKit-Client`:** `desktop/<version>
  (windows; caps=local_folders,computer_use)`. The platform stores the app
  version and operating system on the device row.
- **If Windows refuses to store the token,** the rotated token is kept in
  memory for the session, the person gets a toast, and the next start asks for a
  new sign-in.
- **Sign-out** forgets the token, wipes the local store, stops the poller and
  asks the platform to revoke the grant (best effort; a token left behind is dead
  on the server). When the platform rejects the refresh token (revoked, reused,
  password changed) the app does the same without asking. What was open in the
  window then stays in the app's memory, out of sight behind the sign-in page:
  the same person finds it again after signing in; another account, a sign-out
  and quitting the app drop it.
- **Uninstalling** with „Lösche die Anwendungsdaten“ ticked signs out as well
  ([Retention](retention.md#deleting-local-data)).

## The Platform Sees

Beyond the content of a request, every request shows the PC's IP address and
the client header to the instance's web server; the platform's own logs
([Logs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/logs.md))
and web-server logs decide how long that is kept. The app adds no
identifier of its own to requests, except the installation id of
[usage reports](telemetry.md), which only travels in that report.

## Background Polling and Toasts

While someone is signed in the core polls the platform, also when the window
lives only in the tray. Each poll runs only while its feature switch is on, at
the interval the platform suggests, and backs off on errors and without a
network.

| Poll                | Asks                                                                                                                                      | Shows                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Feature switches    | `GET /api/v1/client/config/` with the token                                                                                               | Which views are offered                                                        |
| Account and balance | `GET /api/v1/me/`                                                                                                                         | The credit balance in the tray's tooltip and menu; one toast when it is low    |
| Inbox               | `GET /api/v1/inbox/summary/`; after an empty inbox once `GET /api/v1/inbox/?unread=true`                                                  | The unread count; a toast with the new message's subject and the sender's name |
| Running jobs        | The first page of `GET /api/v1/runs/`                                                                                                     | „2 Aufträge laufen“; a toast when a tool run finishes (tool name)              |
| Lernbegleitung      | The state and overview                                                                                                                    | A toast for the planned session                                                |
| Appointments        | `GET /api/v1/calendar/upcoming/?hours=6` every 5 minutes, only while the operator's switch is on and the person turned on Nib's reminders | Titles in Nib's bubble or a toast                                              |
| Flashcards due      | `GET /api/v1/flashcards/today/` every 30 minutes, only while `flashcards` is on and the person turned on Nib's reminders                  | A toast with the number of cards due, at most one in 20 hours                  |
| Course deadlines    | `GET /api/v1/courses/deadlines/?days=1` every 30 minutes, only while `courses` is on and the person turned on Nib's reminders             | A toast with the title of a course whose deadline is today or tomorrow         |
| Dictation catalog   | `GET /api/v1/dictation/config/`                                                                                                           | The models on offer                                                            |

- **What stays on the PC.** The answers are used in memory. The only things the
  core writes are the last seen inbox message id (`inbox.last_seen`), the muted
  inbox kinds, which appointment reminders already fired
  (`reminders.fired`, ids and moments, pruned after the appointment ends), when
  the last flashcard reminder came (`reminders.flashcards_last`) and which
  course deadlines were told (`reminders.course_deadlines`: course ids, dates
  and days left; entries no longer listed are dropped with the next reminder).
  Appointment titles reach Nib's window only through a pull command, because
  Tauri does not isolate events between windows.
- **Windows keeps toasts.** A toast's subject, sender name, appointment title,
  course title, number of cards due and tool name are handed to Windows and can
  stay in the notification history (Action Center) and show on a locked screen,
  depending on the person's Windows settings. The switches
  „Benachrichtigungen“ and „Bei neuen Nachrichten benachrichtigen“ and the
  per-kind list control which toasts appear (`settings.notifications`,
  `settings.inbox_toasts`, `settings.inbox_muted_kinds`).
- **Single instance.** All of this goes to the one chosen instance; the refresh
  token is keyed by it, so a token never goes to another instance.

## Gaps

### Open Items

- The Credential Manager entry is readable by processes of the same Windows
  user (`src-tauri/src/auth/store.rs`).
- Toast content (subject, sender name, appointment title, course title, number
  of cards due, tool name) is handed to Windows and can stay in the
  notification history and show on a locked screen (`src-tauri/src/notify.rs`);
  the app does not control it.

### Operator Checks

- Set the PCs' notification policy, or have people turn toasts off
  (`settings.notifications`, `settings.inbox_toasts`).
- Protecting the Windows account is the operator's and the person's measure.
