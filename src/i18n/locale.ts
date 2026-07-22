import { useMemo } from "react";
import { getLocale } from "./index";

export function useCollator(language: string) {
  const locale = getLocale(language);
  return useMemo(
    () => ({
      artistName: new Intl.Collator(locale, { numeric: true, sensitivity: "base" }),
      trackTitle: new Intl.Collator(locale, { numeric: true, sensitivity: "base" }),
    }),
    [locale],
  );
}
