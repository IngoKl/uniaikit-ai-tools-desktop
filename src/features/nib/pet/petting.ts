/**
 * Petting: the mouse stroking back and forth over Nib. A stroke is a turn
 * of horizontal direction after at least `MIN_SWING` pixels; `STROKES`
 * strokes within `WINDOW_MS` are a pet.
 */
const MIN_SWING = 6;
const STROKES = 4;
const WINDOW_MS = 1500;

export class PettingDetector {
  private anchor: number | null = null;
  private direction = 0;
  private turns: number[] = [];

  /** Feeds a pointer position; `true` when this move completes a pet. */
  move(x: number, at: number): boolean {
    if (this.anchor === null) {
      this.anchor = x;
      return false;
    }
    const delta = x - this.anchor;
    if (Math.abs(delta) < MIN_SWING) return false;
    const direction = Math.sign(delta);
    this.anchor = x;
    if (direction === this.direction) return false;
    const turned = this.direction !== 0;
    this.direction = direction;
    if (!turned) return false;
    this.turns = [...this.turns.filter((t) => at - t <= WINDOW_MS), at];
    if (this.turns.length < STROKES) return false;
    this.reset();
    return true;
  }

  reset(): void {
    this.anchor = null;
    this.direction = 0;
    this.turns = [];
  }
}
