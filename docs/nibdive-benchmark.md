# Nibdive Benchmark

A small set of tasks for [Nibdive](architecture.md#nibdive),
run by hand in the Desktop App on a real PC. It shows whether a change to the
prompt, the loop or the models makes Nibdive finish more tasks or finish them
faster. Each scenario keeps a table of its runs; add a row for every run,
also a failed one.

## How to Run

1. Set up the scenario exactly as described: same app, window state and
   starting document.
2. Open Nibdive, leave „Ohne Rückfrage“ off unless the scenario says
   otherwise, enter the task word for word and start it with „Machen“.
3. Do not touch mouse or keyboard until the turn ends; answer a
   confirmation only if the scenario expects one.
4. Read the time from the Details („Gesamtdauer“; before the `timing`
   event, the steps times the average from the „Dauer“ line). Check the
   result against the scenario's completion rule.
5. Add a row: the date, the time, the steps, the completion and a short
   note (the models, what went wrong).

Completion is **Full** (the rule holds), **Partial** (part of it holds; say
which part is missing) or **Failed** (nothing usable, or Nibdive stopped).

## Simple

### Basic PowerPoint Slides

- **Scenario:** PowerPoint is open in full screen with an empty
  presentation (one title slide).
- **Task:** „Ergänze drei Folien. Auf den Folien steht jeweils Folie A,
  Folie B, und Folie C.“
- **Completion:** the presentation has four slides: the title slide and
  three new ones whose titles are „Folie A“, „Folie B“ and „Folie C“.

| Run | Date       | Time    | Steps | Completion                       | Notes                                                    |
| --- | ---------- | ------- | ----- | -------------------------------- | -------------------------------------------------------- |
| 1   | 2026-12-21 | ≈ 254 s | 13    | Partial: last slide without text | Main model only                                          |
| 2   | 2026-12-21 | ≈ 101 s | 11    | Full                             | Fast model Claude Haiku 5.5 (8 of 11 steps)              |
| 3   | 2026-12-21 | 96 s    | 16    | Full                             | Claude Sonnet 5.5, fast model Haiku 5.5 (13 of 16 steps) |

### Simple House in Paint

- **Scenario:** Microsoft Paint is open in full screen with an empty canvas.
- **Task:** „Please draw a simple house.“
- **Completion:** the canvas shows a house: a body with a roof on top.

| Run | Date       | Time    | Steps | Completion                                               | Notes                                                                                                                                |
| --- | ---------- | ------- | ----- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 2026-12-21 | ≈ 245 s | 36    | Failed: three loose rectangles, no roof                  | Fast model Claude Haiku 5.5 (6 of 36 steps); stopped as a takeover                                                                   |
| 2   | 2026-12-21 | 272 s   | 50    | Partial: body, window and roof, roof off-center, no door | Claude Sonnet 5.5, fast model Haiku 5.5 (20 of 50 steps); looped on saving, not asked to                                             |
| 3   | 2026-12-21 | 395 s   | 45    | Partial: body, roof and window; door unclear             | Claude Sonnet 5.5, fast model Haiku 5.5 (8 of 45 steps); redrew one roof line about 18 times and the door 6 times; saved unasked     |
| 4   | 2026-12-22 | 149 s   | 34    | Failed: stopped while redrawing the body                 | Claude Sonnet, fast model Haiku (6 of 34 steps), 4K screen; the change check missed thin lines, so no new screenshot followed a drag |

## Adding a Scenario

Put it under the level that fits (Simple, then harder ones in a new
section) with the same three lines (scenario, task, completion) and an
empty table. Keep the task in the language a person would type it and the
completion rule checkable on the screen.
