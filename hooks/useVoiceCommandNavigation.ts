import { api } from '@/services/apiClient';
import { hapticFeedback, speak, stopSpeaking } from '@/services/accessibility';
import { type AppLanguage } from '@/stores/settingsStore';
import {
  findBestVoiceCommandMatch,
  normalizeSpokenPhrase,
  type VoiceCommandDescriptor,
  type VoiceCommandMatch,
} from '@/utils/voiceCommandMatcher';
import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type RecordingOptions,
  type RecordingStatus,
} from 'expo-audio';
import { File } from 'expo-file-system';
import * as Speech from 'expo-speech';
import { Platform } from 'react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useVoiceTranscription } from './useVoiceTranscription';

const MIN_RECORDED_AUDIO_BYTES = 100;
const MIN_RECORDED_AUDIO_DURATION_MS = 400;
const MIN_PUSH_TO_TALK_RECORDED_AUDIO_DURATION_MS = 220;
const MAX_CONTINUOUS_COMMAND_RECORDING_MS = 4800;
const CONTINUOUS_SPEECH_START_TIMEOUT_MS = 3200;
const CONTINUOUS_SILENCE_AFTER_SPEECH_MS = 850;
const POLL_INTERVAL_MS = 120;
const LOOP_IDLE_DELAY_MS = 360;
const HELP_PROMPT_COOLDOWN_MS = 9000;
const ERROR_PROMPT_COOLDOWN_MS = 12000;
const ERROR_RETRY_DELAY_MS = 1600;
const RECORDER_STOP_SETTLE_MS = 120;
const SPEECH_GUARD_DELAY_MS = 160;
const AUDIO_MODE_OPERATION_TIMEOUT_MS = 2200;
const RECORDER_PREPARE_TIMEOUT_MS = 3200;
const RECORDER_STOP_TIMEOUT_MS = 2200;
const VOICE_METERING_FLOOR_DB = -60;
const VOICE_PRESENCE_THRESHOLD = 0.1;
const HIGH_CONFIDENCE_LOCAL_MATCH_THRESHOLD = 0.9;
const CONTINUOUS_VOICE_COMMAND_MATCH_THRESHOLD = 0.86;
const CONTINUOUS_VOICE_COMMAND_HELP_THRESHOLD = 0.58;
const PUSH_TO_TALK_VOICE_COMMAND_MATCH_THRESHOLD = 0.78;
const PUSH_TO_TALK_VOICE_COMMAND_HELP_THRESHOLD = 0.46;
const INTENT_MATCH_THRESHOLD = 0.24;
const INTENT_CLASSIFICATION_TIMEOUT_MS = 700;
const PERMISSION_BLOCKED_ERROR = '__voice_command_permission_blocked__';

const VOICE_COMMAND_RECORDING_OPTIONS: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 64000,
  isMeteringEnabled: true,
  android: {
    extension: '.m4a',
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
    audioSource: 'voice_recognition',
  },
  ios: {
    extension: '.m4a',
    sampleRate: 16000,
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.HIGH,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {
    mimeType: 'audio/webm',
    bitsPerSecond: 64000,
  },
};

export type VoiceCommandNavigationAction = {
  confirmation: string;
  id: string;
  intentAliases?: readonly string[];
  onMatch: () => void | Promise<void>;
  phrases: readonly string[];
};

export type VoiceCommandNavigationMode = 'continuous' | 'manual';

type VoiceCommandNavigationCopy = {
  commandNotRecognized: string;
  listening: string;
  microphoneBusy: string;
  microphoneRequired: string;
  paused: string;
  processing: string;
  repeatPrompt: string;
  ready: string;
  voiceDetected: string;
};

type UseVoiceCommandNavigationOptions = {
  commands: readonly VoiceCommandNavigationAction[];
  enabled: boolean;
  helpPrompt?: string;
  language: AppLanguage;
  mode?: VoiceCommandNavigationMode;
};

type UseVoiceCommandNavigationResult = {
  error: string | null;
  isListening: boolean;
  isProcessing: boolean;
  isSpeechDetected: boolean;
  lastMatchedCommandId: string | null;
  lastTranscript: string;
  startPushToTalk: () => Promise<void>;
  statusMessage: string;
  stopPushToTalk: () => Promise<void>;
};

type RecordingStatusSnapshot = {
  url: string | null;
};

type RecorderStateSnapshot = {
  durationMillis: number;
  metering?: number;
  url: string | null;
};

type VoiceIntentApiResponse = {
  confidence?: number;
  result?: {
    extracted_params?: Record<string, unknown>;
    intent?: string;
  };
};

type IntentResolution = {
  confidence: number;
  intent: string;
};

type ResolvedVoiceCommand = {
  command: VoiceCommandNavigationAction;
  confidence: number;
  localMatch: VoiceCommandMatch<VoiceCommandNavigationAction> | null;
  source: 'intent' | 'local';
};

