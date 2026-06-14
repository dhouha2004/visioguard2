import * as Speech from 'expo-speech';

import type { LanguageCode } from '@/i18n';
import { useSettingsStore } from '@/stores/settingsStore';

export type SpeechLocale = string;

export type SpeechVoiceConfig = {
  language: LanguageCode;
  locale: SpeechLocale;
  voiceIdentifier?: string;
};

export type SpeechVoiceOption = {
  identifier: string;
  name: string;
  language: string;
  quality: string;
  isDefault: boolean;
};

const DEFAULT_SPEECH_LANGUAGE: LanguageCode = 'fr';
const localeCache = new Map<LanguageCode, Promise<SpeechLocale>>();
const resolvedLocaleCache = new Map<LanguageCode, SpeechLocale>();
let availableVoicesTask: Promise<Speech.Voice[]> | null = null;
let availableVoicesCache: Speech.Voice[] | null = null;
type SpeechVoice = Speech.Voice & {
  isDefault?: boolean;
  notInstalled?: boolean;
};

function normalizeSpeechLanguage(language: string | undefined): string {
  return (language || '').trim().toLowerCase().replace(/_/g, '-');
}

function getFallbackLanguage(explicitFallback?: LanguageCode): LanguageCode {
  return explicitFallback ?? useSettingsStore.getState().settings.language ?? DEFAULT_SPEECH_LANGUAGE;
}

function getSpeechLocaleForLanguage(language: LanguageCode): SpeechLocale {
  switch (language) {
    case 'ar':
      return 'ar-SA';
    case 'en':
      return 'en-US';
    default:
      return 'fr-FR';
  }
}

export function resolveSpeechLanguage(
  languageHint?: string,
  fallbackLanguage?: LanguageCode
): LanguageCode {
  const normalized = normalizeSpeechLanguage(languageHint);
  if (!normalized) {
    return getFallbackLanguage(fallbackLanguage);
  }

  if (normalized === 'darija' || normalized === 'tunisian-arabic' || normalized.startsWith('ar')) {
    return 'ar';
  }

  if (normalized.startsWith('en')) {
    return 'en';
  }

  if (normalized.startsWith('fr')) {
    return 'fr';
  }

  return getFallbackLanguage(fallbackLanguage);
}

export function resolveSpeechLocale(
  languageHint?: string,
  fallbackLanguage?: LanguageCode
): SpeechLocale {
  return getSpeechLocaleForLanguage(resolveSpeechLanguage(languageHint, fallbackLanguage));
}

function getVoiceBaseLanguage(language: LanguageCode): string {
  switch (language) {
    case 'ar':
      return 'ar';
    case 'en':
      return 'en';
    default:
      return 'fr';
  }
}

async function getAvailableVoices(): Promise<Speech.Voice[]> {
  if (!availableVoicesTask) {
    availableVoicesTask = Speech.getAvailableVoicesAsync()
      .then((voices) => {
        availableVoicesCache = voices;
        return voices;
      })
      .catch(() => {
        availableVoicesCache = [];
        return [];
      });
  }

  return availableVoicesTask;
}

function isInstalledVoice(voice: Speech.Voice): boolean {
  return (voice as SpeechVoice).notInstalled !== true;
}

function normalizeSpeechLocale(locale: string | undefined): string {
  return (locale || '').trim().toLowerCase().replace(/_/g, '-');
}

function getMatchingVoices(voices: Speech.Voice[], language: LanguageCode): SpeechVoice[] {
  const baseLanguage = getVoiceBaseLanguage(language);
  return voices
    .filter(isInstalledVoice)
    .filter((voice) => normalizeSpeechLocale(voice.language).startsWith(baseLanguage));
}

function compareVoicePriority(a: SpeechVoice, b: SpeechVoice, language: LanguageCode): number {
  const normalizedFallbackLocale = normalizeSpeechLocale(getSpeechLocaleForLanguage(language));
  const score = (voice: SpeechVoice) => [
    Boolean(voice.isDefault) ? 0 : 1,
    normalizeSpeechLocale(voice.language) === normalizedFallbackLocale ? 0 : 1,
    voice.quality === Speech.VoiceQuality.Enhanced ? 0 : 1,
    normalizeSpeechLocale(voice.language).includes('-') ? 0 : 1,
    voice.name.toLowerCase(),
  ] as const;

  const aScore = score(a);
  const bScore = score(b);

  for (let index = 0; index < aScore.length; index += 1) {
    if (aScore[index] < bScore[index]) {
      return -1;
    }
    if (aScore[index] > bScore[index]) {
      return 1;
    }
  }

  return 0;
}

