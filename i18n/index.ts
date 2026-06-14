import AsyncStorage from '@react-native-async-storage/async-storage';
import { I18nManager } from 'react-native';

import {
  isSupportedLanguage,
  languageLocales,
  translate,
  type LanguageCode,
  type TranslationOptions,
} from './translations';

export const LANGUAGE_KEY = 'visioguard.language';
const LEGACY_LANGUAGE_KEYS = ['visioguard_language'] as const;

export const RTL_LANGUAGES = new Set<LanguageCode>(['ar']);

type RtlManager = typeof I18nManager & {
  swapLeftAndRightInRTL?: (value: boolean) => void;
};

let activeLanguage: LanguageCode = 'fr';

export function getActiveLanguage(): LanguageCode {
  return activeLanguage;
}

export function getLanguageLocale(language: LanguageCode): string {
  return languageLocales[language] ?? languageLocales.en;
}

export function isRtlLanguage(lang: string | null | undefined): boolean {
  return isSupportedLanguage(lang) && RTL_LANGUAGES.has(lang);
}

function applyRtl(language: LanguageCode): void {
  const shouldUseRtl = isRtlLanguage(language);
  I18nManager.allowRTL(true);
  (I18nManager as RtlManager).swapLeftAndRightInRTL?.(true);
  if (I18nManager.isRTL !== shouldUseRtl) {
    I18nManager.forceRTL(shouldUseRtl);
  }
}

export async function setLanguage(lang: LanguageCode): Promise<void> {
  if (!isSupportedLanguage(lang)) {
    return;
  }

  activeLanguage = lang;
  applyRtl(lang);
  await AsyncStorage.multiSet([
    [LANGUAGE_KEY, lang],
    ...LEGACY_LANGUAGE_KEYS.map((key) => [key, lang] as [string, string]),
  ]);
}

export async function loadSavedLanguage(): Promise<LanguageCode | null> {
  const [saved, ...legacySavedValues] = await Promise.all([
    AsyncStorage.getItem(LANGUAGE_KEY),
    ...LEGACY_LANGUAGE_KEYS.map((key) => AsyncStorage.getItem(key)),
  ]);
  const legacySaved = legacySavedValues.find((value): value is LanguageCode =>
    isSupportedLanguage(value)
  );
  const language = isSupportedLanguage(saved)
    ? saved
    : legacySaved ?? null;

  if (language) {
    await setLanguage(language);
  }

  return language;
}

export function t(key: string, options?: TranslationOptions): string {
  return translate(key, options?.lng ?? activeLanguage, options);
}

const i18n = {
  get language() {
    return activeLanguage;
  },
  t,
  changeLanguage: setLanguage,
};

export default i18n;
export { translate };
export type { LanguageCode, TranslationOptions };
