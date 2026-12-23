/**
 * UI strings. German („Du“) is the default; English follows the platform
 * setting of the person (`Me.user.locale`).
 *
 * Keys are type-checked against `de.json` (see `i18next.d.ts`), and a test
 * keeps `en.json` in step with it.
 */
import i18next, { type i18n } from "i18next";
import { initReactI18next } from "react-i18next";
import de from "./locales/de.json";
import en from "./locales/en.json";

export const SUPPORTED_LOCALES = ["de", "en"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "de";

export const resources = {
  de: { translation: de },
  en: { translation: en },
} as const;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export async function createI18n(locale: Locale = DEFAULT_LOCALE): Promise<i18n> {
  const instance = i18next.createInstance();
  // Screen readers pronounce the window in this language. Emitted by `init` too.
  instance.on("languageChanged", (language) => {
    document.documentElement.lang = language;
  });
  await instance.use(initReactI18next).init({
    resources,
    lng: locale,
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: SUPPORTED_LOCALES,
    interpolation: { escapeValue: false }, // React escapes.
    returnNull: false,
  });
  return instance;
}
