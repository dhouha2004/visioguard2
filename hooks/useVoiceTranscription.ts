import { useCallback, useState } from 'react';

import { ApiRequestError, api } from '@/services/apiClient';
import { useSettingsStore } from '@/stores/settingsStore';

type TranscriptionResultPayload = {
  text?: string;
  transcript?: string;
  transcript_text?: string;
};

type TranscriptionApiResponse = {
  ok?: boolean;
  message?: string;
  detail?: string;
  error_code?: string;
  details?: Record<string, unknown> | Array<Record<string, unknown>>;
  text?: string;
  transcript?: string;
  transcript_text?: string;
  result?: TranscriptionResultPayload;
};

type UseVoiceTranscriptionResult = {
  error: string | null;
  isTranscribing: boolean;
  sendVoiceToBackend: (fileUri: string) => Promise<string>;
};

const TRANSCRIPTION_REQUEST_TIMEOUT_MS = 12000;
const TRANSCRIPTION_RETRY_DELAY_MS = 800;
const TRANSCRIPTION_MAX_ATTEMPTS = 1;
const TRANSCRIPTION_PATH = '/stt/transcribe';
const TRANSCRIPTION_FIELD_NAME = 'file';

function getErrorMessage(payload: TranscriptionApiResponse | string | null, fallback: string): string {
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

function getErrorCode(payload: TranscriptionApiResponse | string | null): string | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  return typeof payload.error_code === 'string' && payload.error_code.trim()
    ? payload.error_code.trim()
    : null;
}

function getTranscriptText(payload: TranscriptionApiResponse | null | undefined): string {
  const candidates = [
    payload?.result?.text,
    payload?.result?.transcript_text,
    payload?.result?.transcript,
    payload?.text,
    payload?.transcript_text,
    payload?.transcript,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }

  return '';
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

function isNetworkRequestError(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }

  if (!(error instanceof Error) || !error.message) {
    return false;
  }

  const normalizedMessage = error.message.trim().toLowerCase();
  return (
    normalizedMessage.includes('unable to reach the backend') ||
    normalizedMessage.includes('network request failed') ||
    normalizedMessage.includes('failed to fetch') ||
    normalizedMessage.includes('fetch failed')
  );
}

function getTranscriptionTimeoutMessage(language: string): string {
  switch (language) {
    case 'fr':
      return 'La transcription vocale prend trop de temps. Veuillez reessayer.';
    case 'ar':
      return 'Voice transcription is taking too long. Please try again.';
    default:
      return 'Voice transcription is taking too long. Please try again.';
  }
}

function getTranscriptionNetworkMessage(language: string): string {
  switch (language) {
    case 'fr':
      return 'Impossible de joindre le service vocal pour le moment.';
    case 'ar':
      return 'Unable to reach the voice service right now.';
    default:
      return 'Unable to reach the voice service right now.';
  }
}

function getTranscriptionServiceUnavailableMessage(language: string): string {
  switch (language) {
    case 'fr':
      return 'Le service vocal est temporairement indisponible. Veuillez reessayer.';
    case 'ar':
      return 'The voice service is temporarily unavailable. Please try again.';
    default:
      return 'The voice service is temporarily unavailable. Please try again.';
  }
}

function getNoSpeechDetectedMessage(language: string): string {
  switch (language) {
    case 'fr':
      return "Aucune parole claire n'a ete detectee. Veuillez reessayer.";
    case 'ar':
      return 'No clear speech was detected. Please try again.';
    default:
      return 'No clear speech was detected. Please try again.';
  }
}

