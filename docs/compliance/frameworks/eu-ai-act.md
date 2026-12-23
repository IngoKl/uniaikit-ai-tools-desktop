# EU AI Act

Audience: Operators and compliance officers
Status: Core document
Primary source files: `src/components/AiNotice.tsx`, `src/components/RunResultView.tsx`, `src/features/chats/ConversationPane.tsx`, `src/features/nib/NibChat.tsx`, `src/features/learning/LearningHome.tsx`, `src/features/editor/AiPanel.tsx`, `src/features/desktopAgent/`, `src-tauri/src/screen_agent/`, `src/i18n/locales/de.json`
Last verified: 2026-12-21

The EU AI Act, Regulation (EU) 2024/1689, regulates AI systems by risk level
and sets duties for their providers and deployers. The app contains no model of
its own that decides anything about a person: the language models run behind
the instance, and the dictation model on the PC turns speech into text. The
platform's [EU AI Act](../../../../uniaikit-ai-tools/docs/compliance/frameworks/eu-ai-act.md)
page holds the roles, the risk categories of the utilities and the compliance
reports; this page records what the app does toward transparency and oversight.
It is not a legal assessment.

## Disclosure in the App

| Where                                                                          | Line                                                                                                                                                               | Source                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| A chat with a chatbot, Nib's chat and the Lernbegleitung's chat                | „Du chattest mit einer KI. Die Antworten werden automatisch erzeugt und können Fehler enthalten.“                                                                  | `chats.aiNotice`; `AiNotice` in `ConversationPane.tsx`, `NibChat.tsx`, `LearningHome.tsx` |
| A tool run's result                                                            | „Dieses Ergebnis wurde von einer KI erzeugt und kann Fehler enthalten.“                                                                                            | `result.aiNotice`; `RunResultView.tsx`                                                    |
| The text editor's „KI-Hilfe“ result                                            | „Dieses Ergebnis hat ein Modell erzeugt; es kann Fehler enthalten.“                                                                                                | `editor.ai.aiNotice`; `AiPanel.tsx`                                                       |
| Nibdive, the first time the pill opens                                         | „Nibdive wird von einem Sprachmodell gesteuert. Während einer Aufgabe sieht Nibdive deinen Bildschirm …“; the settings repeat that a language model drives Nibdive | `desktopAgent.notice`, `desktopAgent.settingsAiNote`                                      |
| A meeting's saved analysis, and a note of a platform meeting that a tool wrote | „Dieses Ergebnis wurde von einer KI erzeugt und kann Fehler enthalten.“                                                                                            | `result.aiNotice`; `AiNotice` in `MeetingResults.tsx`, `PlatformMeetingView.tsx`          |
| A course block the model wrote                                                 | The platform's own notice for the block, shown as sent                                                                                                             | the block's `notice`; `BlockFrame.tsx`                                                    |

The line does not travel with text the person copies or saves from an answer
(`AiNotice` renders in the view only).

## Oversight in Nibdive

Nibdive acts on the person's PC. The controls that keep a person in charge are
code, not the model's choice ([Nibdive](../data-protection/nibdive.md#safeguards-in-the-core)):

- A confirmation before risky steps, answered in the pill or with Ctrl+Alt+Y
  or Ctrl+Alt+N (`src/features/desktopAgent/AgentPill.tsx`), and a core backstop
  for key combinations that close, delete or send (`src-tauri/src/screen_agent/keys.rs`).
- A stop at any time: „Stopp“, Esc twice, or moving the mouse or typing
  (`src-tauri/src/screen_agent/guard.rs`).
- „Zeigen“ mode, in which the model may only write and draw on the screen
  (`src-tauri/src/screen_agent/actions.rs`).
- A per-task choice „Ohne Rückfrage“, which the person makes and the platform
  limits to the big risks (`src/features/desktopAgent/useDesktopAgentTurn.ts`).

These reduce the risk of a wrong action and do not remove it
([Risk Assessment](../risk-assessment/feature-exposure.md)).

## Gaps

### Open Items

- Nibdive is not a utility, so it declares no risk category on the platform;
  the category below is an initial assessment, not a rating in code.
- Marking of generated content: text and files the app saves from a result come
  from the platform; the app adds no machine-readable marking and removes none
  (`src-tauri/src/files.rs`). Whether the platform's output carries marking is
  the platform's
  ([platform page](../../../../uniaikit-ai-tools/docs/compliance/frameworks/eu-ai-act.md#transparency)).
- Compliance reports are a platform feature; the app offers none of its own.
- No app-specific page exists for ISO/IEC 42001 or ISO/IEC 27090 although
  Nibdive passes screen content to a language model; the controls are in
  [Nibdive](../data-protection/nibdive.md) and
  [Isolation](../information-security/isolation.md).

### Operator Checks

- **Initial assessment (project owner):** Nibdive is `limited` (a general-purpose
  tool that decides nothing about a person; high-risk only when an operator
  points it at an Annex III task)
  ([platform note](../../../../uniaikit-ai-tools/docs/compliance/risk-assessment/eu-ai-act.md#nibdive)).
  Operator decision needed: confirm that reading for staff or student PCs and
  name who oversees the use ([Operator Decisions](../operator-privacy-notice/decisions.md#nibdive)).

## Deep Dives

- [Nibdive](../data-protection/nibdive.md): the oversight controls and what the model sees
- [Operator Privacy Notice](../operator-privacy-notice/README.md): what the notice adds for AI features
- [Risk Assessment](../risk-assessment/feature-exposure.md): what each feature exposes and where the safeguards stop