function selectSpeechLocale(voices: Speech.Voice[], language: LanguageCode): SpeechLocale {
  const fallbackLocale = getSpeechLocaleForLanguage(language);
  const normalizedFallbackLocale = normalizeSpeechLocale(fallbackLocale);
  const matchingVoices = getMatchingVoices(voices, language);

  if (!matchingVoices.length) {
    return fallbackLocale;
  }

  const defaultMatch = matchingVoices.find((voice) => Boolean((voice as SpeechVoice).isDefault));
  if (defaultMatch?.language) {
    return defaultMatch.language;
  }

  const exactMatch = matchingVoices.find(
    (voice) => normalizeSpeechLocale(voice.language) === normalizedFallbackLocale
  );
  if (exactMatch?.language) {
    return exactMatch.language;
  }

  const regionalMatch = matchingVoices.find((voice) =>
    normalizeSpeechLocale(voice.language).includes('-')
  );
  return regionalMatch?.language ?? matchingVoices[0]?.language ?? fallbackLocale;
}

function resolvePreferredVoiceIdentifier(
  voices: Speech.Voice[],
  language: LanguageCode,
  preferredVoiceIdentifier?: string | null
): string | undefined {
  if (!preferredVoiceIdentifier) {
    return undefined;
  }

  return getMatchingVoices(voices, language).find(
    (voice) => voice.identifier === preferredVoiceIdentifier
  )?.identifier;
}

async function getBestSpeechLocale(language: LanguageCode): Promise<SpeechLocale> {
  const cachedLocale = localeCache.get(language);
  if (cachedLocale) {
    return cachedLocale;
  }

  const nextLocale = getAvailableVoices()
    .then((voices) => {
      const locale = selectSpeechLocale(voices, language);
      resolvedLocaleCache.set(language, locale);
      return locale;
    })
    .catch(() => {
      const fallbackLocale = getSpeechLocaleForLanguage(language);
      resolvedLocaleCache.set(language, fallbackLocale);
      return fallbackLocale;
    });

  localeCache.set(language, nextLocale);
  return nextLocale;
}

function getCachedSpeechLocale(language: LanguageCode): SpeechLocale {
  const cachedLocale = resolvedLocaleCache.get(language);
  if (cachedLocale) {
    return cachedLocale;
  }

  if (availableVoicesCache) {
    const locale = selectSpeechLocale(availableVoicesCache, language);
    resolvedLocaleCache.set(language, locale);
    return locale;
  }

  const fallbackLocale = getSpeechLocaleForLanguage(language);
  resolvedLocaleCache.set(language, fallbackLocale);
  return fallbackLocale;
}

function getCachedPreferredVoiceIdentifier(
  language: LanguageCode,
  preferredVoiceIdentifier?: string | null
): string | undefined {
  if (!preferredVoiceIdentifier || !availableVoicesCache) {
    return undefined;
  }

  return resolvePreferredVoiceIdentifier(
    availableVoicesCache,
    language,
    preferredVoiceIdentifier
  );
}

export function getImmediateSpeechVoiceConfig(
  languageHint?: string,
  fallbackLanguage?: LanguageCode,
  preferredVoiceIdentifier?: string | null
): SpeechVoiceConfig {
  const language = resolveSpeechLanguage(languageHint, fallbackLanguage);
  const locale = getCachedSpeechLocale(language);
  const voiceIdentifier = getCachedPreferredVoiceIdentifier(language, preferredVoiceIdentifier);

  // Refresh the cached voice list opportunistically without blocking playback.
  void getAvailableVoices();

  return {
    language,
    locale,
    voiceIdentifier,
  };
}

export function primeSpeechVoiceConfig(
  languageHint?: string,
  fallbackLanguage?: LanguageCode,
  preferredVoiceIdentifier?: string | null
): Promise<SpeechVoiceConfig> {
  return getSpeechVoiceConfig(languageHint, fallbackLanguage, preferredVoiceIdentifier);
}

export async function getSpeechVoiceConfig(
  languageHint?: string,
  fallbackLanguage?: LanguageCode,
  preferredVoiceIdentifier?: string | null
): Promise<SpeechVoiceConfig> {
  const language = resolveSpeechLanguage(languageHint, fallbackLanguage);
  const locale = await getBestSpeechLocale(language);
  const voiceIdentifier = preferredVoiceIdentifier
    ? await getAvailableVoices()
        .then((voices) =>
          resolvePreferredVoiceIdentifier(voices, language, preferredVoiceIdentifier)
        )
        .catch(() => undefined)
    : undefined;

  return {
    language,
    locale,
    voiceIdentifier,
  };
}

export async function listSpeechVoices(
  languageHint?: string,
  fallbackLanguage?: LanguageCode
): Promise<SpeechVoiceOption[]> {
  const language = resolveSpeechLanguage(languageHint, fallbackLanguage);
  const voices = await getAvailableVoices();

  return getMatchingVoices(voices, language)
    .slice()
    .sort((a, b) => compareVoicePriority(a, b, language))
    .map((voice) => ({
      identifier: voice.identifier,
      name: voice.name,
      language: voice.language,
      quality: String(voice.quality),
      isDefault: Boolean(voice.isDefault),
    }));
}
