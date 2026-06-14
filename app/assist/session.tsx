import { useEmergencyCallController } from '@/components/EmergencyCallProvider';
import { translate, type TranslationOptions } from '@/i18n/translations';
import { hapticFeedback, speak } from '@/services/accessibility';
import { api, isApiRequestError } from '@/services/apiClient';
import {
  subscribeEmergencyCallDebug,
  type EmergencyCallLogEntry,
} from '@/services/emergencyCallDebug';
import {
  sendManualEmergencyLocationUpdate,
  startEmergencyLocationTracking,
  stopEmergencyLocationTracking,
} from '@/services/emergencyLocationTracking';
import { triggerEmergency } from '@/services/emergencyService';
import { realtimeClient } from '@/services/realtime';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { AssistanceSession, EmergencyAlert, RealtimeEnvelope } from '@/types/emergency';
import { mergeAssistanceSessionState } from '@/utils/assistanceSessionState';
import { getSettingsRouteForMode } from '@/utils/appRoutes';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';
import { resolveCallLanguage } from '@/utils/callLanguage';
import { FontAwesome5 } from '@expo/vector-icons';
import { AudioModule, RecordingPresets, useAudioRecorder } from 'expo-audio';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const FINAL_SESSION_STATUSES = new Set(['ended', 'cancelled']);
const LIVE_SESSION_STATUSES = new Set(['pending', 'accepted', 'connecting', 'connected']);
type VoiceCallState =
  | 'idle'
  | 'preparing'
  | 'waiting'
  | 'ringing'
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'ended';
type VoiceStatusPresentation = {
  label: string;
  description: string;
  accentColor: string;
  backgroundColor: string;
  borderColor: string;
};

function statusColor(status: string, sessionType: string): string {
  switch (status) {
    case 'connected':
      return '#16A34A';
    case 'accepted':
    case 'connecting':
      return '#0EA5E9';
    case 'ended':
    case 'cancelled':
    case 'failed':
      return '#64748B';
    default:
      return sessionType === 'emergency' ? '#DC2626' : '#F59E0B';
  }
}

function formatTimestamp(value?: string | null): string {
  if (!value) {
    return '';
  }

  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

function formatCoordinate(value?: number | null): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  return value.toFixed(5);
}

function formatSessionLocation(session: AssistanceSession | null): string | null {
  if (!session) {
    return null;
  }

  const latitude = formatCoordinate(session.latitude);
  const longitude = formatCoordinate(session.longitude);
  if (!latitude || !longitude) {
    return null;
  }

  const accuracyText =
    typeof session.location_accuracy === 'number' && Number.isFinite(session.location_accuracy)
      ? ` (${Math.round(session.location_accuracy)} m)`
      : '';

  return `${latitude}, ${longitude}${accuracyText}`;
}

function resolveEffectiveCallState(
  callState: VoiceCallState,
  sessionStatus: string | null | undefined
): VoiceCallState {
  if (sessionStatus === 'ended' || sessionStatus === 'cancelled') {
    return 'ended';
  }

  if (callState !== 'idle') {
    return callState;
  }

  switch (sessionStatus) {
    case 'connected':
      return 'connected';
    case 'connecting':
      return 'connecting';
    case 'failed':
      return 'failed';
    case 'accepted':
      return 'waiting';
    default:
      return callState;
  }
}

function formatDebugPayload(data?: Record<string, unknown>) {
  if (!data || Object.keys(data).length === 0) {
    return null;
  }

  try {
    return JSON.stringify(data);
  } catch {
    return '[unserializable debug payload]';
  }
}

function isMissingAssistantConnectionError(error: unknown): boolean {
  if (!isApiRequestError(error)) {
    return false;
  }

  const bodyText =
    typeof error.body === 'string'
      ? error.body
      : error.body
        ? JSON.stringify(error.body)
        : '';
  const detail = `${error.message} ${bodyText}`.toLowerCase();

  return (
    error.status === 404 ||
    error.status === 409 ||
    (error.status === 400 &&
      (detail.includes('assistant') ||
        detail.includes('pair') ||
        detail.includes('connect'))) ||
    detail.includes('pairing') ||
    detail.includes('paired') ||
    (detail.includes('assistant') && detail.includes('connect'))
  );
}

type SessionFallbackState = {
  kind: 'assistant_unavailable' | 'generic';
  message: string;
};