async function waitForRetry(delayMs: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

function localizeTranscriptionApiError(
  payload: TranscriptionApiResponse | string | null,
  fallback: string,
  language: string
): string {
  const errorCode = getErrorCode(payload);
  if (errorCode === 'NO_SPEECH_DETECTED' || errorCode === 'EMPTY_AUDIO') {
    return getNoSpeechDetectedMessage(language);
  }

  if (errorCode === 'TRANSCRIPTION_UNAVAILABLE') {
    return getTranscriptionServiceUnavailableMessage(language);
  }

  return getErrorMessage(payload, fallback);
}

function isRetriableTranscriptionError(
  error: Error | ApiRequestError,
  language: string,
  payload?: TranscriptionApiResponse | string | null
): boolean {
  if (error instanceof ApiRequestError) {
    if (error.status === 408 || error.status === 429 || error.status >= 500) {
      return true;
    }

    return getErrorCode(payload ?? (error.body as TranscriptionApiResponse | string | null)) ===
      'TRANSCRIPTION_UNAVAILABLE';
  }

  const normalizedMessage = error.message.trim().toLowerCase();
  return (
    normalizedMessage === getTranscriptionNetworkMessage(language).trim().toLowerCase() ||
    normalizedMessage === getTranscriptionTimeoutMessage(language).trim().toLowerCase() ||
    normalizedMessage === getTranscriptionServiceUnavailableMessage(language).trim().toLowerCase()
  );
}

function normalizeTranscriptionError(error: unknown, language: string): Error | ApiRequestError {
  if (error instanceof ApiRequestError) {
    return error;
  }

  if (isAbortError(error)) {
    return new Error(getTranscriptionTimeoutMessage(language));
  }

  if (isNetworkRequestError(error)) {
    return new Error(getTranscriptionNetworkMessage(language));
  }

  return error instanceof Error ? error : new Error('Voice transcription failed.');
}

export function useVoiceTranscription(): UseVoiceTranscriptionResult {
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const language = useSettingsStore((state) => state.settings.language);

  const sendVoiceToBackend = useCallback(async (fileUri: string): Promise<string> => {
    const normalizedUri = fileUri.trim();
    if (!normalizedUri) {
      const message = 'A valid audio file URI is required.';
      setError(message);
      throw new Error(message);
    }

    setIsTranscribing(true);
    setError(null);

    let lastError: Error | null = null;

    try {
      for (let attempt = 1; attempt <= TRANSCRIPTION_MAX_ATTEMPTS; attempt += 1) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TRANSCRIPTION_REQUEST_TIMEOUT_MS);

        try {
          console.log(
            `[VisioGuard] Starting upload to ${TRANSCRIPTION_PATH}`,
            { attempt, maxAttempts: TRANSCRIPTION_MAX_ATTEMPTS }
          );
          const payload = await api.uploadFile<TranscriptionApiResponse>(
            TRANSCRIPTION_PATH,
            normalizedUri,
            TRANSCRIPTION_FIELD_NAME,
            {
              language,
            },
            {
              signal: controller.signal,
            }
          );

          const transcriptText =
            typeof payload === 'object' && payload ? getTranscriptText(payload) : '';

          if (!transcriptText) {
            throw new Error(getNoSpeechDetectedMessage(language));
          }

          console.log(`[VisioGuard] Transcription completed via ${TRANSCRIPTION_PATH}`);
          return transcriptText;
        } catch (requestError) {
          const normalizedRequestError = normalizeTranscriptionError(requestError, language);
          const responsePayload =
            normalizedRequestError instanceof ApiRequestError
              ? (normalizedRequestError.body as TranscriptionApiResponse | string | null)
              : null;

          const message =
            normalizedRequestError instanceof ApiRequestError
              ? localizeTranscriptionApiError(
                  responsePayload,
                  normalizedRequestError.message ||
                    `Transcription request failed with status ${normalizedRequestError.status}.`,
                  language
                )
              : normalizedRequestError.message || 'Voice transcription failed.';

          lastError = new Error(message);

          if (
            isRetriableTranscriptionError(
              normalizedRequestError,
              language,
              responsePayload
            ) &&
            attempt < TRANSCRIPTION_MAX_ATTEMPTS
          ) {
            console.warn(
              `[VisioGuard] Voice transcription attempt ${attempt} failed, retrying.`,
              normalizedRequestError
            );
            await waitForRetry(TRANSCRIPTION_RETRY_DELAY_MS);
            continue;
          }

          throw lastError;
        } finally {
          clearTimeout(timeoutId);
        }
      }

      throw lastError ?? new Error('Voice transcription failed.');
    } catch (requestError) {
      const message =
        requestError instanceof Error && requestError.message
          ? requestError.message
          : 'Voice transcription failed.';

      console.warn('[VisioGuard] Voice transcription upload failed', requestError);
      setError(message);
      if (requestError instanceof Error) {
        throw requestError;
      }

      throw new Error(message);
    } finally {
      setIsTranscribing(false);
    }
  }, [language]);

  return {
    error,
    isTranscribing,
    sendVoiceToBackend,
  };
}
