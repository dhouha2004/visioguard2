import {
  getApiBaseUrl,
  getApiBaseUrlCandidates,
  rememberApiBaseUrl,
  sanitizeApiUrlValue,
} from './apiClient';
import { getSanitizedAccessToken, useAuthStore } from '@/stores/authStore';
import { Platform } from 'react-native';

export type VoiceAssistantLanguage = 'ar' | 'fr' | 'en';
export type VoiceAssistantRequestLanguage = VoiceAssistantLanguage | 'auto';

export type VoiceAssistantHistoryMessage = {
  role: 'user' | 'assistant';
  text: string;
};

type FlatBackendVoiceChatResponse = {
  status: string;
  transcript: string;
  reply: string;
  audio_url: string;
  inline_audio: boolean;
  detected_language?: string;
  reply_language?: string;
  message?: string;
  detail?: string;
};

type StructuredBackendVoiceAssistantResponse = {
  ok: boolean;
  confidence: number;
  message?: string;
  detail?: string;
  result: {
    transcript_text: string;
    reply_text: string;
    audio_url: string;
    audio_base64?: string | null;
    mime_type: string;
    detected_language?: string;
    reply_language?: string;
  };
  meta: {
    processing_ms: number;
  };
  language?: string;
};

type VoiceAssistantApiError = {
  message?: string;
  detail?: string;
};

type VoiceAssistantRequestError = Error & {
  statusCode?: number;
};

type VoiceAssistantHealthPayload = {
  voice_assistant?: {
    enabled?: boolean;
  };
  voice_chat?: {
    enabled?: boolean;
  };
};

const IS_WEB = Platform.OS === 'web';
const VOICE_ASSISTANT_REQUEST_TIMEOUT_MS = 90000;
const VOICE_ASSISTANT_MAX_ATTEMPTS = 2;
const VOICE_ASSISTANT_RETRY_DELAY_MS = 600;
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const VOICE_ASSISTANT_HEALTH_TIMEOUT_MS = 4000;

export type VoiceAssistantReply = {
  audioUrl: string;
  audioBase64: string | null;
  confidence: number;
  detectedLanguage: string;
  mimeType: string;
  processingMs: number;
  replyLanguage: string;
  replyText: string;
  transcriptText: string;
};

const MIME_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  caf: 'audio/x-caf',
};
const ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;
const FRENCH_HINT_RE =
  /\b(?:bonjour|merci|avec|pour|quoi|comment|est|suis|sont|vous|nous|dans|une|des|les|que|francais|meteo|sortie)\b/gi;
const ENGLISH_HINT_RE =
  /\b(?:hello|please|what|how|with|for|the|and|you|are|can|this|that|have|from|where|exit|left|right|weather|time)\b/gi;
const TUNISIAN_LATIN_HINT_RE =
  /\b(?:chniya|chnowa|3lech|barsha|tawa|ghodwa|najem|moch|mouch|bech|kifeh|9adech|wa9t|win)\b/gi;
const ARABIZI_HINT_RE = /\b[a-z0-9']*[23456789][a-z0-9']*\b/gi;
const FRENCH_ACCENT_RE = /[\u00e9\u00e8\u00ea\u00eb\u00e0\u00e2\u00e7\u00ee\u00ef\u00f4\u00f9\u00fb\u0153]/i;

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function resolveApiBaseUrls(): string[] {
  const configuredApiUrl = sanitizeApiUrlValue(process.env.EXPO_PUBLIC_API_URL);

  if (configuredApiUrl && configuredApiUrl.toLowerCase() !== 'auto') {
    return [configuredApiUrl];
  }

  return Array.from(
    new Set(getApiBaseUrlCandidates().map((candidate) => trimTrailingSlash(candidate)))
  );
}

function getAudioFileMetadata(fileUri: string): {
  name: string;
  type: string;
} {
  const normalizedUri = fileUri.split('?')[0] ?? fileUri;
  const filename = normalizedUri.split('/').pop() || 'voice-recording.m4a';
  const extension = filename.split('.').pop()?.toLowerCase() || 'm4a';

  return {
    name: filename,
    type: MIME_TYPES[extension] || 'application/octet-stream',
  };
}