function mergeSessionLocation(session: AssistanceSession, event: RealtimeEnvelope): AssistanceSession {
  return {
    ...session,
    latitude: typeof event.latitude === 'number' ? event.latitude : session.latitude,
    longitude: typeof event.longitude === 'number' ? event.longitude : session.longitude,
    location_accuracy:
      typeof event.accuracy === 'number' ? event.accuracy : session.location_accuracy,
    last_location_at:
      typeof event.timestamp === 'string' ? event.timestamp : session.last_location_at,
  };
}

export default function AssistSessionScreen() {
  const params = useLocalSearchParams<{ type?: string; sessionId?: string }>();
  const language = useSettingsStore((state) => state.settings.language);
  const mode = useSettingsStore((state) => state.settings.mode);
  const currentUserId = useSettingsStore((state) => state.userId);
  const role = useAuthStore((state) => state.role);
  const clearIncomingEmergency = useAppStore((state) => state.clearIncomingEmergency);
  const setIncomingEmergency = useAppStore((state) => state.setIncomingEmergency);
  const setActiveSession = useAppStore((state) => state.setActiveSession);
  const upsertSession = useAppStore((state) => state.upsertSession);
  const upsertAlert = useAppStore((state) => state.upsertAlert);
  const [cameraPermission] = useCameraPermissions();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const cameraRef = useRef<CameraView>(null);
  const locationTrackingStartedRef = useRef(false);
  const sessionRef = useRef<AssistanceSession | null>(null);
  const autoCloseTriggeredRef = useRef(false);
  const callStartAnnouncedRef = useRef(false);
  const callEndAnnouncedRef = useRef(false);
  const unansweredPromptedSessionIdRef = useRef<string | null>(null);
  const declineAnnouncedSessionIdRef = useRef<string | null>(null);

  const requestedType = params.type ?? 'help';
  const [sessionId, setSessionId] = useState<string | null>(
    typeof params.sessionId === 'string' ? params.sessionId : null
  );
  const [session, setSession] = useState<AssistanceSession | null>(null);
  const [latestAlert, setLatestAlert] = useState<EmergencyAlert | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [retryingCall, setRetryingCall] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [debugLogs, setDebugLogs] = useState<EmergencyCallLogEntry[]>([]);
  const [sessionFallback, setSessionFallback] = useState<SessionFallbackState | null>(null);
  const voiceCall = useEmergencyCallController();
  const callLanguage = useMemo(() => resolveCallLanguage(language), [language]);
  const t = useCallback(
    (key: string, options?: TranslationOptions) => translate(key, callLanguage, options),
    [callLanguage]
  );

  const applySessionUpdate = useCallback(
    (nextSession: AssistanceSession) => {
      const resolvedSession = mergeAssistanceSessionState(sessionRef.current, nextSession);
      sessionRef.current = resolvedSession;
      setSession(resolvedSession);
      upsertSession(resolvedSession);
      setActiveSession(resolvedSession);
    },
    [setActiveSession, upsertSession]
  );

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const isEmergencySession = (session?.session_type ?? requestedType) === 'emergency';
  const isUserAssistant = Boolean(role === 'assistant' || currentUserId === session?.assistant_user_id);
  const hangupCall = voiceCall.hangup;
  const displayedRemoteName = useMemo(
    () =>
      isUserAssistant
        ? session?.blind_user_name || t('dashboard.pairedUsers')
        : session?.assistant_user_name || t('assist.title'),
    [isUserAssistant, session?.assistant_user_name, session?.blind_user_name, t]
  );
  const incomingLocation = useMemo(() => formatSessionLocation(session), [session]);
  const effectiveCallState = useMemo<VoiceCallState>(
    () => resolveEffectiveCallState(voiceCall.callState, session?.status),
    [session?.status, voiceCall.callState]
  );
  const voiceStatus = useMemo<VoiceStatusPresentation>(() => {
    switch (effectiveCallState) {
      case 'preparing':
        return {
          label: t('assist.preparingCall', { defaultValue: 'Preparing secure voice call' }),
          description: t('assist.callAccessibilityHint', {
            defaultValue:
              'The app is activating the microphone and speaker so the call can start hands-free.',
          }),
          accentColor: '#FDE68A',
          backgroundColor: '#3F2D0A',
          borderColor: '#B45309',
        };
      case 'waiting':
      case 'ringing':
        return {
          label: t('assist.waitingForConnection', {
            defaultValue: 'Waiting for the other person to join',
          }),
          description: isUserAssistant
            ? t('assist.waitingForUserJoin', {
                defaultValue: 'The voice session will connect automatically as soon as the user joins.',
              })
            : t('assist.waitingForAssistantJoin', {
                defaultValue: 'Waiting for your assistant to accept the request.',
              }),
          accentColor: '#BAE6FD',
          backgroundColor: '#082F49',
          borderColor: '#0284C7',
        };
      case 'connecting':
        return {
          label: t('assist.callConnecting', { defaultValue: 'Connecting the call' }),
          description: t('assist.callAccessibilityHint', {
            defaultValue:
              'Keep the phone nearby. Microphone and speaker stay active so you can talk normally.',
          }),
          accentColor: '#BFDBFE',
          backgroundColor: '#172554',
          borderColor: '#2563EB',
        };
      case 'connected':
        return {
          label: t('assist.callReady', { defaultValue: 'Voice channel ready' }),
          description: isUserAssistant
            ? t('assist.userConnected', {
                defaultValue:
                  'User connected. Two-way voice is live now, and you can speak normally.',
              })
            : t('assist.assistantConnected', {
                defaultValue:
                  'Assistant connected. Speak normally and your assistant will hear you immediately.',
              }),
          accentColor: '#BBF7D0',
          backgroundColor: '#052E16',
          borderColor: '#16A34A',
        };
      case 'failed':
        return {
          label: t('assist.callFailed', { defaultValue: 'Call connection failed' }),
          description:
            voiceCall.errorMessage ??
            t('assist.callFailedRecovery', {
              defaultValue:
                'The live voice link dropped. Retry to reconnect, or end the session if needed.',
            }),
          accentColor: '#FECACA',
          backgroundColor: '#3F0B13',
          borderColor: '#DC2626',
        };
      case 'ended':
        return {
          label: t('assist.callEnded', { defaultValue: 'Call ended.' }),
          description: t('assist.callEndedDescription', {
            defaultValue: 'The voice conversation has ended.',
          }),
          accentColor: '#CBD5E1',
          backgroundColor: '#0F172A',
          borderColor: '#475569',
        };
      default:
        return {
          label: t('assist.callIdle', {
            defaultValue: 'Call will start automatically after acceptance',
          }),
          description: t('assist.callAccessibilityHint', {
            defaultValue:
              'When the call is accepted, microphone and speaker stay open for a normal conversation.',
          }),
          accentColor: '#E2E8F0',
          backgroundColor: '#0F172A',
          borderColor: '#334155',
        };
    }
  }, [effectiveCallState, isUserAssistant, t, voiceCall.errorMessage]);
  const canRetryCall = effectiveCallState === 'failed' && voiceCall.retrySupported;

  const loadSession = useCallback(
    async (targetSessionId: string) => {
      const nextSession = await api.get<AssistanceSession>(`/assist/sessions/${targetSessionId}`);
      applySessionUpdate(nextSession);
      setSessionId(nextSession.id);
      return nextSession;
    },
    [applySessionUpdate]
  );

  const initializeSession = useCallback(async () => {
    setLoading(true);
    setSessionFallback(null);
    try {
      if (sessionId) {
        await loadSession(sessionId);
        return;
      }

      if (requestedType === 'emergency') {
        const response = await triggerEmergency({
          triggerSource: 'manual',
          navigate: false,
        });

        if (!response?.session) {
          throw new Error(t('common.error'));
        }

        applySessionUpdate(response.session);
        setSessionId(response.session.id);
        if (response.alert) {
          setLatestAlert(response.alert);
          upsertAlert(response.alert);
        }
        return;
      }

      const createdSession = await api.post<AssistanceSession>('/assist/sessions', {
        session_type: requestedType,
      });
      applySessionUpdate(createdSession);
      setSessionId(createdSession.id);
      await hapticFeedback('success');
      await speak('assist.requesting', callLanguage);
    } catch (error: unknown) {
      const missingAssistant =
        requestedType !== 'emergency' && isMissingAssistantConnectionError(error);
      const message = missingAssistant
        ? String(
            t('assist.noAssistantConnectedMessage', {
              defaultValue:
                'No assistant is connected yet. You can continue using the app and connect one later from Settings.',
            })
          )
        : error instanceof Error && error.message
          ? error.message
          : t('common.error');

      setSessionFallback({
        kind: missingAssistant ? 'assistant_unavailable' : 'generic',
        message,
      });
      await hapticFeedback(missingAssistant ? 'warning' : 'error');
      await speak(message, callLanguage);
    } finally {
      setLoading(false);
    }
  }, [
    callLanguage,
    loadSession,
    requestedType,
    sessionId,
    t,
    applySessionUpdate,
    upsertAlert,
  ]);

  useEffect(() => {
    void initializeSession();
  }, [initializeSession]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const unsubscribe = realtimeClient.subscribe((event: RealtimeEnvelope) => {
      if (event.session && event.session.id === sessionId) {
        applySessionUpdate(event.session);

        if (FINAL_SESSION_STATUSES.has(event.session.status) && isEmergencySession) {
          void stopEmergencyLocationTracking(event.session.id);
        }
      }

      if (event.alert && event.alert.session_id === sessionId) {
        setLatestAlert(event.alert);
        upsertAlert(event.alert);
      }

      if (event.type === 'location.update' && event.session_id === sessionId) {
        const currentSession = sessionRef.current;
        if (!currentSession) {
          return;
        }

        applySessionUpdate(mergeSessionLocation(currentSession, event));
      }
    });

    return unsubscribe;
  }, [applySessionUpdate, isEmergencySession, sessionId, upsertAlert]);

  useEffect(() => {
    if (
      !sessionId ||
      !session ||
      !isEmergencySession ||
      currentUserId !== session.blind_user_id ||
      !LIVE_SESSION_STATUSES.has(session.status) ||
      locationTrackingStartedRef.current
    ) {
      return;
    }

    locationTrackingStartedRef.current = true;
    void startEmergencyLocationTracking(sessionId).catch(() => {
      locationTrackingStartedRef.current = false;
    });
  }, [currentUserId, isEmergencySession, session, sessionId]);

  useEffect(() => {
    if (!session || !FINAL_SESSION_STATUSES.has(session.status)) {
      return;
    }

    locationTrackingStartedRef.current = false;
  }, [session]);

  useEffect(() => {
    if (!__DEV__) {
      return;
    }

    return subscribeEmergencyCallDebug((entries) => {
      setDebugLogs((current) => {
        const currentLastId = current[current.length - 1]?.id ?? null;
        const nextLastId = entries[entries.length - 1]?.id ?? null;

        if (current.length === entries.length && currentLastId === nextLastId) {
          return current;
        }

        return entries;
      });
    });
  }, []);

  const refreshSession = useCallback(async () => {
    if (!sessionId) {
      return;
    }

    setRefreshing(true);
    try {
      await loadSession(sessionId);
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : t('common.error');
      Alert.alert(t('common.error'), message);
    } finally {
      setRefreshing(false);
    }
  }, [loadSession, sessionId, t]);

  const acceptSession = useCallback(async () => {
    if (!sessionId || !session) {
      return;
    }

    const appState = useAppStore.getState();
    const shouldRestoreIncoming =
      appState.incomingEmergency?.session?.id === sessionId ||
      appState.incomingEmergency?.alert?.session_id === sessionId;
    const incomingSnapshot = shouldRestoreIncoming ? appState.incomingEmergency : null;

    setActionLoading(true);
    if (shouldRestoreIncoming) {
      clearIncomingEmergency();
    }
    try {
      const nextSession =
        session.session_type === 'emergency'
          ? await api.post<AssistanceSession>(`/assist/sessions/${sessionId}/accept`, {})
          : await api.patch<AssistanceSession>(`/assist/sessions/${sessionId}`, { status: 'accepted' });

      applySessionUpdate(nextSession);
      await hapticFeedback('success');
      await speak(
        session.session_type === 'emergency' ? 'assist.acceptedEmergency' : 'assist.connected',
        callLanguage
      );
    } catch (error: unknown) {
      if (incomingSnapshot) {
        setIncomingEmergency(incomingSnapshot);
      }
      const message = error instanceof Error && error.message ? error.message : t('common.error');
      await hapticFeedback('error');
      Alert.alert(t('common.error'), message);
    } finally {
      setActionLoading(false);
    }
  }, [
    applySessionUpdate,
    callLanguage,
    clearIncomingEmergency,
    session,
    sessionId,
    setIncomingEmergency,
    t,
  ]);

  const declineSession = useCallback(async () => {
    if (!sessionId) {
      clearIncomingEmergency();
      router.back();
      return;
    }

    const appState = useAppStore.getState();
    const shouldRestoreIncoming =
      appState.incomingEmergency?.session?.id === sessionId ||
      appState.incomingEmergency?.alert?.session_id === sessionId;
    const incomingSnapshot = shouldRestoreIncoming ? appState.incomingEmergency : null;

    setActionLoading(true);
    if (shouldRestoreIncoming) {
      clearIncomingEmergency();
    }
    try {
      const nextSession = await api.patch<AssistanceSession>(`/assist/sessions/${sessionId}`, {
        status: 'cancelled',
      });
      applySessionUpdate(nextSession);
      await hapticFeedback('warning');
      router.back();
    } catch (error: unknown) {
      if (incomingSnapshot) {
        setIncomingEmergency(incomingSnapshot);
      }
      const message = error instanceof Error && error.message ? error.message : t('common.error');
      await hapticFeedback('error');
      Alert.alert(t('common.error'), message);
    } finally {
      setActionLoading(false);
    }
  }, [applySessionUpdate, clearIncomingEmergency, sessionId, setIncomingEmergency, t]);

  useEffect(() => {
    callStartAnnouncedRef.current = false;
    callEndAnnouncedRef.current = false;
    unansweredPromptedSessionIdRef.current = null;
    declineAnnouncedSessionIdRef.current = null;
    autoCloseTriggeredRef.current = false;
  }, [sessionId]);

  useEffect(() => {
    if (effectiveCallState !== 'connected' || callStartAnnouncedRef.current) {
      return;
    }

    callStartAnnouncedRef.current = true;
    callEndAnnouncedRef.current = false;
    void speak(
      isUserAssistant
        ? t('assist.userConnected', { defaultValue: 'User connected.' })
        : t('assist.assistantConnected', { defaultValue: 'Assistant connected.' }),
      callLanguage
    );
  }, [callLanguage, effectiveCallState, isUserAssistant, t]);

  useEffect(() => {
    const hasEnded =
      effectiveCallState === 'ended' ||
      Boolean(session && (session.status === 'ended' || session.status === 'cancelled'));

    if (!hasEnded || callEndAnnouncedRef.current) {
      return;
    }

    callEndAnnouncedRef.current = true;
    callStartAnnouncedRef.current = false;
    if (!isUserAssistant) {
      void speak(t('assist.callEnded', { defaultValue: 'Call ended.' }), callLanguage);
    }
  }, [callLanguage, effectiveCallState, isUserAssistant, session, t]);

  useEffect(() => {
    const shouldClose =
      effectiveCallState === 'ended' ||
      Boolean(session && FINAL_SESSION_STATUSES.has(session.status));

    if (!shouldClose || autoCloseTriggeredRef.current) {
      return;
    }

    autoCloseTriggeredRef.current = true;

    const timeout = setTimeout(() => {
      setActiveSession(null);
      locationTrackingStartedRef.current = false;
      void stopEmergencyLocationTracking(sessionId ?? undefined);
      router.back();
    }, 350);

    return () => clearTimeout(timeout);
  }, [effectiveCallState, session, sessionId, setActiveSession]);

  useEffect(() => {
    if (!session || isUserAssistant || session.status !== 'cancelled') {
      return;
    }

    if (declineAnnouncedSessionIdRef.current === session.id) {
      return;
    }

    declineAnnouncedSessionIdRef.current = session.id;
    void speak(
      t('assist.callDeclined', {
        defaultValue: 'Your assistant declined the call.',
      }),
      callLanguage
    );
  }, [callLanguage, isUserAssistant, session, t]);

  useEffect(() => {
    if (!session || isUserAssistant || session.status !== 'pending') {
      return;
    }

    if (unansweredPromptedSessionIdRef.current === session.id) {
      return;
    }

    const timeout = setTimeout(() => {
      const latestSession = sessionRef.current;
      if (!latestSession || latestSession.id !== session.id || latestSession.status !== 'pending') {
        return;
      }

      unansweredPromptedSessionIdRef.current = session.id;
      void speak(
        t('assist.noAnswerYet', {
          defaultValue: 'Your assistant has not answered yet.',
        }),
        callLanguage
      );
    }, 30000);

    return () => clearTimeout(timeout);
  }, [callLanguage, isUserAssistant, session, t]);

  const endSession = useCallback(async () => {
    if (!sessionId) {
      router.back();
      return;
    }

    setActionLoading(true);
    hangupCall();
    if (isEmergencySession) {
      void stopEmergencyLocationTracking(sessionId);
    }
    locationTrackingStartedRef.current = false;
    setActiveSession(null);
    setActionLoading(false);
    router.back();

    void (async () => {
      try {
        if (session?.session_type === 'emergency') {
          await api.post(`/assist/sessions/${sessionId}/end`, {});
          return;
        }

        await api.patch(`/assist/sessions/${sessionId}`, { status: 'ended' });
      } catch {
        // The live call already ended locally. Backend sync is best-effort here.
      }
    })();
  }, [hangupCall, isEmergencySession, session?.session_type, sessionId, setActiveSession]);

  const retryVoiceCall = useCallback(async () => {
    setRetryingCall(true);
    try {
      callStartAnnouncedRef.current = false;
      callEndAnnouncedRef.current = false;
      const restarted = await voiceCall.retry();
      if (!restarted) {
        throw new Error(t('assist.callFailed', { defaultValue: 'Call connection failed' }));
      }

      await hapticFeedback('success');
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : t('common.error');
      Alert.alert(t('common.error'), message);
    } finally {
      setRetryingCall(false);
    }
  }, [t, voiceCall]);

  const startRecording = useCallback(async () => {
    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(t('common.error'), t('assist.microphoneRequired'));
        return;
      }

      recorder.record();
      setIsRecording(true);
      await hapticFeedback('medium');
    } catch {
      await hapticFeedback('error');
    }
  }, [recorder, t]);

  const stopRecording = useCallback(async () => {
    if (!sessionId) {
      return;
    }

    setIsRecording(false);
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (uri) {
        await api.uploadFile(`/assist/sessions/${sessionId}/push-to-talk`, uri, 'file');
        await hapticFeedback('success');
      }
    } catch {
      await hapticFeedback('error');
    }
  }, [recorder, sessionId]);

  const sendImage = useCallback(async () => {
    if (!cameraRef.current || !sessionId) {
      return;
    }

    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.7 });
      if (photo?.uri) {
        await api.uploadFile(`/assist/sessions/${sessionId}/send-image`, photo.uri, 'file');
        await hapticFeedback('success');
        await speak('assist.imageSent', callLanguage);
      }
    } catch {
      await hapticFeedback('error');
    }
  }, [callLanguage, sessionId]);

  const shareLocationNow = useCallback(async () => {
    if (!sessionId) {
      return;
    }

    const updated = await sendManualEmergencyLocationUpdate(sessionId);
    if (updated) {
      await hapticFeedback('success');
      await speak('assist.locationUpdated', callLanguage);
      void refreshSession();
      return;
    }

    await hapticFeedback('error');
    Alert.alert(t('common.error'), t('assist.locationUnavailable'));
  }, [callLanguage, refreshSession, sessionId, t]);

  if (loading) {
    return (
      <SafeAreaView style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#E11D48" />
        <Text style={styles.loadingText}>{t('common.loading')}</Text>
      </SafeAreaView>
    );
  }

  if (!session) {
    if (sessionFallback) {
      const isAssistantUnavailable = sessionFallback.kind === 'assistant_unavailable';

      return (
        <SafeAreaView style={styles.loadingContainer}>
          <View style={styles.fallbackCard}>
            <View style={styles.fallbackIcon}>
              <FontAwesome5
                name={isAssistantUnavailable ? 'link' : 'exclamation-triangle'}
                size={24}
                color={isAssistantUnavailable ? '#FACC15' : '#FCA5A5'}
              />
            </View>
            <Text style={styles.fallbackTitle}>
              {isAssistantUnavailable
                ? t('assist.noAssistantConnectedTitle', {
                    defaultValue: 'No assistant connected',
                  })
                : t('common.error')}
            </Text>
            <Text style={styles.fallbackBody}>{sessionFallback.message}</Text>

            <TouchableOpacity
              style={[styles.primaryActionButton, styles.fullWidthActionButton]}
              onPress={() => {
                void initializeSession();
              }}
              accessibilityRole="button"
              accessibilityLabel={t('common.retry')}
            >
              <FontAwesome5 name="sync" size={16} color="#FFFFFF" />
              <Text style={styles.primaryActionText}>{t('common.retry')}</Text>
            </TouchableOpacity>

            {isAssistantUnavailable ? (
              <TouchableOpacity
                style={[styles.secondaryActionButton, styles.fullWidthActionButton]}
                onPress={() => router.push(getSettingsRouteForMode(mode) as any)}
                accessibilityRole="button"
                accessibilityLabel={t('settings.title')}
              >
                <FontAwesome5 name="cog" size={16} color="#FFFFFF" />
                <Text style={styles.secondaryActionText}>{t('settings.title')}</Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={styles.ghostActionButton}
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel={t('common.back')}
            >
              <Text style={styles.ghostActionText}>{t('common.back')}</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      );
    }

    return (
      <SafeAreaView style={styles.loadingContainer}>
        <Text style={styles.loadingText}>{t('common.error')}</Text>
      </SafeAreaView>
    );
  }

  if (isUserAssistant && session.status === 'pending') {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.assistantIncomingCallScreen}>
          <View style={styles.assistantIncomingTop}>
            <View style={styles.assistantIncomingIcon}>
              <FontAwesome5
                name={session.session_type === 'emergency' ? 'exclamation-triangle' : 'phone'}
                size={28}
                color="#FFFFFF"
              />
            </View>
            <Text style={styles.assistantIncomingEyebrow}>
              {session.session_type === 'emergency'
                ? t('emergency.title')
                : t('assist.incomingCallTitle', { defaultValue: 'Incoming Call' })}
            </Text>
            <Text style={styles.assistantIncomingName}>{displayedRemoteName}</Text>
            <Text style={styles.assistantIncomingMeta}>{formatTimestamp(session.created_at)}</Text>
            {incomingLocation ? (
              <Text style={styles.assistantIncomingLocation}>
                {t('assist.incomingLocation', {
                  defaultValue: 'Location: {{location}}',
                  location: incomingLocation,
                })}
              </Text>
            ) : null}
          </View>

          <View style={styles.assistantIncomingActions}>
            <TouchableOpacity
              style={[styles.callActionButton, styles.declineButton]}
              onPress={() => {
                void declineSession();
              }}
              accessibilityRole="button"
              accessibilityLabel={t('assist.declineCall', { defaultValue: 'Decline' })}
              disabled={actionLoading}
            >
              {actionLoading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <>
                  <FontAwesome5 name="phone-slash" size={22} color="#FFFFFF" />
                  <Text style={styles.callActionText}>
                    {t('assist.declineCall', { defaultValue: 'Decline' })}
                  </Text>
                </>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.callActionButton, styles.acceptButton]}
              onPress={() => {
                void acceptSession();
              }}
              accessibilityRole="button"
              accessibilityLabel={t('assist.acceptCall', { defaultValue: 'Accept' })}
              disabled={actionLoading}
            >
              {actionLoading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <>
                  <FontAwesome5 name="phone" size={22} color="#FFFFFF" />
                  <Text style={styles.callActionText}>
                    {session.session_type === 'emergency'
                      ? t('assist.acceptEmergency')
                      : t('assist.acceptCall', { defaultValue: 'Accept' })}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.minimalCallScreen}>
        <View style={styles.minimalStatusCard}>
          <View
            style={[
              styles.connectionBadge,
              {
                backgroundColor: voiceStatus.backgroundColor,
                borderColor: voiceStatus.borderColor,
              },
            ]}
          >
            <Text style={[styles.connectionBadgeText, { color: voiceStatus.accentColor }]}>
              {voiceStatus.label}
            </Text>
          </View>
        </View>

        <Text accessibilityRole="header" style={styles.minimalCallName}>
          {displayedRemoteName}
        </Text>

        <Text style={styles.minimalCallHint}>{voiceStatus.description}</Text>

        {canRetryCall ? (
          <TouchableOpacity
            style={[styles.secondaryActionButton, styles.minimalRetryButton]}
            onPress={() => {
              void retryVoiceCall();
            }}
            accessibilityRole="button"
            accessibilityLabel={t('assist.retryCall', { defaultValue: 'Retry Call' })}
            disabled={retryingCall || actionLoading}
          >
            {retryingCall ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <>
                <FontAwesome5 name="sync" size={18} color="#FFFFFF" />
                <Text style={styles.secondaryActionText}>
                  {t('assist.retryCall', { defaultValue: 'Retry Call' })}
                </Text>
              </>
            )}
          </TouchableOpacity>
        ) : null}

        <TouchableOpacity
          style={[
            styles.minimalEndButton,
            actionLoading ? styles.minimalEndButtonDisabled : null,
          ]}
          onPress={() => {
            void endSession();
          }}
          accessibilityRole="button"
          accessibilityLabel={t('assist.endCall', { defaultValue: 'End call' })}
          disabled={actionLoading}
        >
          <FontAwesome5 name="phone-slash" size={34} color="#FFFFFF" />
          <Text style={styles.minimalEndButtonText}>
            {t('assist.endCall', { defaultValue: 'End Call' })}
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#071119',
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: '#071119',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 14,
  },
  loadingText: {
    color: '#D7E4EA',
    fontSize: 16,
  },
  fallbackCard: {
    width: '100%',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#22313D',
    backgroundColor: '#0F1B26',
    padding: 24,
    gap: 14,
    alignItems: 'center',
  },
  fallbackIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackTitle: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
  },
  fallbackBody: {
    color: '#CBD5E1',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  assistantIncomingCallScreen: {
    flex: 1,
    borderRadius: 32,
    marginHorizontal: 18,
    marginVertical: 24,
    backgroundColor: '#050B12',
    borderWidth: 2,
    borderColor: '#7F1D1D',
    paddingHorizontal: 24,
    paddingVertical: 32,
    justifyContent: 'space-between',
  },
  assistantIncomingTop: {
    alignItems: 'center',
    gap: 12,
    paddingTop: 28,
  },
  assistantIncomingIcon: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  assistantIncomingEyebrow: {
    color: '#FCA5A5',
    fontSize: 18,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 1.2,
    textAlign: 'center',
  },
  assistantIncomingName: {
    color: '#FFFFFF',
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '900',
    textAlign: 'center',
  },
  assistantIncomingMeta: {
    color: '#CBD5E1',
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    textAlign: 'center',
  },
  assistantIncomingLocation: {
    color: '#E2E8F0',
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  assistantIncomingActions: {
    gap: 18,
    paddingBottom: 16,
  },
  callActionButton: {
    minHeight: Math.max(92, STANDARD_BUTTON_HEIGHT + 28),
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 14,
    paddingHorizontal: 20,
  },
  acceptButton: {
    backgroundColor: '#16A34A',
  },
  declineButton: {
    backgroundColor: '#DC2626',
  },
  callActionText: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
    textAlign: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 10,
  },
  title: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
    marginHorizontal: 12,
  },
  statusBadge: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minWidth: 84,
    alignItems: 'center',
  },
  statusText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  content: {
    paddingHorizontal: 18,
    paddingBottom: 36,
    gap: 14,
  },
  emergencyBanner: {
    backgroundColor: '#B91C1C',
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emergencyBannerText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  primaryCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 20,
  },
  primaryTitle: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    marginBottom: 8,
  },
  primaryCopy: {
    color: '#D7E4EA',
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 10,
  },
  primaryMeta: {
    color: '#94A3B8',
    fontSize: 13,
    marginBottom: 4,
  },
  callCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 20,
    gap: 12,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sectionTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
  callStatus: {
    color: '#7DD3FC',
    fontSize: 20,
    fontWeight: '800',
  },
  callHint: {
    color: '#CBD5E1',
    fontSize: 14,
    lineHeight: 21,
  },
  primaryActionButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 18,
    backgroundColor: '#16A34A',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  fullWidthActionButton: {
    width: '100%',
  },
  primaryActionText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  secondaryActionButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    backgroundColor: '#334155',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  secondaryActionText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  ghostActionButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  ghostActionText: {
    color: '#E2E8F0',
    fontSize: 15,
    fontWeight: '700',
  },
  inlineActions: {
    flexDirection: 'row',
    gap: 10,
  },
  inlineActionButton: {
    flex: 1,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
  },
  inlineActionText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  mapCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 20,
  },
  locationMeta: {
    color: '#94A3B8',
    fontSize: 13,
  },
  mediaCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 20,
    gap: 14,
  },
  pttButton: {
    minHeight: 84,
    borderRadius: 20,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  pttButtonActive: {
    backgroundColor: '#DC2626',
  },
  pttText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  cameraShell: {
    minHeight: 220,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#22313D',
    backgroundColor: '#0B1620',
  },
  cameraPreview: {
    flex: 1,
  },
  cameraPlaceholder: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    padding: 20,
  },
  debugCard: {
    backgroundColor: '#08131E',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#1E293B',
    padding: 20,
    gap: 12,
  },
  debugRow: {
    gap: 4,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#162230',
  },
  debugTimestamp: {
    color: '#7DD3FC',
    fontSize: 11,
    fontWeight: '700',
  },
  debugMessage: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '600',
  },
  debugPayload: {
    color: '#94A3B8',
    fontSize: 11,
    lineHeight: 16,
  },
  emptyStateText: {
    color: '#94A3B8',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  minimalCallScreen: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    gap: 24,
  },
  minimalStatusCard: {
    alignItems: 'center',
  },
  minimalCallName: {
    color: '#FFFFFF',
    fontSize: 34,
    lineHeight: 42,
    fontWeight: '900',
    textAlign: 'center',
  },
  minimalCallHint: {
    color: '#CBD5E1',
    fontSize: 18,
    lineHeight: 28,
    fontWeight: '600',
    textAlign: 'center',
    maxWidth: 360,
  },
  connectionBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  connectionBadgeText: {
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  minimalRetryButton: {
    width: '100%',
    maxWidth: 320,
    minHeight: 72,
    borderRadius: 24,
    backgroundColor: '#334155',
  },
  minimalEndButton: {
    minWidth: 260,
    minHeight: 180,
    borderRadius: 36,
    backgroundColor: '#DC2626',
    borderWidth: 3,
    borderColor: '#FCA5A5',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 24,
    paddingVertical: 28,
  },
  minimalEndButtonDisabled: {
    opacity: 0.7,
  },
  minimalEndButtonText: {
    color: '#FFFFFF',
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '900',
    textAlign: 'center',
  },
  endButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 18,
    backgroundColor: '#DC2626',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginTop: 8,
  },
  endButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
});
