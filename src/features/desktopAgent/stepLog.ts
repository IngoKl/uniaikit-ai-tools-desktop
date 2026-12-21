/**
 * What the pill's Details show about a finished Nibdive turn: its step log
 * with runs of the same line folded into one, and durations worded for
 * people. Pure, so it is easy to test.
 */

/** One row of the step log: a line and how often it came in a row. */
export interface StepRow {
  text: string;
  count: number;
}

/** Folds lines that repeat in a row („Klickt auf „Neue Folie““ seven times) into one row. */
export function foldSteps(lines: readonly string[]): StepRow[] {
  const rows: StepRow[] = [];
  for (const text of lines) {
    const last = rows.at(-1);
    if (last?.text === text) last.count += 1;
    else rows.push({ text, count: 1 });
  }
  return rows;
}

/**
 * A duration in milliseconds as people read it: „0,8 s“ and „19,5 s“ below
 * a minute, „4 min 13 s“ below an hour, „1 h 2 min“ above.
 */
export function formatDuration(ms: number, language: string): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (safe < 60_000) {
    const seconds = new Intl.NumberFormat(language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(safe / 1000);
    return `${seconds} s`;
  }
  const totalSeconds = Math.round(safe / 1000);
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}
