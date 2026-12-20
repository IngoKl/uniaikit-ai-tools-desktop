# Open Decisions

Findings that wait for the owner. Each one changes behavior or adds
something new, so it is not fixed until it is decided. When one is
decided, fix it or strike it here, and record a lasting rule in
[architecture.md](architecture.md).

## Simplicity Review, 2026-12-20

The most-used views were measured against the experience principles in
the meta repository (`design/experience/README.md`). The low-risk findings
were fixed in `d0aae8e`; the AI Act notice in chats, the line on where files
go and the refusal of unusable files at the drop were decided and added
since. Principle numbers are those of that page. Every finding of this
review is decided; none waits.

## Decided to Keep

- **Settings density (principles 2 and 3), 2026-12-20.** The settings stay
  as they are: the quick bar's shortcut and clipboard controls remain
  visible (disabled while the quick bar is off), the two notification
  switches and the open per-kind inbox checkboxes remain.
- **„Stopp“ and „Beenden“ (principle 10), 2026-12-20.** The app and the web
  say „Stopp“ for stopping a run; the learning timer keeps „Beenden“, since
  it stops a timer, not the model.
