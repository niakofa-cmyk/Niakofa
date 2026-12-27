import { useCallback } from "react";
import { useTranslation } from "react-i18next";

/** Marks English text that is translated later, where it is rendered. */
export const k = (english: string): string => english;

export type Translate = (english: string, values?: Record<string, string | number>) => string;

export function useBasics(): Translate {
  const { t } = useTranslation("basics");
  return useCallback<Translate>(
    (english, values) => t(english, { ns: "basics", keySeparator: false, nsSeparator: false, defaultValue: english, ...values }) as string,
    [t],
  );
}