function getVoiceCommandMatchThreshold(mode: VoiceCommandNavigationMode): number {
  return mode === 'manual'
    ? PUSH_TO_TALK_VOICE_COMMAND_MATCH_THRESHOLD
    : CONTINUOUS_VOICE_COMMAND_MATCH_THRESHOLD;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;

  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeout));
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const maybeError = error as { name?: unknown };
  if (maybeError.name === 'AbortError') {
    return true;
  }

  return typeof DOMException !== 'undefined' && error instanceof DOMException;
}

function normalizeRecorderMetering(metering: number | undefined): number {
  if (typeof metering !== 'number' || Number.isNaN(metering)) {
    return 0;
  }

  const clamped = Math.min(0, Math.max(VOICE_METERING_FLOOR_DB, metering));
  return (clamped - VOICE_METERING_FLOOR_DB) / Math.abs(VOICE_METERING_FLOOR_DB);
}

function countWords(value: string): number {
  const normalized = normalizeSpokenPhrase(value);
  return normalized ? normalized.split(' ').filter(Boolean).length : 0;
}

function isIgnorableTranscriptionError(error: unknown): boolean {
  if (!(error instanceof Error) || !error.message) {
    return false;
  }

  const normalizedMessage = error.message.trim().toLowerCase();
  return (
    normalizedMessage.includes('empty transcription') ||
    normalizedMessage.includes('empty transcript') ||
    normalizedMessage.includes('no audio was captured') ||
    normalizedMessage.includes('no audio captured') ||
    normalizedMessage.includes('no clear speech was detected') ||
    normalizedMessage.includes('file empty or too short') ||
    normalizedMessage.includes('uploaded audio did not contain usable speech') ||
    normalizedMessage.includes('did not contain usable speech') ||
    normalizedMessage.includes('voice not detected') ||
    normalizedMessage.includes('aucune parole claire') ||
    normalizedMessage.includes('aucun audio')
  );
}

