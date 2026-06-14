import { getLocales } from 'expo-localization';

import {
  isSupportedLanguage,
  type LanguageCode,
} from '@/i18n/translations';

function normalizeLanguageCandidate(value: string | null | undefined): LanguageCode | null {
  const normalized = value?.trim().toLowerCase().replace(/_/g, '-') ?? '';
  if (!normalized) {
    return null;
  }

  if (normalized === 'darija' || normalized === 'tunisian-arabic' || normalized.startsWith('ar')) {
    return 'ar';
  }
  if (normalized.startsWith('fr')) {
    return 'fr';
  }
  if (normalized.startsWith('en')) {
    return 'en';
  }

  return null;
}

export function resolveCallLanguage(preferredLanguage?: string | null): LanguageCode {
  const preferred = normalizeLanguageCandidate(preferredLanguage);

  try {
    const locales = getLocales();
    for (const locale of locales) {
      const detected =
        normalizeLanguageCandidate(locale.languageTag) ??
        normalizeLanguageCandidate(locale.languageCode);

      if (detected) {
        return detected;
      }
    }
  } catch {
    // Device locale lookup is best-effort.
  }

  if (preferred && isSupportedLanguage(preferred)) {
    return preferred;
  }

  return 'fr';
}
