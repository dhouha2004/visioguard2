import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { Platform, Vibration } from 'react-native';
import type { LanguageCode } from '../i18n';
import {
  hasTranslationKey,
  translate,
  type TranslationOptions,
} from '../i18n/translations';
import {
  getImmediateSpeechVoiceConfig,
  getSpeechVoiceConfig,
  primeSpeechVoiceConfig,
  resolveSpeechLanguage,
  resolveSpeechLocale,
} from './speechVoices';
import { useSettingsStore } from '../stores/settingsStore';

type HapticImpactTone = 'light' | 'medium' | 'heavy';
const STARTUP_TTS_WARMUP_TEXT = '\u200B';
const primedSpeechLanguages = new Set<LanguageCode>();
const speechPrimeTasks = new Map<LanguageCode, Promise<void>>();

async function warmupSpeechPlayback(languageHint?: string): Promise<void> {
  const { locale } = await getSpeechVoiceConfig(languageHint);

  try {
    await Speech.getAvailableVoicesAsync();
  } catch {
    // Voice discovery is best-effort.
  }

  if (Platform.OS === 'web') {
    return;
  }

  try {
    const currentlySpeaking = await Speech.isSpeakingAsync();
    if (currentlySpeaking) {
      return;
    }
  } catch {
    // Speech status is best-effort.
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(finish, 350);

    try {
      Speech.speak(STARTUP_TTS_WARMUP_TEXT, {
        language: locale,
        pitch: 1,
        rate: 1,
        onDone: finish,
        onStopped: finish,
        onError: finish,
      });
    } catch {
      finish();
    }
  });
}

export function primeSpeechEngine(languageHint?: string): Promise<void> {
  const fallbackLanguage = useSettingsStore.getState().settings.language;
  const language = resolveSpeechLanguage(languageHint, fallbackLanguage);

  if (primedSpeechLanguages.has(language)) {
    return Promise.resolve();
  }

  const existingTask = speechPrimeTasks.get(language);
  if (existingTask) {
    return existingTask;
  }

  const task = warmupSpeechPlayback(language)
    .then(() => {
      primedSpeechLanguages.add(language);
    })
    .finally(() => {
      speechPrimeTasks.delete(language);
    });

  speechPrimeTasks.set(language, task);
  return task;
}

export async function speak(
  textKeyOrText: string,
  lang?: string,
  options?: TranslationOptions
): Promise<void> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.tts_enabled) return;

  const translationLanguage = resolveSpeechLanguage(lang, settings.language);
  const text = hasTranslationKey(textKeyOrText, translationLanguage)
    ? translate(textKeyOrText, translationLanguage, options)
    : textKeyOrText;

  void primeSpeechEngine(translationLanguage);
  const { locale } = getImmediateSpeechVoiceConfig(translationLanguage, settings.language);
  void primeSpeechVoiceConfig(translationLanguage, settings.language);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    const timeout = setTimeout(finish, Platform.OS === 'web' ? 800 : 10000);

    try {
      Speech.speak(text, {
        language: locale || resolveSpeechLocale(translationLanguage, settings.language),
        pitch: 1.03,
        rate: 0.92,
        volume: 1,
        onDone: finish,
        onStopped: finish,
        onError: finish,
      });
    } catch {
      finish();
    }
  });
}

export function stopSpeaking(): void {
  Speech.stop();
}

void primeSpeechEngine();

export async function hapticFeedback(type: 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' = 'medium'): Promise<void> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.haptics_enabled) return;

  try {
    switch (type) {
      case 'light':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        break;
      case 'medium':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        break;
      case 'heavy':
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
        break;
      case 'success':
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        break;
      case 'warning':
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        break;
      case 'error':
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        break;
    }
  } catch {
    // Haptics are best-effort, especially on web.
  }
}

function countVibrationPulses(pattern: number[]): number {
  return pattern.filter((duration, index) => index > 0 && index % 2 === 1 && duration > 0).length;
}

function resolveImpactStyle(tone: HapticImpactTone): Haptics.ImpactFeedbackStyle {
  switch (tone) {
    case 'light':
      return Haptics.ImpactFeedbackStyle.Light;
    case 'medium':
      return Haptics.ImpactFeedbackStyle.Medium;
    default:
      return Haptics.ImpactFeedbackStyle.Heavy;
  }
}

function vibratePattern(pattern: number[]): void {
  if (Platform.OS === 'web') {
    return;
  }

  Vibration.cancel();
  Vibration.vibrate(pattern);
}

async function playImpactSequence(tone: HapticImpactTone, pulseCount: number): Promise<void> {
  for (let index = 0; index < pulseCount; index += 1) {
    await Haptics.impactAsync(resolveImpactStyle(tone));
    await new Promise((resolve) => setTimeout(resolve, 90));
  }
}

export async function hapticVibrateExact(
  pattern: number[] = [0, 100, 100, 100],
  tone: HapticImpactTone = 'heavy'
): Promise<void> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.haptics_enabled) return;

  try {
    vibratePattern(pattern);
  } catch {
    // Native vibration is best-effort.
  }

  try {
    await playImpactSequence(tone, countVibrationPulses(pattern));
  } catch {
    // Haptics are best-effort.
  }
}

export async function hapticVibrate(pattern: number[] = [0, 100, 100, 100]): Promise<void> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.haptics_enabled) return;

  try {
    vibratePattern(pattern);
  } catch {
    // Native vibration is best-effort.
  }

  try {
    await playImpactSequence('heavy', Math.max(3, countVibrationPulses(pattern)));
  } catch {
    // Haptics are best-effort.
  }
}

export async function startRepeatingHapticVibration(
  pattern: number[] = [0, 300, 120, 320]
): Promise<void> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.haptics_enabled) return;

  try {
    if (Platform.OS !== 'web') {
      Vibration.cancel();
      Vibration.vibrate(pattern, true);
    }
  } catch {
    // Native repeating vibration is best-effort.
  }

  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  } catch {
    // Haptics are best-effort.
  }
}

export function stopHapticVibration(): void {
  try {
    if (Platform.OS !== 'web') {
      Vibration.cancel();
    }
  } catch {
    // Native vibration stop is best-effort.
  }
}
