import * as Speech from 'expo-speech';

import {
  getImmediateSpeechVoiceConfig,
  primeSpeechVoiceConfig,
  resolveSpeechLocale,
} from '@/services/speechVoices';

export const initVoices = async (lang = 'fr'): Promise<void> => {
  await primeSpeechVoiceConfig(lang, 'fr').catch(() => undefined);
};

export const speak = async (text: string, lang: string): Promise<void> => {
  await Speech.stop().catch(() => undefined);
  const fallbackLocale = resolveSpeechLocale(lang, 'fr');

  try {
    const { locale } = getImmediateSpeechVoiceConfig(lang, 'fr');
    void primeSpeechVoiceConfig(lang, 'fr');
    Speech.speak(text, {
      language: locale || fallbackLocale,
      rate: 0.85,
      pitch: 1,
      onError: () => {
        Speech.speak(text, { language: fallbackLocale, rate: 0.85, pitch: 1 });
      },
    });
  } catch {
    Speech.speak(text, { language: fallbackLocale, rate: 0.85, pitch: 1 });
  }
};
