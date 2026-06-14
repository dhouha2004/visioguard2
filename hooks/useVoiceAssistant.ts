import { translate } from '@/i18n/translations';
import { hapticFeedback, speak, stopSpeaking } from '@/services/accessibility';
import { usePageAudioStopHandler } from '@/services/pageAudio';
import {
  requestVoiceAssistantReply,
  type VoiceAssistantHistoryMessage,
  type VoiceAssistantLanguage,
  type VoiceAssistantRequestLanguage,
  type VoiceAssistantReply,
} from '@/services/voiceAssistant';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  type AudioStatus,
  AudioQuality,
  IOSOutputFormat,
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioPlayerStatus,
  useAudioRecorderState,
  type RecordingOptions,
  type RecordingStatus,
} from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Linking, Platform } from 'react-native';

const MIN_RECORDED_AUDIO_BYTES = 100;
const MIN_RECORDED_AUDIO_DURATION_MS = 350;
const IS_WEB = Platform.OS === 'web';
const PLAYBACK_START_TIMEOUT_MS = 6000;
const PLAYBACK_START_POLL_INTERVAL_MS = 200;
const RECORDER_STOP_SETTLE_MS = 150;
const VOICE_METERING_FLOOR_DB = -60;
const VOICE_ACTIVITY_THRESHOLD = 0.18;
const VOICE_PRESENCE_THRESHOLD = 0.08;
const VOICE_STRONG_PRESENCE_THRESHOLD = 0.16;
const VOICE_MIN_PRESENCE_SAMPLES = 2;
const VOICE_MIN_ACTIVE_MS = 180;
const VOICE_METERING_SAMPLE_FALLBACK_MS = 120;
const VOICE_METERING_SAMPLE_MAX_DELTA_MS = 300;
const MIME_TYPE_EXTENSIONS: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
};
const VOICE_ASSISTANT_REQUEST_LANGUAGE: VoiceAssistantRequestLanguage = 'auto';
type ManagedAudioPlayer = ReturnType<typeof createAudioPlayer>;
type CachedReplyFileHandle = {
  create: (options: { intermediates: boolean; overwrite: boolean }) => void;
  delete: () => void;
  exists: boolean;
  size?: number | null;
  uri: string;
  write: (contents: string, options: { encoding: 'base64' }) => void;
};

type VoiceAssistantDirectoryHandle = {
  create: (options: { idempotent: boolean; intermediates: boolean }) => void;
  exists: boolean;
};

type NativeFileSystemModule = {
  Directory: new (base: string, name: string) => VoiceAssistantDirectoryHandle;
  File: {
    new (parentOrUri: string | VoiceAssistantDirectoryHandle, name?: string): CachedReplyFileHandle;
    downloadFileAsync: (
      url: string,
      destination: CachedReplyFileHandle,
      options: { idempotent: boolean }
    ) => Promise<unknown>;
  };
  Paths: {
    cache?: string | null;
  };
};