function createVoiceCommandCopy(
  language: AppLanguage,
  helpPrompt: string | undefined,
  mode: VoiceCommandNavigationMode
): VoiceCommandNavigationCopy {
  const safeHelpPrompt = helpPrompt?.trim();
  const readyMessage =
    mode === 'manual'
      ? {
          ar: '\u0627\u0636\u063a\u0637 \u0645\u0637\u0648\u0644\u0627\u064b \u0639\u0644\u0649 \u0632\u0631 \u0627\u0644\u0645\u064a\u0643\u0631\u0648\u0641\u0648\u0646 \u0623\u062b\u0646\u0627\u0621 \u0627\u0644\u062d\u062f\u064a\u062b\u060c \u062b\u0645 \u0627\u0631\u0641\u0639 \u0625\u0635\u0628\u0639\u0643.',
          en: 'Hold the microphone button while speaking, then release.',
          fr: 'Maintenez le bouton microphone pendant que vous parlez, puis relachez.',
        }
      : {
          ar: '\u0627\u0644\u062a\u062d\u0643\u0645 \u0627\u0644\u0635\u0648\u062a\u064a \u0627\u0644\u0643\u0627\u0645\u0644 \u062c\u0627\u0647\u0632.',
          en: 'Hands-free voice control is ready.',
          fr: 'Controle vocal mains libres pret.',
        };
  const listeningMessage =
    mode === 'manual'
      ? {
          ar: '\u0623\u0633\u062a\u0645\u0639 \u0645\u0627 \u062f\u0627\u0645 \u0632\u0631 \u0627\u0644\u0645\u064a\u0643\u0631\u0648\u0641\u0648\u0646 \u0645\u0636\u063a\u0648\u0637\u0627\u064b.',
          en: 'Listening while the microphone button is pressed.',
          fr: 'J ecoute tant que le bouton microphone reste appuye.',
        }
      : {
          ar: '\u0623\u0633\u062a\u0645\u0639 \u0644\u0623\u0645\u0631 \u0635\u0648\u062a\u064a.',
          en: 'Listening for a voice command.',
          fr: "J'ecoute une commande vocale.",
        };
  const voiceDetectedMessage =
    mode === 'manual'
      ? {
          ar: '\u062a\u0645 \u0627\u0643\u062a\u0634\u0627\u0641 \u0627\u0644\u0635\u0648\u062a. \u0627\u0631\u0641\u0639 \u0625\u0635\u0628\u0639\u0643 \u0644\u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0623\u0645\u0631.',
          en: 'Speech detected. Release to run the command.',
          fr: 'Voix detectee. Relachez pour lancer la commande.',
        }
      : {
          ar: '\u062a\u0645 \u0627\u0643\u062a\u0634\u0627\u0641 \u0627\u0644\u0635\u0648\u062a. \u062c\u0627\u0631\u064d \u0627\u0644\u062a\u062d\u0644\u064a\u0644.',
          en: 'Voice detected. Processing soon.',
          fr: 'Voix detectee. Analyse en cours.',
        };

  switch (language) {
    case 'ar':
      return {
        commandNotRecognized: safeHelpPrompt
          ? `\u0644\u0645 \u0623\u0641\u0647\u0645 \u0627\u0644\u0623\u0645\u0631. \u064a\u0631\u062c\u0649 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649. ${safeHelpPrompt}`
          : '\u0644\u0645 \u0623\u0641\u0647\u0645 \u0627\u0644\u0623\u0645\u0631. \u064a\u0631\u062c\u0649 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649.',
        listening: listeningMessage.ar,
        microphoneBusy:
          '\u0627\u0644\u0645\u064a\u0643\u0631\u0648\u0641\u0648\u0646 \u064a\u0633\u062a\u063a\u0631\u0642 \u0648\u0642\u062a\u0627\u064b \u0637\u0648\u064a\u0644\u0627\u064b. \u0627\u0631\u0641\u0639 \u0625\u0635\u0628\u0639\u0643 \u062b\u0645 \u062d\u0627\u0648\u0644 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649.',
        microphoneRequired:
          '\u0625\u0630\u0646 \u0627\u0644\u0645\u064a\u0643\u0631\u0648\u0641\u0648\u0646 \u0645\u0637\u0644\u0648\u0628 \u0644\u0644\u062a\u062d\u0643\u0645 \u0627\u0644\u0635\u0648\u062a\u064a.',
        paused:
          '\u062a\u0645 \u0625\u064a\u0642\u0627\u0641 \u0627\u0644\u062a\u062d\u0643\u0645 \u0627\u0644\u0635\u0648\u062a\u064a \u0645\u0624\u0642\u062a\u0627\u064b.',
        processing:
          '\u062c\u0627\u0631\u064d \u062a\u062d\u0644\u064a\u0644 \u0627\u0644\u0623\u0645\u0631 \u0627\u0644\u0635\u0648\u062a\u064a.',
        repeatPrompt:
          '\u0644\u0645 \u0623\u0641\u0647\u0645 \u0627\u0644\u0623\u0645\u0631. \u064a\u0631\u062c\u0649 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629 \u0645\u0631\u0629 \u0623\u062e\u0631\u0649.',
        ready: readyMessage.ar,
        voiceDetected: voiceDetectedMessage.ar,
      };
    case 'en':
      return {
        commandNotRecognized: safeHelpPrompt
          ? `I did not understand the command. Please try again. ${safeHelpPrompt}`
          : 'I did not understand the command. Please try again.',
        listening: listeningMessage.en,
        microphoneBusy:
          'The microphone is taking too long to respond. Release and try again.',
        microphoneRequired: 'Microphone permission is required for voice commands.',
        paused: 'Voice commands paused.',
        processing: 'Analyzing your voice command.',
        repeatPrompt: 'I did not understand the command. Please try again.',
        ready: readyMessage.en,
        voiceDetected: voiceDetectedMessage.en,
      };
    default:
      return {
        commandNotRecognized: safeHelpPrompt
          ? `Je n'ai pas compris la commande. Veuillez reessayer. ${safeHelpPrompt}`
          : "Je n'ai pas compris la commande. Veuillez reessayer.",
        listening: listeningMessage.fr,
        microphoneBusy:
          'Le microphone met trop de temps a repondre. Relachez puis reessayez.',
        microphoneRequired:
          "L'autorisation du microphone est necessaire pour les commandes vocales.",
        paused: 'Commandes vocales en pause.',
        processing: 'Analyse de votre commande vocale.',
        repeatPrompt: "Je n'ai pas compris la commande. Veuillez reessayer.",
        ready: readyMessage.fr,
        voiceDetected: voiceDetectedMessage.fr,
      };
  }
}

async function getRecordedAudioMeta(uri: string): Promise<{ exists: boolean; size: number }> {
  if (Platform.OS === 'web') {
    try {
      const response = await fetch(uri);
      if (!response.ok) {
        return { exists: false, size: 0 };
      }

      const audioBlob = await response.blob();
      return {
        exists: true,
        size: audioBlob.size,
      };
    } catch {
      return { exists: false, size: 0 };
    }
  }

  const recordedFile = new File(uri);
  return {
    exists: recordedFile.exists,
    size: recordedFile.size ?? 0,
  };
}

