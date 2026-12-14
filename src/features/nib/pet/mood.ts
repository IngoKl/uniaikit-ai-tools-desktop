/**
 * Nib's look on the desktop: the skin's sprites, and the mood as the web's
 * nav mascot has it (`nib-idle.js` on the platform): excited while someone
 * is at the PC, „meh“ after a few quiet minutes, tired after longer;
 * confused for a moment when poked or when a run failed.
 */
import cyberConfused from "@/assets/nib/cyber/confused.png";
import cyberExcited from "@/assets/nib/cyber/excited.png";
import cyberMeh from "@/assets/nib/cyber/meh.png";
import cyberTired from "@/assets/nib/cyber/tired.png";
import confused from "@/assets/nib/default/confused.png";
import excited from "@/assets/nib/default/excited.png";
import meh from "@/assets/nib/default/meh.png";
import tired from "@/assets/nib/default/tired.png";
import summerConfused from "@/assets/nib/summer/confused.png";
import summerExcited from "@/assets/nib/summer/excited.png";
import summerMeh from "@/assets/nib/summer/meh.png";
import summerTired from "@/assets/nib/summer/tired.png";

export type NibMood = "excited" | "meh" | "tired" | "confused";

type Sprites = Record<NibMood, string>;

const STANDARD: Sprites = { excited, meh, tired, confused };
const SKINS: Record<string, Sprites> = {
  cyber: { excited: cyberExcited, meh: cyberMeh, tired: cyberTired, confused: cyberConfused },
  summer: { excited: summerExcited, meh: summerMeh, tired: summerTired, confused: summerConfused },
};

/** The sprites of `skin`; an unknown or missing one is the standard Nib. */
export function spritesFor(skin: string | null): Sprites {
  return (skin !== null && SKINS[skin]) || STANDARD;
}

/** The web mascot's thresholds. */
export const MEH_AFTER_SECONDS = 3 * 60;
export const TIRED_AFTER_SECONDS = 10 * 60;
/** How long a poke keeps Nib confused. */
export const POKE_MS = 1600;
/** How often the window asks how long the PC has been quiet. */
export const IDLE_POLL_MS = 20_000;

/** The mood for the time nobody moved the mouse. */
export function moodForIdle(idleSeconds: number): NibMood {
  if (idleSeconds >= TIRED_AFTER_SECONDS) return "tired";
  if (idleSeconds >= MEH_AFTER_SECONDS) return "meh";
  return "excited";
}

/** `mm:ss` for a countdown. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return `${String(minutes).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}
