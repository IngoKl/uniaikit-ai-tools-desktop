# Open Decisions

Findings that wait for the owner. Each one changes behavior or adds
something new, so it is not fixed until it is decided. When one is
decided, fix it or strike it here, and record a lasting rule in
[architecture.md](architecture.md).

## Simplicity Review, 2026-12-20

The most-used views were measured against the experience principles in
the meta repository (`design/experience/README.md`). The low-risk findings
were fixed in `d0aae8e`. Principle numbers are those of that page.

1. **Chats show no AI Act notice (principles 5 and 6).** The patterns page
   says a chat with a model shows the transparency line. The app shows one
   only in the editor (`editor.ai.aiNotice`, `src/features/editor/AiPanel.tsx`).
   `ConversationPane.tsx` and `Composer.tsx` have none. The web's line is
   „Du chattest mit einer KI. Die Antworten werden automatisch erzeugt und
   können Fehler enthalten.“ (`utilities/templates/utilities/includes/_ai_disclosure.html`
   in the platform). This is the most important gap of the review.
2. **No word on where data goes at the point of sending (principle 6).**
   The tool form and the chat composer send text and files without a line
   naming the platform. `auth.dataFlow` exists and is shown only at
   sign-in.
3. **Files are refused only at submit (principle 4).** A dropped file of a
   wrong type or size is listed, and the reason appears only after
   „Ausführen“ (`src/components/toolForm/ToolForm.tsx`). The chat composer
   already says it at once.
4. **Settings density (principles 2 and 3).**
   - The quick bar's shortcut and clipboard controls stay visible, only
     disabled, while the quick bar is off (`QuickBarSettings.tsx`).
   - Two switches are both about notifications (`SettingsView.tsx`,
     `InboxNotificationSettings.tsx`).
   - The per-kind inbox checkboxes sit open under their switch.
   - Whether the shortcut and the clipboard switch are needed at all is a
     question for the owner.
5. **One word for stopping the model, on both surfaces (principle 10).**
   The app and the web now say „Stopp“ for stopping a run. The learning
   timer says „Beenden“, which stops a timer, not the model, so it may stay.
