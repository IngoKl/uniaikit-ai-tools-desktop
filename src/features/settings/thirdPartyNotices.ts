/**
 * The speech models, speech libraries and fonts the app ships or downloads,
 * listed under Einstellungen › Über. Names and licenses are not translated.
 * The license texts of these and of every library in the app are in the file
 * `scripts/third-party-notices.mjs` writes, which also reads this list: a new
 * entry needs its text named in `scripts/notices/components.json`.
 */
export interface Notice {
  name: string;
  /** Who made it. */
  by: string;
  /** SPDX identifier. */
  license: string;
  url: string;
}

export const THIRD_PARTY_NOTICES: readonly Notice[] = [
  {
    name: "Parakeet TDT 0.6B (Sprachmodell, Ultra-Feinabstimmung)",
    by: "NVIDIA; Ultra-Variante: Moondream",
    license: "CC-BY-4.0",
    url: "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3",
  },
  {
    name: "sherpa-onnx",
    by: "k2-fsa / Next-gen Kaldi",
    license: "Apache-2.0",
    url: "https://github.com/k2-fsa/sherpa-onnx",
  },
  {
    name: "ONNX Runtime",
    by: "Microsoft",
    license: "MIT",
    url: "https://github.com/microsoft/onnxruntime",
  },
  {
    name: "Silero VAD",
    by: "Silero Team",
    license: "MIT",
    url: "https://github.com/snakers4/silero-vad",
  },
  {
    name: "Hanken Grotesk, Instrument Serif, Fraunces, JetBrains Mono",
    by: "Google Fonts",
    license: "OFL-1.1",
    url: "https://openfontlicense.org",
  },
];
