/** The strings of a window without an account: in the account's language, as the core tells it. */
import type { i18n } from "i18next";
import { createI18n, isLocale } from "@/i18n";
import { onWindowLanguage, openedLanguage } from "@/platform/windowLanguage";

export async function createWindowI18n(label: string): Promise<i18n> {
  const opened = openedLanguage();
  const instance = await createI18n(isLocale(opened) ? opened : undefined);
  onWindowLanguage(label, (lang) => {
    if (isLocale(lang) && instance.language !== lang) void instance.changeLanguage(lang);
  });
  return instance;
}
