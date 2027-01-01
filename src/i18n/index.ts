import { useCallback } from "react";
import { translations, type SupportedLanguage, type TranslationKey } from "./translations/index.ts";

export type { SupportedLanguage, TranslationKey };

export function getLocale(language: string): string {
  return language === "en" ? "en" : "zh-CN";
}

export function translate(
  language: string,
  key: TranslationKey,
  values?: Record<string, string | number>,
): string {
  const map = translations[language as SupportedLanguage] ?? translations["zh-CN"];
  let text: string = map[key] ?? translations["zh-CN"][key] ?? key;
  if (values) {
    text = text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) =>
      String(values[name] ?? `{{${name}}}`),
    );
  }
  return text;
}

export function useTranslation(language: string) {
  const t = useCallback(
    (key: TranslationKey, values?: Record<string, string | number>) =>
      translate(language, key, values),
    [language],
  );
  return { t, language };
}
