import zhCN from "./zh-CN";
import en from "./en";

export const translations = {
  "zh-CN": zhCN,
  en,
} as const;

export type SupportedLanguage = keyof typeof translations;
export type TranslationKey = keyof typeof translations["zh-CN"];
