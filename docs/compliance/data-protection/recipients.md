# Recipients

Audience: Operators and compliance officers
Status: Deep dive
Primary source files: `src-tauri/src/lib.rs`, `src-tauri/src/http.rs`, `src-tauri/src/dictation/download.rs`, `src-tauri/src/updater.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/`
Last verified: 2026-12-21

Deep dive for [GDPR](../frameworks/gdpr.md).

Every network destination the app contacts, and what each receives. The
platform's list of what reaches model, speech and other providers is
[Data Sent to External Services](../../../../uniaikit-ai-tools/docs/compliance/data-protection/recipients.md);
the app adds the destinations below to it and contacts no provider directly.

## Destinations

| Recipient                         | What it receives                                                                                                                                                              | When                                                                                                                        | Chosen by                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The platform instance             | Every tool run, chat message, file, frame, recording part and poll the app makes; the bearer token; the `X-UniAiKit-Client` header; the PC's IP address                       | Whenever the person uses a feature, and in the background while signed in ([Accounts and Devices](accounts-and-devices.md)) | The person at first start, or the build ([architecture: Instances](../../architecture.md#instances))                                             |
| Model, speech and other providers | What the platform forwards of a run: the text, files, screenshots and audio the app sent                                                                                      | Behind the instance, as the run needs                                                                                       | The operator ([platform recipients](../../../../uniaikit-ai-tools/docs/compliance/data-protection/recipients.md)); the app does not contact them |
| The hosts of dictation models     | The download request: the PC's IP address and the URL; no token, no cookie, no client header                                                                                  | When the person installs a model                                                                                            | The platform's catalog ([Dictation](dictation.md#model-downloads))                                                                               |
| GitHub                            | The update check and the installer download: the PC's IP address and the request                                                                                              | About 30 seconds after start, twice a day, and on request ([Usage Reports and Updates](telemetry.md#updates))               | The project; none in a locked build                                                                                                              |
| Microsoft                         | The WebView2 bootstrapper, downloaded by the installer when WebView2 is missing (`webviewInstallMode: downloadBootstrapper`)                                                  | At install                                                                                                                  | The project's installer configuration                                                                                                            |
| The system browser                | Whatever address the person opens: the sign-in page, a link in a result (`http`, `https` and `mailto` only), an item the app cannot show                                      | On the person's click, through the core                                                                                     | The person                                                                                                                                       |
| An image host                     | A tool icon of kind „image“ is loaded by the web view directly from the address the platform names; the content security policy allows `https` and local addresses for images | When such a tool is listed                                                                                                  | The platform                                                                                                                                     |

No analytics, advertising, crash-reporting or font service is contacted: the
fonts and sketches are bundled, and the app has no logger that sends anything.

## What the Web View Can Reach

The web view's HTTP permission is scoped at startup to the one instance
(`src-tauri/src/lib.rs`); switching instance restarts the app because the scope
cannot be narrowed later. The content security policy sets `connect-src` to the
app itself and the IPC channel. The details are in
[Isolation](../information-security/isolation.md).

## Transfers

The app decides no transfer. The instance and the providers behind it are the
operator's choice; their location and transfer mechanisms are items of the
platform's
[Operator Decisions](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/decisions.md#recipients-processors-and-transfers).
Whether the update check to GitHub, the installer's request to Microsoft and the
download hosts of a dictation catalog need an entry of their own is an
[operator decision](../operator-privacy-notice/decisions.md#updates).

## Gaps

### Open Items

- An image host named by the platform sees the PC's IP address when the web
  view loads a tool icon (`img-src` in `src-tauri/tauri.conf.json`).
- The update check to GitHub cannot be turned off in an unlocked build
  (`src-tauri/src/updater.rs`).

### Operator Checks

- Operator decision needed: whether GitHub, Microsoft and the download hosts of
  a dictation catalog need an entry of their own
  ([Operator Decisions](../operator-privacy-notice/decisions.md#updates)).
- Operator decision needed: the location and transfer mechanisms of the
  instance and the providers behind it (platform
  [Operator Decisions](../../../../uniaikit-ai-tools/docs/compliance/operator-privacy-notice/decisions.md#recipients-processors-and-transfers)).