async function buildAudioFormData(
  fileUri: string,
  language: VoiceAssistantRequestLanguage,
  history: VoiceAssistantHistoryMessage[]
): Promise<FormData> {
  const formData = new FormData();
  const { name, type } = getAudioFileMetadata(fileUri);

  if (IS_WEB) {
    const response = await fetch(fileUri);
    if (!response.ok) {
      throw new Error('Unable to read the recorded audio from the browser.');
    }

    const audioBlob = await response.blob();
    formData.append('file', audioBlob, name);
  } else {
    formData.append(
      'file',
      {
        uri: fileUri,
        name,
        type,
      } as any
    );
  }
  formData.append('language', language);
  formData.append('history', JSON.stringify(normalizeHistory(history)));

  return formData;
}

async function parseResponseBody(
  response: Response
): Promise<
  | FlatBackendVoiceChatResponse
  | StructuredBackendVoiceAssistantResponse
  | VoiceAssistantApiError
  | string
  | null
> {
  const contentType = response.headers.get('content-type') ?? '';

  if (contentType.includes('application/json')) {
    return (await response.json()) as
      | FlatBackendVoiceChatResponse
      | StructuredBackendVoiceAssistantResponse
      | VoiceAssistantApiError;
  }

  const text = await response.text();
  return text || null;
}

function getErrorMessage(
  payload:
    | FlatBackendVoiceChatResponse
    | StructuredBackendVoiceAssistantResponse
    | VoiceAssistantApiError
    | string
    | null,
  fallback: string
): string {
  if (typeof payload === 'string' && payload.trim()) {
    return payload.trim();
  }

  if (payload && typeof payload === 'object') {
    if (typeof payload.message === 'string' && payload.message.trim()) {
      return payload.message.trim();
    }

    if (typeof payload.detail === 'string' && payload.detail.trim()) {
      return payload.detail.trim();
    }
  }

  return fallback;
}

function createVoiceAssistantRequestError(
  message: string,
  statusCode?: number
): VoiceAssistantRequestError {
  const error = new Error(message) as VoiceAssistantRequestError;
  if (typeof statusCode === 'number') {
    error.statusCode = statusCode;
  }

  return error;
}

