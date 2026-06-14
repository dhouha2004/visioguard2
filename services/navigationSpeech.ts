import { primeSpeechEngine } from '@/services/accessibility';
import {
  getImmediateSpeechVoiceConfig,
  primeSpeechVoiceConfig,
} from '@/services/speechVoices';
import { useSettingsStore } from '@/stores/settingsStore';
import * as Speech from 'expo-speech';
import { Platform } from 'react-native';

type SpeakNavigationOptions = {
  interrupt?: boolean;
  pitch?: number;
  priority?: NavigationSpeechPriority;
  rate?: number;
};

export type NavigationSpeechPriority = 'low' | 'normal' | 'high' | 'critical';

type QueuedNavigationCue = {
  languageHint?: string;
  options: SpeakNavigationOptions;
  resolve: (accepted: boolean) => void;
  text: string;
};

const RECENT_DUPLICATE_WINDOW_MS = 1200;
const QUEUED_CUE_POLL_MS = 250;
let latestSpeechToken = 0;
let activeSpeechToken = 0;
let activeCueKey = '';
let activeCuePriority = 0;
let queuedCue: QueuedNavigationCue | null = null;
let queuedCueDrainTimer: ReturnType<typeof setTimeout> | null = null;
let lastCompletedCue: { at: number; key: string } | null = null;

function normalizeCueKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getCuePriorityValue(priority: NavigationSpeechPriority | undefined): number {
  switch (priority) {
    case 'critical':
      return 4;
    case 'high':
      return 3;
    case 'low':
      return 1;
    default:
      return 2;
  }
}

function clearQueuedCue(accepted: boolean): void {
  if (queuedCueDrainTimer) {
    clearTimeout(queuedCueDrainTimer);
    queuedCueDrainTimer = null;
  }

  if (!queuedCue) {
    return;
  }

  const pendingCue = queuedCue;
  queuedCue = null;
  pendingCue.resolve(accepted);
}

function settleActiveCue(speechToken: number, completed: boolean): void {
  if (activeSpeechToken !== speechToken) {
    return;
  }

  const completedCueKey = activeCueKey;
  activeSpeechToken = 0;
  activeCueKey = '';
  activeCuePriority = 0;

  if (completed && completedCueKey) {
    lastCompletedCue = {
      at: Date.now(),
      key: completedCueKey,
    };
  }

  const pendingCue = queuedCue;
  queuedCue = null;
  if (queuedCueDrainTimer) {
    clearTimeout(queuedCueDrainTimer);
    queuedCueDrainTimer = null;
  }

  if (pendingCue) {
    void startQueuedCue(pendingCue);
  }
}

async function drainQueuedCueIfReady(): Promise<void> {
  if (!queuedCue || activeSpeechToken !== 0) {
    return;
  }

  const currentlySpeaking = await Speech.isSpeakingAsync().catch(() => false);
  if (currentlySpeaking) {
    scheduleQueuedCueDrain();
    return;
  }

  const pendingCue = queuedCue;
  queuedCue = null;
  await startQueuedCue(pendingCue);
}

function scheduleQueuedCueDrain(): void {
  if (queuedCueDrainTimer || !queuedCue) {
    return;
  }

  queuedCueDrainTimer = setTimeout(() => {
    queuedCueDrainTimer = null;
    void drainQueuedCueIfReady();
  }, QUEUED_CUE_POLL_MS);
}

async function startQueuedCue(cue: QueuedNavigationCue): Promise<boolean> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.tts_enabled) {
    cue.resolve(false);
    return false;
  }

  const speechToken = latestSpeechToken + 1;
  latestSpeechToken = speechToken;
  activeSpeechToken = speechToken;
  activeCueKey = normalizeCueKey(cue.text);
  activeCuePriority = getCuePriorityValue(cue.options.priority);
  if (queuedCueDrainTimer) {
    clearTimeout(queuedCueDrainTimer);
    queuedCueDrainTimer = null;
  }

  try {
    const { language, locale } = getImmediateSpeechVoiceConfig(cue.languageHint, settings.language);
    void primeSpeechEngine(language);
    void primeSpeechVoiceConfig(cue.languageHint, settings.language);

    Speech.speak(cue.text, {
      language: locale,
      pitch: cue.options.pitch ?? 1.03,
      rate: cue.options.rate ?? (Platform.OS === 'android' ? 0.92 : 0.88),
      volume: 1,
      onDone: () => {
        settleActiveCue(speechToken, true);
      },
      onError: () => {
        settleActiveCue(speechToken, false);
      },
      onStopped: () => {
        settleActiveCue(speechToken, false);
      },
    });

    cue.resolve(true);
    return true;
  } catch {
    settleActiveCue(speechToken, false);
    cue.resolve(false);
    return false;
  }
}

export async function speakNavigationCue(
  text: string,
  languageHint?: string,
  options: SpeakNavigationOptions = {}
): Promise<boolean> {
  const settings = useSettingsStore.getState().settings;
  const trimmedText = text.trim();
  if (!settings.tts_enabled || !trimmedText) {
    return false;
  }

  const cueKey = normalizeCueKey(trimmedText);
  const cuePriority = getCuePriorityValue(options.priority);

  try {
    if (options.interrupt) {
      clearQueuedCue(false);
      await Speech.stop().catch(() => undefined);
      return startQueuedCue({
        languageHint,
        options,
        resolve: () => undefined,
        text: trimmedText,
      });
    }

    const currentlySpeaking =
      activeSpeechToken !== 0 || (await Speech.isSpeakingAsync().catch(() => false));
    const isRecentDuplicate =
      lastCompletedCue?.key === cueKey &&
      Date.now() - lastCompletedCue.at <= RECENT_DUPLICATE_WINDOW_MS;

    if (!currentlySpeaking && !queuedCue && !isRecentDuplicate) {
      return startQueuedCue({
        languageHint,
        options,
        resolve: () => undefined,
        text: trimmedText,
      });
    }

    if (
      activeCueKey === cueKey ||
      (queuedCue ? normalizeCueKey(queuedCue.text) === cueKey : false) ||
      isRecentDuplicate
    ) {
      return false;
    }

    return await new Promise<boolean>((resolve) => {
      const incomingCue: QueuedNavigationCue = {
        languageHint,
        options,
        resolve,
        text: trimmedText,
      };

      if (!queuedCue) {
        queuedCue = incomingCue;
        scheduleQueuedCueDrain();
        return;
      }

      const queuedPriority = getCuePriorityValue(queuedCue.options.priority);
      if (cuePriority >= queuedPriority) {
        clearQueuedCue(false);
        queuedCue = incomingCue;
        scheduleQueuedCueDrain();
        return;
      }

      resolve(false);
    });
  } catch {
    return false;
  }
}

export async function stopNavigationCue(): Promise<void> {
  clearQueuedCue(false);
  activeSpeechToken = 0;
  activeCueKey = '';
  activeCuePriority = 0;
  try {
    await Speech.stop();
  } catch {
    // Navigation speech is best-effort.
  }
}
