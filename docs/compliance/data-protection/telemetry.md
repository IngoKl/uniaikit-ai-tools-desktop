# Usage Reports and Updates

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src/features/telemetry/telemetry.ts`, `src/features/telemetry/TelemetryConsentDialog.tsx`, `src-tauri/src/updater.rs`, `src-tauri/tauri.conf.json`, `docs/releasing.md`, `docs/architecture.md`
Last verified: 2026-12-21

Deep dive for [GDPR](../frameworks/gdpr.md).

The only two things the app sends that no tool run or chat asks for: an opt-in
usage report to the instance, and an update check to GitHub. The app has no
crash reporter, error tracker or analytics SDK; a crash writes no report and
sends none (`panic = "abort"` in release builds, no panic hook, no logger; see
[Local Data](local-data.md#logs)).

## Usage Reports

Design: [architecture: Usage Reports](../../architecture.md#usage-reports).
The platform's page is
[Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md#usage-reports).

| Question                | Answer                                                                                                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who decides             | The operator switches reports on (`desktop_telemetry_enabled`, on by default); the person then answers once after sign-in („Hilfst du, die App zu verbessern?“) and can change it under „Einstellungen → Nutzungsdaten“. With the operator's switch off the app does not ask and sends nothing |
| Before the answer       | Nothing is sent                                                                                                                                                                                                                                                                                |
| What is sent            | A random installation id (`crypto.randomUUID`), the interface language (`de` or `en`) and whether the build is locked to one instance. The platform takes the app version and the Windows version from the `X-UniAiKit-Client` header                                                          |
| When                    | On start and then once a day (checked hourly) while the person agreed                                                                                                                                                                                                                          |
| To whom                 | The one platform instance                                                                                                                                                                                                                                                                      |
| What the platform keeps | The id, version, operating system, language, locked flag, first and last report and how often; no account and no device ([Desktop App Devices](../../../../uniaikit-ai-tools/docs/compliance/data-protection/devices.md#what-is-stored))                                                       |
| What the app keeps      | The answer, the id and the time of the last report in the local store, and a consent record (the answer as agreed, declined or withdrawn, its time and the version of the consent text, `settings.telemetry_consent`) that the settings show; the sign-out wipe removes them                   |
| Withdrawing             | The app stores the answer first, then asks the platform to delete the report (best effort) and forgets the id                                                                                                                                                                                  |

The id is not linked to the person by the app: the store, and with it the id, is
wiped on sign-out and on instance switch, so the next sign-in asks again and
draws a new id. The request is an ordinary authenticated call, so the instance's
web server sees the bearer token and the PC's IP address as it does for any
request; whether it keeps them with the report is the platform's
([Logs](../../../../uniaikit-ai-tools/docs/compliance/data-protection/logs.md)).
The consent text and the switch call the data „pseudonyme Nutzungsdaten“
(`src/i18n/locales/de.json`, `telemetry.askText`, `telemetry.switch`) and add
one sentence: a random id stands in for the name, and the institution's logs can
still link it to a sign-in. The installation id is a random identifier that the
instance can attribute to a sign-in only through its request logs; whether the
notice uses the same word is an
[operator decision](../operator-privacy-notice/decisions.md#usage-reports).

## Updates

Design: [architecture: Updates](../../architecture.md#updates), and
[Releasing](../../releasing.md).

| Question             | Answer                                                                                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What is contacted    | `https://github.com/IngoKl/uniaikit-ai-tools-desktop/releases/latest/download/latest.json` (`plugins.updater.endpoints`), then the installer URL named in it, which is a GitHub release asset                                                                                                    |
| When                 | About 30 seconds after start and then twice a day, whether or not anyone is signed in; „Einstellungen → Updates“ checks on request                                                                                                                                                               |
| What GitHub sees     | The PC's IP address and the request; the update plugin sends no token, no instance address and no `X-UniAiKit-Client` header                                                                                                                                                                     |
| What is installed    | Only on the person's click on „Jetzt aktualisieren“; a new version raises one toast that leads there. Only an installer signed with the release key (minisign, `requireSignedVersion`); a signature mismatch fails before anything runs. The installer runs in passive mode and restarts the app |
| Locked builds        | A build locked to one instance (`UNIAIKIT_PLATFORM_URL`) never checks the public releases; the institution ships its updates                                                                                                                                                                     |
| The person's control | The check cannot be turned off in the app; a locked build is the way to stop it                                                                                                                                                                                                                  |

GitHub acts for the update check as a recipient outside the platform operator's
control. Whether to name it in the notice is an
[operator decision](../operator-privacy-notice/decisions.md#updates). The
signing key and its handling are in [Supply Chain](../information-security/supply-chain.md).

## Gaps

### Open Items

- The update check cannot be turned off in the app; a locked build is the way
  to stop it (`src-tauri/src/updater.rs`).

### Operator Checks

- Operator decision needed: whether the notice calls the report „pseudonym“, as
  the app does, or something else
  ([Operator Decisions](../operator-privacy-notice/decisions.md#usage-reports)).
- Operator decision needed: whether GitHub is named in the notice
  ([Operator Decisions](../operator-privacy-notice/decisions.md#updates)).