function resolveMediaUrl(value: string, apiUrl: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const normalizedApiUrl = trimTrailingSlash(apiUrl || getApiBaseUrl());
  return `${normalizedApiUrl}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

function isFlatBackendVoiceChatResponse(payload: unknown): payload is FlatBackendVoiceChatResponse {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      typeof (payload as { transcript?: unknown }).transcript === 'string' &&
      typeof (payload as { reply?: unknown }).reply === 'string'
  );
}

function isLegacyBackendVoiceChatResponse(
  payload: unknown
): payload is StructuredBackendVoiceAssistantResponse {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      'result' in payload &&
      (payload as { result?: unknown }).result &&
      typeof (payload as { result?: unknown }).result === 'object'
  );
}

function normalizeHistory(
  history: VoiceAssistantHistoryMessage[]
): VoiceAssistantHistoryMessage[] {
  return history
    .map((message) => ({
      role: message.role,
      text: message.text.trim(),
    }))
    .filter((message) => message.text.length > 0)
    .slice(-10);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatusCode(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status);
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

function normalizeClientRequestError(error: unknown): Error {
  if (isAbortError(error)) {
    return new Error('__voice_timeout__');
  }

  if (error instanceof TypeError) {
    return new Error('__voice_network__');
  }

  return error instanceof Error ? error : new Error('Voice assistant request failed.');
}

function shouldRetryRequest(error: unknown): boolean {
  return isAbortError(error) || error instanceof TypeError;
}

function shouldFallbackToLegacyEndpoint(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const statusCode = (error as VoiceAssistantRequestError).statusCode;
  return statusCode === 404 || statusCode === 405;
}

function countPatternMatches(value: string, pattern: RegExp): number {
  return value.match(pattern)?.length ?? 0;
}

function inferVoiceAssistantLanguage(text: string, fallbackLanguage: string): string {
  const cleaned = text.trim();
  if (!cleaned) {
    return normalizeVoiceAssistantLanguage(fallbackLanguage);
  }

  const normalizedFallback = normalizeVoiceAssistantLanguage(fallbackLanguage);
  const folded = cleaned
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const arabicScriptPresent = ARABIC_SCRIPT_RE.test(cleaned);
  const darijaScore = countPatternMatches(folded, TUNISIAN_LATIN_HINT_RE);
  const arabiziScore = countPatternMatches(folded, ARABIZI_HINT_RE);
  let frenchScore = countPatternMatches(folded, FRENCH_HINT_RE);
  const englishScore = countPatternMatches(folded, ENGLISH_HINT_RE);

  if (FRENCH_ACCENT_RE.test(cleaned)) {
    frenchScore += 2;
  }

  const arabicScore = (arabicScriptPresent ? 4 : 0) + darijaScore * 2 + arabiziScore;
  if (arabicScore > 0 && (arabicScriptPresent || arabicScore >= frenchScore && arabicScore >= englishScore)) {
    return 'ar-tn';
  }
  if (frenchScore > englishScore) {
    return 'fr';
  }
  if (englishScore > frenchScore) {
    return 'en';
  }
  if (arabicScore > 0) {
    return 'ar-tn';
  }

  return normalizedFallback;
}

function normalizeVoiceAssistantReply(
  payload: FlatBackendVoiceChatResponse | StructuredBackendVoiceAssistantResponse,
  requestedLanguage: VoiceAssistantRequestLanguage,
  apiUrl: string
): VoiceAssistantReply {
  const fallbackLanguage = normalizeRequestedLanguageFallback(requestedLanguage);

  if (isFlatBackendVoiceChatResponse(payload)) {
    const inferredDetectedLanguage = inferVoiceAssistantLanguage(
      payload.transcript,
      fallbackLanguage
    );
    const detectedLanguage = normalizeVoiceAssistantLanguage(
      payload.detected_language ?? inferredDetectedLanguage
    );
    const replyLanguage = normalizeVoiceAssistantLanguage(
      payload.reply_language ??
        inferVoiceAssistantLanguage(payload.reply || payload.transcript, detectedLanguage)
    );

    return {
      audioUrl: resolveMediaUrl(
        typeof payload.audio_url === 'string' ? payload.audio_url : '',
        apiUrl
      ),
      audioBase64: null,
      confidence: 0,
      detectedLanguage,
      mimeType: 'audio/mpeg',
      processingMs: 0,
      replyLanguage,
      replyText: payload.reply.trim(),
      transcriptText: payload.transcript.trim(),
    };
  }

  const structuredTranscript = payload.result.transcript_text ?? '';
  const structuredReply = payload.result.reply_text ?? '';
  const fallbackResultLanguage = normalizeVoiceAssistantLanguage(
    payload.language ??
      inferVoiceAssistantLanguage(
        `${structuredTranscript} ${structuredReply}`.trim(),
        fallbackLanguage
      )
  );

  return {
    audioUrl: resolveMediaUrl(
      typeof payload.result.audio_url === 'string' ? payload.result.audio_url : '',
      apiUrl
    ),
    audioBase64: payload.result.audio_base64 ?? null,
    confidence: payload.confidence,
    detectedLanguage: normalizeVoiceAssistantLanguage(
      payload.result.detected_language ??
        inferVoiceAssistantLanguage(structuredTranscript, fallbackResultLanguage)
    ),
    mimeType: payload.result.mime_type,
    processingMs: payload.meta.processing_ms,
    replyLanguage: normalizeVoiceAssistantLanguage(
      payload.result.reply_language ??
        inferVoiceAssistantLanguage(
          structuredReply || structuredTranscript,
          fallbackResultLanguage
        )
    ),
    replyText: payload.result.reply_text.trim(),
    transcriptText: payload.result.transcript_text.trim(),
  };
}

function normalizeRequestedLanguageFallback(language: VoiceAssistantRequestLanguage): string {
  if (language === 'auto') {
    return 'en';
  }

  return normalizeVoiceAssistantLanguage(language);
}

function normalizeVoiceAssistantLanguage(language: string): string {
  const normalized = language.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized || normalized === 'auto') {
    return 'en';
  }

  if (normalized === 'darija' || normalized === 'tunisian-arabic') {
    return 'ar-tn';
  }

  if (
    normalized === 'ar' ||
    normalized === 'fr' ||
    normalized === 'en' ||
    normalized.startsWith('ar-') ||
    normalized.startsWith('fr-') ||
    normalized.startsWith('en-')
  ) {
    return normalized;
  }

  return normalized;
}

function shouldTryNextApiBaseUrl(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  const statusCode = (error as VoiceAssistantRequestError).statusCode;
  return (
    error.message === '__voice_network__' ||
    error.message === '__voice_timeout__' ||
    statusCode === 404 ||
    statusCode === 405
  );
}

function buildDefaultVoiceAssistantEndpointUrls(apiUrl: string): string[] {
  const primary = `${apiUrl}/ai/voice-assistant`;
  const fallback = `${apiUrl}/ai/voice-assistant/chat`;
  return Array.from(new Set([primary, fallback]));
}

async function buildVoiceAssistantEndpointUrls(apiUrl: string): Promise<string[]> {
  const defaultUrls = buildDefaultVoiceAssistantEndpointUrls(apiUrl);
  const primary = `${apiUrl}/ai/voice-assistant`;
  const chat = `${apiUrl}/ai/voice-assistant/chat`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), VOICE_ASSISTANT_HEALTH_TIMEOUT_MS);

  try {
    const response = await fetch(`${apiUrl}/health`, {
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      return defaultUrls;
    }

    const payload = (await response.json()) as VoiceAssistantHealthPayload;
    const voiceAssistantEnabled = payload?.voice_assistant?.enabled === true;
    const voiceChatEnabled = payload?.voice_chat?.enabled === true;

    if (voiceChatEnabled && !voiceAssistantEnabled) {
      return [chat, primary];
    }

    if (voiceAssistantEnabled && !voiceChatEnabled) {
      return [primary, chat];
    }

    return defaultUrls;
  } catch {
    return defaultUrls;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function requestVoiceAssistantReply(
  fileUri: string,
  language: VoiceAssistantRequestLanguage,
  history: VoiceAssistantHistoryMessage[]
): Promise<VoiceAssistantReply> {
  const normalizedUri = fileUri.trim();
  if (!normalizedUri) {
    throw new Error('A valid audio file URI is required.');
  }

  const apiUrls = resolveApiBaseUrls();
  const accessToken = getSanitizedAccessToken(useAuthStore.getState().accessToken);
  let lastError: Error | null = null;

  for (const apiUrl of apiUrls) {
    const endpointUrls = await buildVoiceAssistantEndpointUrls(apiUrl);
    let shouldTryNextApiUrl = false;

    for (const endpointUrl of endpointUrls) {
      for (let attempt = 0; attempt < VOICE_ASSISTANT_MAX_ATTEMPTS; attempt += 1) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), VOICE_ASSISTANT_REQUEST_TIMEOUT_MS);

        try {
          console.log(
            `[voice-assistant] starting upload to ${endpointUrl} (attempt ${attempt + 1})`
          );
          const response = await fetch(endpointUrl, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            },
            body: await buildAudioFormData(normalizedUri, language, history),
            signal: controller.signal,
          });

          const payload = await parseResponseBody(response);
          if (!response.ok) {
            const requestError = createVoiceAssistantRequestError(
              getErrorMessage(
                payload,
                `Voice assistant request failed with status ${response.status}.`
              ),
              response.status
            );

            const endpointMissing = response.status === 404 || response.status === 405;
            if (endpointMissing && endpointUrl !== endpointUrls[endpointUrls.length - 1]) {
              lastError = requestError;
              break;
            }

            if (
              attempt < VOICE_ASSISTANT_MAX_ATTEMPTS - 1 &&
              isRetryableStatusCode(response.status)
            ) {
              lastError = requestError;
              await wait(VOICE_ASSISTANT_RETRY_DELAY_MS * (attempt + 1));
              continue;
            }

            throw requestError;
          }

          if (!payload || typeof payload !== 'object') {
            throw new Error('Backend returned an invalid voice assistant response.');
          }

          if (isFlatBackendVoiceChatResponse(payload) || isLegacyBackendVoiceChatResponse(payload)) {
            rememberApiBaseUrl(apiUrl);
            return normalizeVoiceAssistantReply(payload, language, apiUrl);
          }

          throw new Error('Backend returned an invalid voice assistant response.');
        } catch (error) {
          const normalizedError = normalizeClientRequestError(error);

          if (attempt < VOICE_ASSISTANT_MAX_ATTEMPTS - 1 && shouldRetryRequest(error)) {
            lastError = normalizedError;
            await wait(VOICE_ASSISTANT_RETRY_DELAY_MS * (attempt + 1));
            continue;
          }

          console.warn('[voice-assistant] voice assistant request failed', {
            apiUrl,
            endpointUrl,
            attempt: attempt + 1,
            error: normalizedError,
          });

          if (
            endpointUrl !== endpointUrls[endpointUrls.length - 1] &&
            shouldFallbackToLegacyEndpoint(normalizedError)
          ) {
            lastError = normalizedError;
            break;
          }

          if (shouldTryNextApiBaseUrl(normalizedError)) {
            lastError = normalizedError;
            shouldTryNextApiUrl = true;
            break;
          }

          throw normalizedError;
        } finally {
          clearTimeout(timeoutId);
        }
      }

      if (shouldTryNextApiUrl) {
        break;
      }
    }

    if (shouldTryNextApiUrl) {
      continue;
    }
  }

  throw lastError ?? new Error('Voice assistant request failed.');
}