const VOICE_ASSISTANT_RECORDING_OPTIONS: RecordingOptions = {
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

export type VoiceAssistantMessage = {
  createdAt: number;
  id: string;
  language: string;
  role: 'user' | 'assistant';
  text: string;
};

export type VoiceAssistantInteractionState = 'idle' | 'listening' | 'processing' | 'speaking';
type SpeechValidationFailureReason = 'not_detected' | 'unclear';
type VoiceCaptureDiagnostics = {
  activeMs: number;
  peakLevel: number;
  presenceSamples: number;
  samplesObserved: number;
  strongSamples: number;
};

export type UseVoiceAssistantResult = {
  activeLanguage: VoiceAssistantLanguage;
  assistantState: VoiceAssistantInteractionState;
  clearConversation: () => Promise<void>;
  conversation: VoiceAssistantMessage[];
  error: string | null;
  isLoading: boolean;
  isPlaying: boolean;
  isRecording: boolean;
  isTransitioning: boolean;
  isVoiceDetected: boolean;
  processingMs: number | null;
  recorderDurationMillis: number;
  setActiveLanguage: (language: VoiceAssistantLanguage) => void;
  startRecording: () => Promise<void>;
  statusMessage: string;
  stopPlayback: (options?: { restartListening?: boolean }) => Promise<void>;
  stopRecording: () => Promise<void>;
  voiceLevel: number;
};

function getPlaybackExtension(mimeType: string): string {
  return MIME_TYPE_EXTENSIONS[mimeType.toLowerCase()] || 'mp3';
}

function resolveAssistantUiLanguage(
  language: string | undefined,
  fallback: VoiceAssistantLanguage
): VoiceAssistantLanguage {
  const normalized = (language || '').trim().toLowerCase().replace(/_/g, '-');
  if (normalized.startsWith('ar')) {
    return 'ar';
  }
  if (normalized.startsWith('fr')) {
    return 'fr';
  }
  if (normalized.startsWith('en')) {
    return 'en';
  }
  return fallback;
}

function translateVoiceAssistantText(
  language: VoiceAssistantLanguage,
  key: string
): string {
  return translate(key, language);
}

async function ensureCacheDirectory(): Promise<void> {
  if (IS_WEB) {
    return;
  }

  const cacheDirectory = createVoiceAssistantCacheDir();
  if (cacheDirectory.exists) {
    return;
  }

  cacheDirectory.create({
    idempotent: true,
    intermediates: true,
  });
}

function createMessageId(role: 'user' | 'assistant'): string {
  return `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeRecorderMetering(metering: number | undefined): number {
  if (typeof metering !== 'number' || Number.isNaN(metering)) {
    return 0;
  }

  return clamp(
    (clamp(metering, VOICE_METERING_FLOOR_DB, 0) - VOICE_METERING_FLOOR_DB) /
      Math.abs(VOICE_METERING_FLOOR_DB),
    0,
    1
  );
}

function createVoiceCaptureDiagnostics(): VoiceCaptureDiagnostics {
  return {
    activeMs: 0,
    peakLevel: 0,
    presenceSamples: 0,
    samplesObserved: 0,
    strongSamples: 0,
  };
}

function createSpeechValidationError(reason: SpeechValidationFailureReason): Error {
  return new Error(
    reason === 'not_detected' ? '__voice_input_not_detected__' : '__voice_input_unclear__'
  );
}

function getSpeechValidationFailureReason(
  diagnostics: VoiceCaptureDiagnostics,
  recordingDurationMillis: number
): SpeechValidationFailureReason | null {
  if (diagnostics.samplesObserved <= 0) {
    return null;
  }

  const minimumActiveMs = Math.min(
    650,
    Math.max(VOICE_MIN_ACTIVE_MS, Math.round(recordingDurationMillis * 0.18))
  );
  const hasStrongSpeech =
    diagnostics.peakLevel >= VOICE_STRONG_PRESENCE_THRESHOLD &&
    diagnostics.presenceSamples >= VOICE_MIN_PRESENCE_SAMPLES;
  const hasSustainedSpeech =
    diagnostics.peakLevel >= VOICE_PRESENCE_THRESHOLD &&
    diagnostics.presenceSamples >= VOICE_MIN_PRESENCE_SAMPLES &&
    diagnostics.activeMs >= minimumActiveMs;

  if (hasStrongSpeech || hasSustainedSpeech) {
    return null;
  }

  if (
    diagnostics.peakLevel < VOICE_PRESENCE_THRESHOLD ||
    diagnostics.presenceSamples <= 0 ||
    diagnostics.activeMs < Math.max(80, Math.round(minimumActiveMs * 0.45))
  ) {
    return 'not_detected';
  }

  return 'unclear';
}

function resolveVoiceAssistantErrorMessage(
  error: unknown,
  language: VoiceAssistantLanguage
): string {
  if (!(error instanceof Error) || !error.message) {
    return translateVoiceAssistantText(language, 'common.error');
  }

  const normalizedMessage = error.message.trim().toLowerCase();

  if (error.message === '__voice_timeout__') {
    return translateVoiceAssistantText(language, 'voiceAssistant.requestTimedOut');
  }

  if (error.message === '__voice_network__') {
    return translateVoiceAssistantText(language, 'common.networkError');
  }

  if (
    normalizedMessage.includes('voice assistant service is disabled') ||
    normalizedMessage.includes('voice chat is unavailable') ||
    normalizedMessage.includes('missing configuration')
  ) {
    return translateVoiceAssistantText(language, 'voiceAssistant.serviceUnavailable');
  }

  if (
    normalizedMessage.includes('audio normalization failed') ||
    normalizedMessage.includes('ffmpeg')
  ) {
    return translateVoiceAssistantText(language, 'voiceAssistant.serverSetupRequired');
  }

  return error.message;
}

function isSpeechRecognitionRetryError(
  error: unknown,
  noAudioCapturedMessage: string
): boolean {
  if (!(error instanceof Error) || !error.message) {
    return false;
  }

  const normalizedMessage = error.message.trim().toLowerCase();
  const normalizedNoAudioCapturedMessage = noAudioCapturedMessage.trim().toLowerCase();

  return (
    normalizedMessage === normalizedNoAudioCapturedMessage ||
    normalizedMessage.includes('uploaded audio did not contain usable speech') ||
    normalizedMessage.includes('did not contain usable speech') ||
    normalizedMessage.includes('usable speech') ||
    normalizedMessage.includes('empty_transcript') ||
    normalizedMessage.includes('no audio was captured') ||
    normalizedMessage.includes('file empty or too short') ||
    normalizedMessage.includes('aucun audio') ||
    normalizedMessage.includes('لم يتم التقاط أي صوت')
  );
}

function getManualRetryPrompt(
  language: VoiceAssistantLanguage,
  reason: 'unclear' | 'interrupted' = 'unclear'
): string {
  if (reason === 'interrupted') {
    switch (language) {
      case 'fr':
        return 'Le microphone a ete interrompu. Maintenez le bouton pour reessayer.';
      case 'ar':
        return 'تمت مقاطعة الميكروفون. اضغط مطولا على الزر للمحاولة مرة أخرى.';
      default:
        return 'The microphone was interrupted. Press and hold the button to try again.';
    }
  }

  switch (language) {
    case 'fr':
      return 'Veuillez repeter votre demande.';
    case 'ar':
      return 'يرجى إعادة طلبك.';
    default:
      return 'Please repeat your request.';
  }
}

function getSpeechRecognitionRetryReason(
  error: unknown,
  noAudioCapturedMessage: string
): SpeechValidationFailureReason | null {
  if (!(error instanceof Error) || !error.message) {
    return null;
  }

  const normalizedMessage = error.message.trim().toLowerCase();
  const normalizedNoAudioCapturedMessage = noAudioCapturedMessage.trim().toLowerCase();

  if (normalizedMessage === '__voice_input_not_detected__') {
    return 'not_detected';
  }

  if (normalizedMessage === '__voice_input_unclear__') {
    return 'unclear';
  }

  if (
    normalizedMessage === normalizedNoAudioCapturedMessage ||
    normalizedMessage.includes('uploaded audio did not contain usable speech') ||
    normalizedMessage.includes('did not contain usable speech') ||
    normalizedMessage.includes('usable speech') ||
    normalizedMessage.includes('empty_transcript') ||
    normalizedMessage.includes('no audio was captured') ||
    normalizedMessage.includes('file empty or too short') ||
    normalizedMessage.includes('aucun audio') ||
    normalizedMessage.includes('Ù„Ù… ÙŠØªÙ… Ø§Ù„ØªÙ‚Ø§Ø· Ø£ÙŠ ØµÙˆØª')
  ) {
    return 'unclear';
  }

  return null;
}

function getSpeechRetryPrompt(
  language: VoiceAssistantLanguage,
  reason: SpeechValidationFailureReason
): string {
  if (reason === 'not_detected') {
    switch (language) {
      case 'fr':
        return 'Voix non detectee. Veuillez repeter votre demande.';
      case 'ar':
        return 'لم يتم اكتشاف صوت واضح. يرجى إعادة طلبك.';
      default:
        return 'Voice not detected. Please repeat your request.';
    }
  }

  switch (language) {
    case 'fr':
      return 'Veuillez repeter votre demande.';
    case 'ar':
      return 'يرجى إعادة طلبك.';
    default:
      return 'Please repeat your request.';
  }
}

function getSpeechRetryAlertContent(
  language: VoiceAssistantLanguage,
  reason: SpeechValidationFailureReason
): { message: string; title: string } {
  if (reason === 'not_detected') {
    switch (language) {
      case 'fr':
        return {
          title: 'Voix non detectee',
          message:
            'Aucune voix claire n a ete detectee. Maintenez le microphone puis repetez votre demande.',
        };
      case 'ar':
        return {
          title: 'لم يتم اكتشاف الصوت',
          message: 'لم يتم اكتشاف صوت واضح. اضغط مطولا على الميكروفون ثم أعد طلبك.',
        };
      default:
        return {
          title: 'Voice not detected',
          message:
            'No clear voice was detected. Press and hold the microphone, then repeat your request.',
        };
    }
  }

  switch (language) {
    case 'fr':
      return {
        title: 'Veuillez repeter',
        message:
          'La demande etait vide ou peu claire. Maintenez le microphone puis repetez votre demande.',
      };
    case 'ar':
      return {
        title: 'يرجى إعادة الطلب',
        message: 'كان الطلب فارغا أو غير واضح. اضغط مطولا على الميكروفون ثم أعد طلبك.',
      };
    default:
      return {
        title: 'Please repeat',
        message:
          'The request was empty or unclear. Press and hold the microphone, then repeat your request.',
      };
  }
}

async function getRecordedAudioMeta(uri: string): Promise<{ exists: boolean; size: number }> {
  if (IS_WEB) {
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

  const { File } = getNativeFileSystem();
  const recordedFile = new File(uri);
  return {
    exists: recordedFile.exists,
    size: recordedFile.size ?? 0,
  };
}

function getNativeFileSystem(): NativeFileSystemModule {
  return require('expo-file-system') as NativeFileSystemModule;
}

function createVoiceAssistantCacheDir(): VoiceAssistantDirectoryHandle {
  const { Directory, Paths } = getNativeFileSystem();
  if (!Paths.cache) {
    throw new Error('Voice assistant cache path is unavailable.');
  }

  return new Directory(Paths.cache, 'voice-assistant');
}

// Some Android builds do not throw when media playback never actually starts.
function hasPlaybackStarted(status: AudioStatus): boolean {
  return status.playing || status.currentTime > 0 || status.didJustFinish;
}

function canRetryPlayback(status: AudioStatus): boolean {
  return (
    (status.isLoaded || status.playbackState === 'ready' || status.isBuffering) &&
    !status.playing &&
    status.currentTime <= 0 &&
    !status.didJustFinish
  );
}

async function waitForPlaybackStart(player: ManagedAudioPlayer): Promise<boolean> {
  const attempts = Math.max(
    1,
    Math.ceil(PLAYBACK_START_TIMEOUT_MS / PLAYBACK_START_POLL_INTERVAL_MS)
  );
  let retriedPlayAfterLoad = false;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const status = player.currentStatus as AudioStatus;
    if (hasPlaybackStarted(status)) {
      return true;
    }

    if (!retriedPlayAfterLoad && canRetryPlayback(status)) {
      retriedPlayAfterLoad = true;
      try {
        player.play();
      } catch {
        // Best effort retry if the player loaded but did not start outputting audio.
      }
    }

    await wait(PLAYBACK_START_POLL_INTERVAL_MS);
  }

  const finalStatus = player.currentStatus as AudioStatus;
  if (hasPlaybackStarted(finalStatus)) {
    return true;
  }

  if (!retriedPlayAfterLoad && canRetryPlayback(finalStatus)) {
    try {
      player.play();
    } catch {
      return false;
    }

    await wait(PLAYBACK_START_POLL_INTERVAL_MS);
    return hasPlaybackStarted(player.currentStatus as AudioStatus);
  }

  return false;
}

export function useVoiceAssistant(): UseVoiceAssistantResult {
  const appLanguage = useSettingsStore((state) => state.settings.language);
  const [activeLanguage, setActiveLanguage] = useState<VoiceAssistantLanguage>(appLanguage);
  const [conversation, setConversation] = useState<VoiceAssistantMessage[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>(
    translateVoiceAssistantText(appLanguage, 'voiceAssistant.ready')
  );
  const [error, setError] = useState<string | null>(null);
  const [processingMs, setProcessingMs] = useState<number | null>(null);
  const [isFallbackSpeaking, setIsFallbackSpeaking] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const cachedReplyFileRef = useRef<CachedReplyFileHandle | null>(null);
  const conversationRef = useRef<VoiceAssistantMessage[]>([]);
  const latestRecorderStatusRef = useRef<RecordingStatus | null>(null);
  const lastMeteringSampleAtRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const isStartingRecordingRef = useRef(false);
  const isStoppingRecordingRef = useRef(false);
  const interactionIdRef = useRef(0);
  const recordingStartedAtRef = useRef<number | null>(null);
  const backendReplyAudioDisabledRef = useRef(false);
  const mediaServicesResetHandledRef = useRef(false);
  const voiceCaptureDiagnosticsRef = useRef<VoiceCaptureDiagnostics>(createVoiceCaptureDiagnostics());

  const handleRecorderStatus = useCallback((status: RecordingStatus) => {
    latestRecorderStatusRef.current = status;
    if (__DEV__) {
      console.log('[voice-assistant] recorder status', status);
    }
  }, []);

  const recorder = useAudioRecorder(VOICE_ASSISTANT_RECORDING_OPTIONS, handleRecorderStatus);
  const recorderState = useAudioRecorderState(recorder);
  const playerRef = useRef<ManagedAudioPlayer | null>(null);
  if (!playerRef.current) {
    playerRef.current = createAudioPlayer(null, {
      updateInterval: 250,
      downloadFirst: true,
    });
  }
  const player = playerRef.current;
  const playerStatus = useAudioPlayerStatus(player);
  const isPlaybackActive = Boolean(playerStatus.playing) || isFallbackSpeaking;
  const assistantState: VoiceAssistantInteractionState = isRecording
    ? 'listening'
    : isLoading
      ? 'processing'
      : isPlaybackActive
        ? 'speaking'
        : 'idle';
  const isVoiceDetected =
    assistantState === 'listening' && voiceLevel >= VOICE_ACTIVITY_THRESHOLD;
  const translateActive = useCallback(
    (key: string): string => translateVoiceAssistantText(activeLanguage, key),
    [activeLanguage]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setActiveLanguage(appLanguage);
  }, [appLanguage]);

  useEffect(() => {
    if (!isRecording) {
      lastMeteringSampleAtRef.current = null;
      setVoiceLevel(0);
      return;
    }

    const nextLevel = normalizeRecorderMetering(recorderState.metering);
    const now = Date.now();
    const lastSampleAt = lastMeteringSampleAtRef.current;
    const sampleDeltaMs =
      lastSampleAt === null
        ? VOICE_METERING_SAMPLE_FALLBACK_MS
        : clamp(now - lastSampleAt, 0, VOICE_METERING_SAMPLE_MAX_DELTA_MS);
    lastMeteringSampleAtRef.current = now;

    const diagnostics = voiceCaptureDiagnosticsRef.current;
    diagnostics.samplesObserved += 1;
    diagnostics.peakLevel = Math.max(diagnostics.peakLevel, nextLevel);
    if (nextLevel >= VOICE_PRESENCE_THRESHOLD) {
      diagnostics.presenceSamples += 1;
      diagnostics.activeMs += sampleDeltaMs;
    }
    if (nextLevel >= VOICE_STRONG_PRESENCE_THRESHOLD) {
      diagnostics.strongSamples += 1;
    }

    setVoiceLevel((current) => {
      if (nextLevel <= 0.01) {
        return current * 0.55;
      }

      return nextLevel > current ? nextLevel : current * 0.35 + nextLevel * 0.65;
    });
  }, [isRecording, recorderState.metering]);

  const syncTransitionState = useCallback(() => {
    if (!isMountedRef.current) {
      return;
    }

    setIsTransitioning(isStartingRecordingRef.current || isStoppingRecordingRef.current);
  }, []);

  const isInteractionCurrent = useCallback((interactionId: number): boolean => {
    return isMountedRef.current && interactionId === interactionIdRef.current;
  }, []);

  const setConversationState = useCallback(
    (updater: VoiceAssistantMessage[] | ((current: VoiceAssistantMessage[]) => VoiceAssistantMessage[])) => {
      setConversation((current) => {
        const next =
          typeof updater === 'function'
            ? (updater as (current: VoiceAssistantMessage[]) => VoiceAssistantMessage[])(current)
            : updater;
        conversationRef.current = next;
        return next;
      });
    },
    []
  );

  useEffect(() => {
    if (
      !conversation.length &&
      !error &&
      !isLoading &&
      !isTransitioning &&
      !isRecording &&
      !playerStatus.playing &&
      !isFallbackSpeaking
    ) {
      setStatusMessage(translateActive('voiceAssistant.ready'));
    }
  }, [
    conversation.length,
    error,
    isFallbackSpeaking,
    isLoading,
    isRecording,
    isTransitioning,
    playerStatus.playing,
    translateActive,
  ]);

  useEffect(() => {
    if (playerStatus.playing) {
      setStatusMessage(translateActive('voiceAssistant.speaking'));
      return;
    }

    if (playerStatus.didJustFinish && !isLoading && !isRecording && conversationRef.current.length > 0) {
      setStatusMessage(translateActive('voiceAssistant.replyReady'));
    }
  }, [
    conversation.length,
    isLoading,
    isRecording,
    playerStatus.didJustFinish,
    playerStatus.playing,
    translateActive,
  ]);

  useEffect(() => {
    if (isFallbackSpeaking) {
      setStatusMessage(translateActive('voiceAssistant.speaking'));
    }
  }, [isFallbackSpeaking, translateActive]);

  const cleanupCachedReplyFile = useCallback(async () => {
    const cachedReplyFile = cachedReplyFileRef.current;
    cachedReplyFileRef.current = null;
    if (!cachedReplyFile?.exists) {
      return;
    }

    try {
      cachedReplyFile.delete();
    } catch {
      // Best effort cleanup.
    }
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

  useEffect(() => {
    if (recorderState.mediaServicesDidReset) {
      if (mediaServicesResetHandledRef.current) {
        return;
      }

      const hadActiveRecording =
        isRecording || isStartingRecordingRef.current || isStoppingRecordingRef.current;
      mediaServicesResetHandledRef.current = true;
      isStartingRecordingRef.current = false;
      isStoppingRecordingRef.current = false;
      lastMeteringSampleAtRef.current = null;
      recordingStartedAtRef.current = null;
      voiceCaptureDiagnosticsRef.current = createVoiceCaptureDiagnostics();
      setIsRecording(false);
      setIsLoading(false);
      syncTransitionState();

      if (!hadActiveRecording) {
        return;
      }

      const message = getManualRetryPrompt(activeLanguage, 'interrupted');
      setError(message);
      setStatusMessage(message);
      stopSpeaking();
      void setPlaybackAudioMode().catch(() => undefined);
      void hapticFeedback('error').catch(() => undefined);
      void speak(message, activeLanguage).catch(() => undefined);
      return;
    }

    mediaServicesResetHandledRef.current = false;
  }, [activeLanguage, isRecording, recorderState.mediaServicesDidReset, setPlaybackAudioMode, syncTransitionState]);

  const stopPlayback = useCallback(async (_options?: { restartListening?: boolean }) => {
    stopSpeaking();
    setIsFallbackSpeaking(false);
    const activePlayer = playerRef.current;
    if (!activePlayer) {
      return;
    }

    try {
      activePlayer.pause();
    } catch {
      // Player may already be idle.
    }

    try {
      await activePlayer.seekTo(0);
    } catch {
      // Some platforms fail if nothing was loaded yet.
    }

    if (!isLoading && !isRecording) {
      setStatusMessage(
        conversationRef.current.length > 0
          ? translateActive('voiceAssistant.replyReady')
          : translateActive('voiceAssistant.ready')
        );
    }
  }, [isLoading, isRecording, translateActive]);

  const interruptActiveAssistantActivity = useCallback(() => {
    interactionIdRef.current += 1;
    isStartingRecordingRef.current = false;
    isStoppingRecordingRef.current = false;
    latestRecorderStatusRef.current = null;
    lastMeteringSampleAtRef.current = null;
    recordingStartedAtRef.current = null;
    voiceCaptureDiagnosticsRef.current = createVoiceCaptureDiagnostics();
    setIsRecording(false);
    setIsLoading(false);
    setIsFallbackSpeaking(false);
    syncTransitionState();

    stopSpeaking();
    const activePlayer = playerRef.current;
    if (!activePlayer) {
      return;
    }

    try {
      activePlayer.pause();
    } catch {
      // Player may already be idle.
    }
  }, [syncTransitionState]);

  const finishInterruptedAssistantCleanup = useCallback(async () => {
    const activePlayer = playerRef.current;

    try {
      await recorder.stop();
    } catch {
      // Best effort cleanup if nothing is recording.
    }

    if (activePlayer) {
      try {
        await activePlayer.seekTo(0);
      } catch {
        // Some platforms fail if playback never initialized.
      }
    }

    await setPlaybackAudioMode().catch(() => undefined);
  }, [recorder, setPlaybackAudioMode]);

  usePageAudioStopHandler(() => {
    interruptActiveAssistantActivity();
    void finishInterruptedAssistantCleanup();
  });

  const buildInlinePlaybackUri = useCallback(
    async (audioBase64: string, mimeType: string): Promise<string> => {
      if (IS_WEB) {
        return `data:${mimeType};base64,${audioBase64}`;
      }

      await ensureCacheDirectory();
      await cleanupCachedReplyFile();

      const extension = getPlaybackExtension(mimeType);
      const { File } = getNativeFileSystem();
      const replyFile = new File(createVoiceAssistantCacheDir(), `reply-${Date.now()}.${extension}`);
      replyFile.create({
        intermediates: true,
        overwrite: true,
      });
      replyFile.write(audioBase64, {
        encoding: 'base64',
      });
      cachedReplyFileRef.current = replyFile;
      return replyFile.uri;
    },
    [cleanupCachedReplyFile]
  );

  const cacheRemotePlaybackUri = useCallback(
    async (audioUrl: string, mimeType: string): Promise<string> => {
      if (IS_WEB) {
        return audioUrl;
      }

      await ensureCacheDirectory();
      await cleanupCachedReplyFile();

      const extension = getPlaybackExtension(mimeType);
      const { File } = getNativeFileSystem();
      const replyFile = new File(createVoiceAssistantCacheDir(), `reply-${Date.now()}.${extension}`);

      try {
        await File.downloadFileAsync(audioUrl, replyFile, {
          idempotent: true,
        });
        cachedReplyFileRef.current = replyFile;
        return replyFile.uri;
      } catch (downloadError) {
        if (__DEV__) {
          console.warn('[voice-assistant] failed to cache backend audio, using remote URL', {
            audioUrl,
            downloadError,
          });
        }

        return audioUrl;
      }
    },
    [cleanupCachedReplyFile]
  );

  const resolvePlaybackUri = useCallback(
    async (response: VoiceAssistantReply): Promise<string | null> => {
      if (response.audioBase64) {
        return buildInlinePlaybackUri(response.audioBase64, response.mimeType || 'audio/mpeg');
      }

      if (response.audioUrl.trim()) {
        const audioUrl = response.audioUrl.trim();
        if (/^https?:\/\//i.test(audioUrl)) {
          return cacheRemotePlaybackUri(audioUrl, response.mimeType || 'audio/mpeg');
        }
        return audioUrl;
      }

      return null;
    },
    [buildInlinePlaybackUri, cacheRemotePlaybackUri]
  );

  const speakAssistantReplyFallback = useCallback(
    async (response: VoiceAssistantReply, interactionId: number) => {
      if (!isInteractionCurrent(interactionId)) {
        return;
      }

      setIsFallbackSpeaking(true);
      setStatusMessage(translateActive('voiceAssistant.speaking'));

      try {
        await speak(response.replyText, response.replyLanguage);
      } finally {
        if (isInteractionCurrent(interactionId)) {
          setIsFallbackSpeaking(false);
          setStatusMessage(translateActive('voiceAssistant.replyReady'));
        }
      }
    },
    [isInteractionCurrent, translateActive]
  );

  const playAssistantReply = useCallback(
    async (response: VoiceAssistantReply, interactionId: number) => {
      if (!isInteractionCurrent(interactionId)) {
        return;
      }

      if (
        Platform.OS === 'android' &&
        backendReplyAudioDisabledRef.current &&
        !response.audioBase64
      ) {
        await speakAssistantReplyFallback(response, interactionId);
        return;
      }

      const playbackUri = await resolvePlaybackUri(response);
      if (!isInteractionCurrent(interactionId)) {
        return;
      }

      if (!playbackUri) {
        await speakAssistantReplyFallback(response, interactionId);
        return;
      }

      await stopPlayback();
      await setPlaybackAudioMode();
      stopSpeaking();
      const activePlayer = playerRef.current;
      if (!activePlayer) {
        await speakAssistantReplyFallback(response, interactionId);
        return;
      }

      try {
        if (!isInteractionCurrent(interactionId)) {
          return;
        }

        setStatusMessage(translateActive('voiceAssistant.speaking'));
        activePlayer.replace(playbackUri);
        activePlayer.play();

        const didStartPlayback = await waitForPlaybackStart(activePlayer);
        if (!isInteractionCurrent(interactionId)) {
          return;
        }

        if (!didStartPlayback) {
          throw new Error('Backend audio did not start playback in time.');
        }
        backendReplyAudioDisabledRef.current = false;
      } catch (playbackError) {
        const shouldDisableBackendAudio =
          Platform.OS === 'android' && !response.audioBase64;
        const backendAudioWasAlreadyDisabled = backendReplyAudioDisabledRef.current;
        if (shouldDisableBackendAudio) {
          backendReplyAudioDisabledRef.current = true;
        }

        if (__DEV__) {
          if (shouldDisableBackendAudio && backendAudioWasAlreadyDisabled) {
            console.log(
              '[voice-assistant] backend audio disabled on Android, using local speech',
              playbackError
            );
          } else {
            console.warn(
              '[voice-assistant] failed to play backend audio, using local speech',
              playbackError
            );
          }
        }

        try {
          activePlayer.pause();
        } catch {
          // Best effort cleanup.
        }
        try {
          await activePlayer.seekTo(0);
        } catch {
          // Some platforms fail if playback never initialized.
        }

        await speakAssistantReplyFallback(response, interactionId);
      }
    },
    [
      isInteractionCurrent,
      resolvePlaybackUri,
      setPlaybackAudioMode,
      speakAssistantReplyFallback,
      stopPlayback,
      translateActive,
    ]
  );

  const buildHistoryPayload = useCallback((): VoiceAssistantHistoryMessage[] => {
    return conversationRef.current.map((message) => ({
      role: message.role,
      text: message.text,
    }));
  }, []);

  const finalizeRecording = useCallback(async () => {
    if (isStoppingRecordingRef.current || isStartingRecordingRef.current) {
      return;
    }

    const interactionId = interactionIdRef.current + 1;
    interactionIdRef.current = interactionId;
    isStoppingRecordingRef.current = true;
    syncTransitionState();
    setIsRecording(false);
    setIsLoading(true);
    setStatusMessage(translateActive('voiceAssistant.thinking'));
    setError(null);

    try {
      await recorder.stop();
      await wait(RECORDER_STOP_SETTLE_MS);
      await setPlaybackAudioMode();

      const finalRecorderStatus = latestRecorderStatusRef.current;
      const uri = recorder.uri ?? finalRecorderStatus?.url ?? recorderState.url;
      if (!uri) {
        throw new Error(translateActive('voiceAssistant.noAudioCaptured'));
      }

      const { exists: recordedFileExists, size: fileSize } = await getRecordedAudioMeta(uri);
      const recordingDurationMillis = Math.max(
        recorderState.durationMillis ?? 0,
        recordingStartedAtRef.current ? Date.now() - recordingStartedAtRef.current : 0
      );
      const captureDiagnostics = { ...voiceCaptureDiagnosticsRef.current };
      const speechValidationFailureReason =
        getSpeechValidationFailureReason(captureDiagnostics, recordingDurationMillis) ??
        (!recordedFileExists ||
        fileSize < MIN_RECORDED_AUDIO_BYTES ||
        recordingDurationMillis < MIN_RECORDED_AUDIO_DURATION_MS
          ? 'not_detected'
          : null);
      if (__DEV__) {
        console.log('[voice-assistant] recorded file ready for upload', {
          uri,
          exists: recordedFileExists,
          fileSize,
          captureDiagnostics,
          recordingDurationMillis,
          recorderState: finalRecorderStatus,
        });
      }

      if (
        !recordedFileExists ||
        fileSize < MIN_RECORDED_AUDIO_BYTES ||
        recordingDurationMillis < MIN_RECORDED_AUDIO_DURATION_MS
      ) {
        throw createSpeechValidationError(speechValidationFailureReason ?? 'not_detected');
      }

      if (speechValidationFailureReason) {
        if (__DEV__) {
          console.log('[voice-assistant] blocked empty or unclear request before AI upload', {
            captureDiagnostics,
            fileSize,
            recordingDurationMillis,
            speechValidationFailureReason,
          });
        }
        throw createSpeechValidationError(speechValidationFailureReason);
      }

      const response = await requestVoiceAssistantReply(
        uri,
        VOICE_ASSISTANT_REQUEST_LANGUAGE,
        buildHistoryPayload()
      );
      if (!isInteractionCurrent(interactionId)) {
        return;
      }

      setProcessingMs(response.processingMs);

      const responseUiLanguage = resolveAssistantUiLanguage(
        response.replyLanguage || response.detectedLanguage,
        appLanguage
      );
      const userMessage: VoiceAssistantMessage = {
        createdAt: Date.now(),
        id: createMessageId('user'),
        language: response.detectedLanguage,
        role: 'user',
        text: response.transcriptText.trim(),
      };
      const assistantMessage: VoiceAssistantMessage = {
        createdAt: Date.now() + 1,
        id: createMessageId('assistant'),
        language: response.replyLanguage,
        role: 'assistant',
        text: response.replyText.trim(),
      };

      setActiveLanguage(responseUiLanguage);
      setConversationState((current) => [...current, userMessage, assistantMessage]);
      setStatusMessage(translateVoiceAssistantText(responseUiLanguage, 'voiceAssistant.replyReady'));

      await playAssistantReply(response, interactionId);
      if (!isInteractionCurrent(interactionId)) {
        return;
      }

      await hapticFeedback('success');
    } catch (requestError) {
      if (!isInteractionCurrent(interactionId)) {
        return;
      }

      if (__DEV__) {
        console.warn('[voice-assistant] failed to stop or upload recording', requestError);
      }

      const noAudioCapturedMessage = translateActive('voiceAssistant.noAudioCaptured');
      const speechRetryReason = getSpeechRecognitionRetryReason(
        requestError,
        noAudioCapturedMessage
      );
      const message = speechRetryReason
        ? getSpeechRetryPrompt(activeLanguage, speechRetryReason)
        : resolveVoiceAssistantErrorMessage(requestError, activeLanguage);
      setError(message);
      setStatusMessage(message);
      if (speechRetryReason) {
        const alertContent = getSpeechRetryAlertContent(activeLanguage, speechRetryReason);
        Alert.alert(alertContent.title, alertContent.message);
      }
      await speak(message, activeLanguage);
      await hapticFeedback('error');
    } finally {
      lastMeteringSampleAtRef.current = null;
      recordingStartedAtRef.current = null;
      voiceCaptureDiagnosticsRef.current = createVoiceCaptureDiagnostics();
      setIsLoading(false);
      isStoppingRecordingRef.current = false;
      syncTransitionState();
      await setPlaybackAudioMode().catch(() => undefined);
    }
  }, [
    activeLanguage,
    appLanguage,
    buildHistoryPayload,
    isInteractionCurrent,
    playAssistantReply,
    recorder,
    recorderState.durationMillis,
    recorderState.url,
    setConversationState,
    setPlaybackAudioMode,
    syncTransitionState,
    translateActive,
  ]);

  const startRecording = useCallback(async () => {
    if (
      isLoading ||
      isRecording ||
      isStartingRecordingRef.current ||
      isStoppingRecordingRef.current
    ) {
      return;
    }

    isStartingRecordingRef.current = true;
    syncTransitionState();
    setError(null);
    setProcessingMs(null);
    latestRecorderStatusRef.current = null;
    lastMeteringSampleAtRef.current = null;
    voiceCaptureDiagnosticsRef.current = createVoiceCaptureDiagnostics();
    setStatusMessage(translateActive('voiceAssistant.preparing'));

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        const message = translateActive('voiceAssistant.microphoneRequired');
        setStatusMessage(message);
        setError(message);
        Alert.alert(
          translateActive('voiceAssistant.permissionSettingsTitle'),
          translateActive('voiceAssistant.permissionSettingsBody'),
          [
            {
              text: translateActive('voiceAssistant.openSettings'),
              onPress: () => {
                void Linking.openSettings().catch(() => {
                  // Best effort.
                });
              },
            },
          ]
        );
        await hapticFeedback('error');
        return;
      }

      await stopPlayback();
      await setAudioModeAsync({
        allowsRecording: true,
        allowsBackgroundRecording: false,
        interruptionMode: 'duckOthers',
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });

      await recorder.prepareToRecordAsync(VOICE_ASSISTANT_RECORDING_OPTIONS);
      recorder.record();
      recordingStartedAtRef.current = Date.now();
      setIsRecording(true);
      setStatusMessage(translateActive('voiceAssistant.listening'));
      await hapticFeedback('medium');
    } catch (recordingError) {
      if (__DEV__) {
        console.warn('[voice-assistant] failed to start recording', recordingError);
      }

      try {
        await recorder.stop();
      } catch {
        // Best effort cleanup if the recorder partially started.
      }

      const message =
        resolveVoiceAssistantErrorMessage(recordingError, activeLanguage);
      recordingStartedAtRef.current = null;
      setIsRecording(false);
      setStatusMessage(message);
      setError(message);
      await setPlaybackAudioMode().catch(() => undefined);
      await hapticFeedback('error');
    } finally {
      isStartingRecordingRef.current = false;
      syncTransitionState();
    }
  }, [
    isLoading,
    isRecording,
    recorder,
    setPlaybackAudioMode,
    stopPlayback,
    syncTransitionState,
    activeLanguage,
    translateActive,
  ]);

  const stopRecording = useCallback(async () => {
    if (!isRecording || isLoading || isStartingRecordingRef.current) {
      return;
    }

    await finalizeRecording();
  }, [finalizeRecording, isLoading, isRecording]);

  const clearConversation = useCallback(async () => {
    await stopPlayback();
    setConversationState([]);
    setProcessingMs(null);
    setError(null);
    setStatusMessage(translateActive('voiceAssistant.conversationCleared'));
  }, [setConversationState, stopPlayback, translateActive]);

  useEffect(() => {
    return () => {
      interactionIdRef.current += 1;
      stopSpeaking();
      void cleanupCachedReplyFile();
      try {
        player.pause();
      } catch {
        // Best effort cleanup.
      }
      try {
        player.remove();
      } catch {
        // Best effort cleanup.
      }
      try {
        void recorder.stop().catch(() => undefined);
      } catch {
        // Best effort cleanup.
      }
      void setPlaybackAudioMode().catch(() => undefined);
    };
  }, [cleanupCachedReplyFile, player, recorder, setPlaybackAudioMode]);

  return {
    activeLanguage,
    assistantState,
    clearConversation,
    conversation,
    error,
    isLoading,
    isPlaying: isPlaybackActive,
    isRecording,
    isTransitioning,
    isVoiceDetected,
    processingMs,
    recorderDurationMillis: recorderState.durationMillis ?? 0,
    setActiveLanguage,
    startRecording,
    statusMessage,
    stopPlayback,
    stopRecording,
    voiceLevel,
  };
}
