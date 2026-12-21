# EU AI Act

Audience: Operators and compliance officers
Status: Current implementation
Primary source files: `src/components/AiNotice.tsx`, `src/components/RunResultView.tsx`, `src/features/chats/ConversationPane.tsx`, `src/features/editor/AiPanel.tsx`, `src/features/desktopAgent/`, `src-tauri/src/screen_agent/`, `src/i18n/locales/de.json`
Last verified: 2026-12-21

The EU AI Act, Regulation (EU) 2024/1689, regulates AI systems by risk level
and sets duties for their providers and deployers. The app contains no model of
its own that decides anything about a person: the language models run behind
the instance, and the dictation model on the PC turns speech into text. The
platform's [EU AI Act](../../../../uniaikit-ai-tools/docs/compliance/frameworks/eu-ai-act.md)
page is the main document and holds the roles, the risk categories of the
utilities and the compliance reports; this page records what the app does toward
transparency and oversight. It is not a legal assessment.

## Disclosure in the App

| Where                                  | Line                                                                                                                                                                      | Source                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| A chat with a chatbot                  | „Du chattest mit einer KI. Die Antworten werden automatisch erzeugt und können Fehler enthalten.“                                                                         | `chats.aiNotice`                                     |
| A tool run's result                    | „Dieses Ergebnis wurde von einer KI erzeugt und kann Fehler enthalten.“                                                                                                   | `result.aiNotice`                                    |
| The text editor's „KI-Hilfe“ result    | „Dieses Ergebnis hat ein Modell erzeugt; es kann Fehler enthalten.“                                                                                                       | `editor.ai.aiNotice`                                 |
| Nibdive, the first time the pill opens | „Nibdive wird von einem Sprachmodell gesteuert. Während einer Aufgabe sieht Nibdive deinen Bildschirm …“; the settings keep the line that a language model drives Nibdive | `desktopAgent.notice`, `desktopAgent.settingsAiNote` |

The chat line also stands in Nib's chat and the Lernbegleitung's chat, as the
platform's page says every chat carries it (one component, `AiNotice`, serves
the chat pane, both assistants and the run result). The line does not travel
with text the person copies or saves from an answer.

## Oversight in Nibdive

Nibdive acts on the person's PC, so the controls that keep a person in charge
are part of the transparency story. They are code, not the model's choice
([Nibdive](../data-protection/nibdive.md#safeguards-in-the-core)):

- A confirmation before risky steps, which the person answers in the pill or
  with Ctrl+Alt+Y or Ctrl+Alt+N, and a marker on the screen where the step would
  act.
- A stop at any time: „Stopp“, Esc twice, or moving the mouse or typing.
- „Zeigen“ mode, in which the model may only write and draw on the screen.
- A step log and a „Dauer“ table in the pill's Details after the task, so the
  person sees what was done.
- A per-task choice „Ohne Rückfrage“, which the person makes and the platform
  limits to the big risks.

These reduce the risk of a wrong action and do not remove it
([Risk Assessment](../risk-assessment/README.md)).

## What the Platform Leaves Open

- **Nibdive's risk category is the platform's initial assessment.** The
  platform assigns a category to each utility; Nibdive is not a utility, so it
  declares none. The platform's project owner reads it as `limited` (a
  general-purpose tool that decides nothing about a person; high-risk only when
  an operator points it at an Annex III task)
  ([risk note](../../../../uniaikit-ai-tools/docs/compliance/risk-assessment/eu-ai-act.md#nibdive)).
  Operator decision needed: confirm that reading for staff or student PCs and
  name who oversees the use.
- **Marking of generated content.** Text and files the app saves from a result
  come from the platform; whether they carry machine-readable marking is the
  platform's
  ([platform page](../../../../uniaikit-ai-tools/docs/compliance/frameworks/eu-ai-act.md#transparency)),
  and the app adds none and removes none.
- **Compliance reports** are a platform feature; the app offers none of its
  own.