export function useVoiceCommandNavigation({
  commands,
  enabled,
  helpPrompt,
  language,
  mode = 'continuous',
}: UseVoiceCommandNavigationOptions): UseVoiceCommandNavigationResult {
  const { sendVoiceToBackend } = useVoiceTranscription();
  const copy = useMemo(
    () => createVoiceCommandCopy(language, helpPrompt, mode),
    [helpPrompt, language, mode]
  );

  const [error, setError] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSpeechDetected, setIsSpeechDetected] = useState(false);
  const [lastMatchedCommandId, setLastMatchedCommandId] = useState<string | null>(null);
  const [lastTranscript, setLastTranscript] = useState('');
  const [statusMessage, setStatusMessage] = useState(copy.ready);

  const latestRecorderStatusRef = useRef<RecordingStatusSnapshot | null>(null);
  const latestRecorderStateRef = useRef<RecorderStateSnapshot | null>(null);
  const latestRecordedUrlRef = useRef<string | null>(null);
  const latestVoiceLevelRef = useRef(0);
  const loopSessionIdRef = useRef(0);
  const mountedRef = useRef(true);
  const enabledRef = useRef(enabled);
  const commandsRef = useRef(commands);
  const isListeningRef = useRef(false);
  const isProcessingRef = useRef(false);
  const lastHelpPromptAtRef = useRef(0);
  const lastErrorPromptAtRef = useRef(0);
  const activePushToTalkSessionIdRef = useRef<number | null>(null);
  const holdActiveRef = useRef(false);
  const recordingStartPendingRef = useRef(false);
  const didDetectSpeechRef = useRef(false);
  const recordingStartedAtRef = useRef(0);

  const handleRecorderStatus = useCallback((status: RecordingStatus) => {
    latestRecorderStatusRef.current = {
      url: status.url,
    };
    latestRecordedUrlRef.current = status.url;
  }, []);

  const recorder = useAudioRecorder(VOICE_COMMAND_RECORDING_OPTIONS, handleRecorderStatus);
  const recorderState = useAudioRecorderState(recorder);

  const isSessionActive = useCallback((sessionId: number) => {
    return mountedRef.current && enabledRef.current && loopSessionIdRef.current === sessionId;
  }, []);

  const setPlaybackAudioMode = useCallback(async () => {
    await setAudioModeAsync({
      allowsRecording: false,
      interruptionMode: 'duckOthers',
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      shouldRouteThroughEarpiece: false,
    });
  }, []);

  const setRecordingAudioMode = useCallback(async () => {
    await setAudioModeAsync({
      allowsRecording: true,
      allowsBackgroundRecording: false,
      interruptionMode: 'duckOthers',
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      shouldRouteThroughEarpiece: false,
    });
  }, []);

  const resetRecordingRefs = useCallback(() => {
    latestRecorderStatusRef.current = null;
    latestRecorderStateRef.current = null;
    latestRecordedUrlRef.current = null;
    latestVoiceLevelRef.current = 0;
    didDetectSpeechRef.current = false;
    recordingStartedAtRef.current = 0;
  }, []);

  const stopActiveRecording = useCallback(async () => {
    setIsListening(false);
    setIsSpeechDetected(false);

    try {
      await withTimeout(recorder.stop(), RECORDER_STOP_TIMEOUT_MS, copy.microphoneBusy);
    } catch {
      // Best effort cleanup if nothing is recording.
    }

    await withTimeout(
      setPlaybackAudioMode(),
      AUDIO_MODE_OPERATION_TIMEOUT_MS,
      copy.microphoneBusy
    ).catch(() => undefined);
  }, [copy.microphoneBusy, recorder, setPlaybackAudioMode]);

  useEffect(() => {
    latestRecorderStateRef.current = {
      durationMillis: recorderState.durationMillis,
      metering: recorderState.metering,
      url: recorderState.url,
    };
    latestRecordedUrlRef.current = recorderState.url;
    latestVoiceLevelRef.current = normalizeRecorderMetering(recorderState.metering);

    if (mode !== 'manual' || !isListeningRef.current) {
      return;
    }

    if (latestVoiceLevelRef.current >= VOICE_PRESENCE_THRESHOLD) {
      if (!didDetectSpeechRef.current) {
        didDetectSpeechRef.current = true;
        setIsSpeechDetected(true);
        setStatusMessage(copy.voiceDetected);
      }
      return;
    }

    if (!didDetectSpeechRef.current) {
      setIsSpeechDetected(false);
      setStatusMessage(copy.listening);
    }
  }, [copy.listening, copy.voiceDetected, mode, recorderState]);

  useEffect(() => {
    commandsRef.current = commands;
  }, [commands]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  useEffect(() => {
    isProcessingRef.current = isProcessing;
  }, [isProcessing]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) {
      setStatusMessage(copy.paused);
      return;
    }

    setStatusMessage(copy.ready);
  }, [copy.paused, copy.ready, enabled]);

  const waitForSpeechOutputToFinish = useCallback(
    async (sessionId: number) => {
      // Avoid transcribing the app's own spoken confirmations.
      while (isSessionActive(sessionId)) {
        const isCurrentlySpeaking = await Speech.isSpeakingAsync().catch(() => false);
        if (!isCurrentlySpeaking) {
          break;
        }

        await wait(POLL_INTERVAL_MS * 2);
      }

      if (isSessionActive(sessionId)) {
        await wait(SPEECH_GUARD_DELAY_MS);
      }
    },
    [isSessionActive]
  );

  const transcribeRecordedAudio = useCallback(
    async (
      sessionId: number,
      options: {
        didDetectSpeech: boolean;
        recordingStartedAt: number;
      }
    ): Promise<string | null> => {
      const latestRecorderStatus = latestRecorderStatusRef.current as any;
      const latestRecorderState = latestRecorderStateRef.current as any;
      const uri =
        recorder.uri ??
        latestRecordedUrlRef.current ??
        latestRecorderStatus?.url ??
        latestRecorderState?.url;
      const durationMillis = Math.max(
        latestRecorderState?.durationMillis ?? 0,
        Date.now() - options.recordingStartedAt
      );
      const minimumDurationMillis =
        mode === 'manual'
          ? MIN_PUSH_TO_TALK_RECORDED_AUDIO_DURATION_MS
          : MIN_RECORDED_AUDIO_DURATION_MS;

      if (!options.didDetectSpeech || !uri) {
        return null;
      }

      const { exists, size } = await getRecordedAudioMeta(uri);
      if (
        !exists ||
        size < MIN_RECORDED_AUDIO_BYTES ||
        durationMillis < minimumDurationMillis
      ) {
        return null;
      }

      if (!isSessionActive(sessionId)) {
        return null;
      }

      setIsProcessing(true);
      setStatusMessage(copy.processing);

      try {
        const transcript = (await sendVoiceToBackend(uri)).trim();
        return transcript || null;
      } catch (transcriptionError) {
        if (isIgnorableTranscriptionError(transcriptionError)) {
          return null;
        }

        throw transcriptionError;
      }
    },
    [copy.processing, isSessionActive, mode, recorder, sendVoiceToBackend]
  );

  const captureTranscript = useCallback(
    async (sessionId: number): Promise<string | null> => {
      await waitForSpeechOutputToFinish(sessionId);
      if (!isSessionActive(sessionId)) {
        return null;
      }

      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setError(copy.microphoneRequired);
        setStatusMessage(copy.microphoneRequired);
        throw new Error(PERMISSION_BLOCKED_ERROR);
      }

      resetRecordingRefs();
      setError(null);
      setLastMatchedCommandId(null);

      await stopActiveRecording().catch(() => undefined);
      await withTimeout(
        setRecordingAudioMode(),
        AUDIO_MODE_OPERATION_TIMEOUT_MS,
        copy.microphoneBusy
      );
      await withTimeout(
        recorder.prepareToRecordAsync(VOICE_COMMAND_RECORDING_OPTIONS),
        RECORDER_PREPARE_TIMEOUT_MS,
        copy.microphoneBusy
      );
      recorder.record();

      setIsListening(true);
      setIsSpeechDetected(false);
      setStatusMessage(copy.listening);

      const recordingStartedAt = Date.now();
      let didDetectSpeech = false;
      let lastVoiceAt = 0;

      while (isSessionActive(sessionId)) {
        const now = Date.now();
        const elapsedMs = now - recordingStartedAt;
        const voiceLevel = latestVoiceLevelRef.current;

        if (voiceLevel >= VOICE_PRESENCE_THRESHOLD) {
          didDetectSpeech = true;
          lastVoiceAt = now;

          if (!didDetectSpeechRef.current) {
            didDetectSpeechRef.current = true;
            setIsSpeechDetected(true);
            setStatusMessage(copy.voiceDetected);
          }
        }

        if (didDetectSpeech) {
          const silenceElapsedMs = lastVoiceAt > 0 ? now - lastVoiceAt : 0;
          if (
            silenceElapsedMs >= CONTINUOUS_SILENCE_AFTER_SPEECH_MS ||
            elapsedMs >= MAX_CONTINUOUS_COMMAND_RECORDING_MS
          ) {
            break;
          }
        } else if (elapsedMs >= CONTINUOUS_SPEECH_START_TIMEOUT_MS) {
          break;
        }

        await wait(POLL_INTERVAL_MS);
      }

      setIsListening(false);
      setIsSpeechDetected(false);

      try {
        await withTimeout(recorder.stop(), RECORDER_STOP_TIMEOUT_MS, copy.microphoneBusy);
      } catch {
        return null;
      } finally {
        await wait(RECORDER_STOP_SETTLE_MS);
        await withTimeout(
          setPlaybackAudioMode(),
          AUDIO_MODE_OPERATION_TIMEOUT_MS,
          copy.microphoneBusy
        ).catch(() => undefined);
      }

      return transcribeRecordedAudio(sessionId, {
        didDetectSpeech,
        recordingStartedAt,
      });
    },
    [
      copy.listening,
      copy.microphoneBusy,
      copy.microphoneRequired,
      copy.voiceDetected,
      isSessionActive,
      recorder,
      resetRecordingRefs,
      setPlaybackAudioMode,
      setRecordingAudioMode,
      stopActiveRecording,
      transcribeRecordedAudio,
      waitForSpeechOutputToFinish,
    ]
  );

  const findIntentMatchedCommand = useCallback((intent: string | null | undefined) => {
    const normalizedIntent = normalizeSpokenPhrase(intent ?? '');
    if (!normalizedIntent) {
      return null;
    }

    return (
      commandsRef.current.find((command) =>
        command.intentAliases?.some(
          (intentAlias) => normalizeSpokenPhrase(intentAlias) === normalizedIntent
        )
      ) ?? null
    );
  }, []);

  const classifyTranscriptIntent = useCallback(
    async (transcript: string): Promise<IntentResolution | null> => {
      if (countWords(transcript) < 2) {
        return null;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), INTENT_CLASSIFICATION_TIMEOUT_MS);

      try {
        const response = await api.postForm<VoiceIntentApiResponse>('/ai/intent', {
          language,
          text: transcript,
        }, {
          signal: controller.signal,
        });
        const intent = normalizeSpokenPhrase(response.result?.intent ?? '');
        if (!intent || intent === 'unknown') {
          return null;
        }

        return {
          confidence:
            typeof response.confidence === 'number' && Number.isFinite(response.confidence)
              ? response.confidence
              : 0,
          intent,
        };
      } catch (intentError) {
        if (!isAbortError(intentError)) {
          console.warn('[VisioGuard] Voice intent classification failed', intentError);
        }
        return null;
      } finally {
        clearTimeout(timeoutId);
      }
    },
    [language]
  );

  const resolveMatchedCommand = useCallback(
    async (
      transcript: string
    ): Promise<{
      intentConfidence: number | null;
      localMatch: VoiceCommandMatch<VoiceCommandNavigationAction> | null;
      resolved: ResolvedVoiceCommand | null;
    }> => {
      const localMatch = findBestVoiceCommandMatch(
        transcript,
        commandsRef.current.map<VoiceCommandDescriptor<VoiceCommandNavigationAction>>((command) => ({
          command,
          phrases: command.phrases,
        }))
      );

      const matchThreshold = getVoiceCommandMatchThreshold(mode);

      if (localMatch && localMatch.score >= HIGH_CONFIDENCE_LOCAL_MATCH_THRESHOLD) {
        return {
          intentConfidence: null,
          localMatch,
          resolved: {
            command: localMatch.command,
            confidence: localMatch.score,
            localMatch,
            source: 'local',
          },
        };
      }

      if (localMatch && localMatch.score >= matchThreshold) {
        return {
          intentConfidence: null,
          localMatch,
          resolved: {
            command: localMatch.command,
            confidence: localMatch.score,
            localMatch,
            source: 'local',
          },
        };
      }

      let intentConfidence: number | null = null;
      if (mode === 'manual') {
        const intentResolution = await classifyTranscriptIntent(transcript);
        intentConfidence = intentResolution?.confidence ?? null;

        const intentCommand = findIntentMatchedCommand(intentResolution?.intent);
        if (
          intentCommand &&
          intentResolution &&
          intentResolution.confidence >= INTENT_MATCH_THRESHOLD &&
          (!localMatch ||
            localMatch.command.id === intentCommand.id ||
            localMatch.score < PUSH_TO_TALK_VOICE_COMMAND_MATCH_THRESHOLD)
        ) {
          return {
            intentConfidence,
            localMatch,
            resolved: {
              command: intentCommand,
              confidence: intentResolution.confidence,
              localMatch,
              source: 'intent',
            },
          };
        }
      }

      return {
        intentConfidence,
        localMatch,
        resolved: null,
      };
    },
    [classifyTranscriptIntent, findIntentMatchedCommand, mode]
  );

  const promptRepeat = useCallback(async () => {
    setError(null);
    setLastMatchedCommandId(null);
    setStatusMessage(copy.repeatPrompt);
    await hapticFeedback('warning').catch(() => undefined);
    await speak(copy.repeatPrompt, language);
  }, [copy.repeatPrompt, language]);

  const handleTranscript = useCallback(
    async (sessionId: number, transcript: string | null) => {
      setIsProcessing(false);

      if (!transcript) {
        if (mode === 'manual') {
          await promptRepeat();
        } else {
          setStatusMessage(copy.ready);
        }
        return;
      }

      setLastTranscript(transcript);

      const { intentConfidence, localMatch, resolved } = await resolveMatchedCommand(transcript);
      if (!isSessionActive(sessionId)) {
        return;
      }

      if (resolved) {
        setError(null);
        setLastMatchedCommandId(resolved.command.id);
        const confirmation = resolved.command.confirmation.trim();

        if (confirmation) {
          setStatusMessage(confirmation);
          await hapticFeedback('success').catch(() => undefined);
        } else {
          setStatusMessage(copy.ready);
          await hapticFeedback('success').catch(() => undefined);
        }

        if (!isSessionActive(sessionId)) {
          return;
        }

        if (confirmation) {
          stopSpeaking();
          void speak(confirmation, language);
        }

        await resolved.command.onMatch();
        if (isSessionActive(sessionId)) {
          setStatusMessage(copy.ready);
        }
        return;
      }

      const helpThreshold =
        mode === 'manual'
          ? PUSH_TO_TALK_VOICE_COMMAND_HELP_THRESHOLD
          : CONTINUOUS_VOICE_COMMAND_HELP_THRESHOLD;
      const shouldSpeakHelp =
        mode === 'manual'
          ? countWords(transcript) >= 1 ||
            Boolean(localMatch && localMatch.score >= helpThreshold) ||
            Boolean(intentConfidence && intentConfidence >= INTENT_MATCH_THRESHOLD)
          : countWords(transcript) >= 2 || Boolean(localMatch && localMatch.score >= helpThreshold);

      setLastMatchedCommandId(null);

      if (mode === 'manual') {
        await promptRepeat();
        return;
      }

      setStatusMessage(shouldSpeakHelp ? copy.commandNotRecognized : copy.ready);

      if (shouldSpeakHelp) {
        const now = Date.now();
        const canSpeakHelp = now - lastHelpPromptAtRef.current >= HELP_PROMPT_COOLDOWN_MS;

        if (canSpeakHelp) {
          lastHelpPromptAtRef.current = now;
          await hapticFeedback('warning').catch(() => undefined);
          await speak(copy.commandNotRecognized, language);
        }
      }
    },
    [
      copy.commandNotRecognized,
      copy.ready,
      isSessionActive,
      language,
      mode,
      promptRepeat,
      resolveMatchedCommand,
    ]
  );

  const handleSessionError = useCallback(
    async (
      sessionId: number,
      sessionError: unknown,
      options?: {
        applyRetryDelay?: boolean;
      }
    ) => {
      if (!isSessionActive(sessionId)) {
        return;
      }

      setIsListening(false);
      setIsProcessing(false);
      setIsSpeechDetected(false);

      if (sessionError instanceof Error && sessionError.message === PERMISSION_BLOCKED_ERROR) {
        return;
      }

      const message =
        sessionError instanceof Error && sessionError.message
          ? sessionError.message
          : copy.commandNotRecognized;

      setError(message);
      setStatusMessage(message);

      if (Date.now() - lastErrorPromptAtRef.current >= ERROR_PROMPT_COOLDOWN_MS) {
        lastErrorPromptAtRef.current = Date.now();
        await hapticFeedback('error').catch(() => undefined);
        await speak(message, language);
      }

      if (options?.applyRetryDelay) {
        await wait(ERROR_RETRY_DELAY_MS);
      }
    },
    [copy.commandNotRecognized, isSessionActive, language]
  );

  const runVoiceCommandSession = useCallback(
    async (sessionId: number) => {
      try {
        const transcript = await captureTranscript(sessionId);
        if (!isSessionActive(sessionId)) {
          return;
        }

        await handleTranscript(sessionId, transcript);
      } catch (loopError) {
        await handleSessionError(sessionId, loopError, {
          applyRetryDelay: mode === 'continuous',
        });
      }
    },
    [captureTranscript, handleSessionError, handleTranscript, isSessionActive, mode]
  );

  const startPushToTalk = useCallback(async () => {
    if (
      mode !== 'manual' ||
      !enabledRef.current ||
      commandsRef.current.length === 0 ||
      isListeningRef.current ||
      isProcessingRef.current ||
      recordingStartPendingRef.current
    ) {
      return;
    }

    const sessionId = loopSessionIdRef.current + 1;
    loopSessionIdRef.current = sessionId;
    activePushToTalkSessionIdRef.current = sessionId;
    holdActiveRef.current = true;
    recordingStartPendingRef.current = true;
    setError(null);
    setLastMatchedCommandId(null);
    setLastTranscript('');
    resetRecordingRefs();
    stopSpeaking();

    await withTimeout(
      setPlaybackAudioMode(),
      AUDIO_MODE_OPERATION_TIMEOUT_MS,
      copy.microphoneBusy
    ).catch(() => undefined);
    if (!isSessionActive(sessionId) || !holdActiveRef.current) {
      recordingStartPendingRef.current = false;
      activePushToTalkSessionIdRef.current = null;
      if (isSessionActive(sessionId) && !holdActiveRef.current) {
        await promptRepeat();
      } else {
        setStatusMessage(copy.ready);
      }
      return;
    }

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        recordingStartPendingRef.current = false;
        holdActiveRef.current = false;
        activePushToTalkSessionIdRef.current = null;
        setError(copy.microphoneRequired);
        setStatusMessage(copy.microphoneRequired);
        await hapticFeedback('error').catch(() => undefined);
        await speak(copy.microphoneRequired, language);
        return;
      }

      if (!isSessionActive(sessionId) || !holdActiveRef.current) {
        recordingStartPendingRef.current = false;
        activePushToTalkSessionIdRef.current = null;
        if (isSessionActive(sessionId) && !holdActiveRef.current) {
          await promptRepeat();
        } else {
          setStatusMessage(copy.ready);
        }
        return;
      }

      await withTimeout(
        setRecordingAudioMode(),
        AUDIO_MODE_OPERATION_TIMEOUT_MS,
        copy.microphoneBusy
      );
      await withTimeout(
        recorder.prepareToRecordAsync(VOICE_COMMAND_RECORDING_OPTIONS),
        RECORDER_PREPARE_TIMEOUT_MS,
        copy.microphoneBusy
      );

      if (!isSessionActive(sessionId) || !holdActiveRef.current) {
        recordingStartPendingRef.current = false;
        activePushToTalkSessionIdRef.current = null;
        await stopActiveRecording().catch(() => undefined);
        if (isSessionActive(sessionId) && !holdActiveRef.current) {
          await promptRepeat();
        } else {
          setStatusMessage(copy.ready);
        }
        return;
      }

      recorder.record();
      recordingStartPendingRef.current = false;
      recordingStartedAtRef.current = Date.now();
      didDetectSpeechRef.current = false;
      setIsListening(true);
      setIsSpeechDetected(false);
      setStatusMessage(copy.listening);
      await hapticFeedback('light').catch(() => undefined);
    } catch (pushToTalkError) {
      recordingStartPendingRef.current = false;
      holdActiveRef.current = false;
      activePushToTalkSessionIdRef.current = null;
      await stopActiveRecording().catch(() => undefined);
      await handleSessionError(sessionId, pushToTalkError);
    }
  }, [
    copy.listening,
    copy.microphoneBusy,
    copy.microphoneRequired,
    copy.ready,
    handleSessionError,
    isSessionActive,
    language,
    mode,
    promptRepeat,
    recorder,
    resetRecordingRefs,
    setPlaybackAudioMode,
    setRecordingAudioMode,
    stopActiveRecording,
  ]);

  const stopPushToTalk = useCallback(async () => {
    if (mode !== 'manual') {
      return;
    }

    holdActiveRef.current = false;
    const sessionId = activePushToTalkSessionIdRef.current;
    if (!sessionId) {
      setStatusMessage(copy.ready);
      return;
    }

    if (recordingStartPendingRef.current && !isListeningRef.current) {
      setStatusMessage(copy.ready);
      return;
    }

    if (!isListeningRef.current) {
      setStatusMessage(copy.ready);
      return;
    }

    setIsListening(false);
    setIsSpeechDetected(false);

    try {
      await withTimeout(recorder.stop(), RECORDER_STOP_TIMEOUT_MS, copy.microphoneBusy);
    } catch {
      activePushToTalkSessionIdRef.current = null;
      recordingStartPendingRef.current = false;
      didDetectSpeechRef.current = false;
      recordingStartedAtRef.current = 0;
      await withTimeout(
        setPlaybackAudioMode(),
        AUDIO_MODE_OPERATION_TIMEOUT_MS,
        copy.microphoneBusy
      ).catch(() => undefined);
      setStatusMessage(copy.ready);
      return;
    }

    try {
      await wait(RECORDER_STOP_SETTLE_MS);
      await withTimeout(
        setPlaybackAudioMode(),
        AUDIO_MODE_OPERATION_TIMEOUT_MS,
        copy.microphoneBusy
      ).catch(() => undefined);

      const transcript = await transcribeRecordedAudio(sessionId, {
        didDetectSpeech: didDetectSpeechRef.current,
        recordingStartedAt: recordingStartedAtRef.current || Date.now(),
      });

      if (!isSessionActive(sessionId)) {
        return;
      }

      await handleTranscript(sessionId, transcript);
    } catch (pushToTalkError) {
      await handleSessionError(sessionId, pushToTalkError);
    } finally {
      activePushToTalkSessionIdRef.current = null;
      recordingStartPendingRef.current = false;
      didDetectSpeechRef.current = false;
      recordingStartedAtRef.current = 0;
    }
  }, [
    copy.ready,
    copy.microphoneBusy,
    handleSessionError,
    handleTranscript,
    isSessionActive,
    mode,
    recorder,
    setPlaybackAudioMode,
    transcribeRecordedAudio,
  ]);

  useEffect(() => {
    if (!enabled || commands.length === 0) {
      loopSessionIdRef.current += 1;
      activePushToTalkSessionIdRef.current = null;
      holdActiveRef.current = false;
      recordingStartPendingRef.current = false;
      resetRecordingRefs();
      setIsProcessing(false);
      void stopActiveRecording();
      return;
    }

    if (mode === 'manual') {
      setError(null);
      setStatusMessage(copy.ready);

      return () => {
        loopSessionIdRef.current += 1;
        activePushToTalkSessionIdRef.current = null;
        holdActiveRef.current = false;
        recordingStartPendingRef.current = false;
        resetRecordingRefs();
        setIsProcessing(false);
        void stopActiveRecording();
      };
    }

    const sessionId = loopSessionIdRef.current + 1;
    loopSessionIdRef.current = sessionId;
    setError(null);
    setStatusMessage(copy.ready);

    void (async () => {
      while (isSessionActive(sessionId)) {
        await runVoiceCommandSession(sessionId);
        if (!isSessionActive(sessionId)) {
          break;
        }

        await wait(LOOP_IDLE_DELAY_MS);
      }
    })();

    return () => {
      loopSessionIdRef.current += 1;
      setIsProcessing(false);
      void stopActiveRecording();
    };
  }, [
    commands.length,
    copy.ready,
    enabled,
    isSessionActive,
    mode,
    resetRecordingRefs,
    runVoiceCommandSession,
    stopActiveRecording,
  ]);

  return {
    error,
    isListening,
    isProcessing,
    isSpeechDetected,
    lastMatchedCommandId,
    lastTranscript,
    startPushToTalk,
    statusMessage,
    stopPushToTalk,
  };
}
