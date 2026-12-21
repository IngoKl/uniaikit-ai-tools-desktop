# Nibdive Benchmark

A small set of tasks for [Nibdive](architecture.md#nibdive),
run by hand in the Desktop App on a real PC. It shows whether a change to the
prompt, the loop or the models makes Nibdive finish more tasks or finish them
faster. Each scenario keeps a table of its runs; add a row for every run,
also a failed one.

## How to Run

1. Set up the scenario exactly as described: same app, window state and
   starting document.
2. Open Nibdive, choose „Machen“, leave „Ohne Rückfrage“ off unless the
   scenario says otherwise, and enter the task word for word.
3. Do not touch mouse or keyboard until the turn ends; answer a
   confirmation only if the scenario expects one.
4. Read the time from the Details („Gesamtdauer“; before the `timing`
   event, the steps times the average from the „Dauer“ line). Check the
   result against the scenario's completion rule.
5. Add a row: the date, the time, the steps, the completion and in the
   notes what went wrong, the app and platform commits and the models
   (main and fast), if known.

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

| Run | Date       | Time                  | Steps | Completion                                                  | Notes                                                                                                                                                                                                                                                                       |
| --- | ---------- | --------------------- | ----- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2026-12-21 | ≈ 254 s (13 × 19.5 s) | 13    | Partial: three slides added, the last one without „Folie C“ | Platform before `fd96f6b2d`, app before `48bdfdc`. Model 16.0 s, PC and transfer 3.5 s per step. One batch clicked „Neue Folie“ and then the title placeholder, whose place came from the screenshot taken before the slide existed; the done check missed the empty slide. |

## Adding a Scenario

Put it under the level that fits (Simple, then harder ones in a new
section) with the same three lines (scenario, task, completion) and an
empty table. Keep the task in the language a person would type it and the
completion rule checkable on the screen.
