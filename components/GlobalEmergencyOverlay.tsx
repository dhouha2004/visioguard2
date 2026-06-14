import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';

import { translate, type TranslationOptions } from '@/i18n/translations';
import {
  hapticFeedback,
  speak,
  startRepeatingHapticVibration,
  stopHapticVibration,
} from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { triggerEmergency } from '@/services/emergencyService';
import {
  startIncomingCallRingtone,
  stopIncomingCallRingtone,
} from '@/services/incomingCallFeedback';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';
import { resolveCallLanguage } from '@/utils/callLanguage';

type GlobalEmergencyOverlayProps = {
  children: ReactNode;
};

const TAP_DEBOUNCE_MS = 1200;

function formatRelativeTimestamp(value?: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    return new Date(value).toLocaleTimeString();
  } catch {
    return null;
  }
}

function formatCoordinate(value?: number | null): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  return value.toFixed(5);
}

function buildIncomingTimestamp(
  value: string | null | undefined,
  t: (key: string, options?: TranslationOptions) => string
) {
  return t('assist.incomingTimestamp', {
    defaultValue: 'Received at {{time}}',
    time: formatRelativeTimestamp(value) ?? t('common.loading', { defaultValue: 'Now' }),
  });
}

function buildIncomingStatus(
  callKind: 'emergency' | 'help' | 'call',
  status: string | null | undefined,
  t: (key: string, options?: TranslationOptions) => string
) {
  return t('assist.incomingStatus', {
    defaultValue: `${callKind === 'emergency' ? 'Emergency' : 'Call'} status: {{status}}`,
    status: (status ?? 'pending').replace(/_/g, ' '),
  });
}

function buildIncomingLocation(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
  accuracy: number | null | undefined,
  t: (key: string, options?: TranslationOptions) => string
) {
  const formattedLatitude = formatCoordinate(latitude);
  const formattedLongitude = formatCoordinate(longitude);

  if (!formattedLatitude || !formattedLongitude) {
    return t('assist.incomingLocationUnavailable', {
      defaultValue: 'Location: unavailable',
    });
  }

  const accuracyText =
    typeof accuracy === 'number' && Number.isFinite(accuracy)
      ? ` (${Math.round(accuracy)} m)`
      : '';

  return t('assist.incomingLocation', {
    defaultValue: 'Location: {{location}}',
    location: `${formattedLatitude}, ${formattedLongitude}${accuracyText}`,
  });
}

function buildIncomingTitle(
  callKind: 'emergency' | 'help' | 'call',
  t: (key: string, options?: TranslationOptions) => string
) {
  if (callKind === 'emergency') {
    return t('emergency.title');
  }

  return t('assist.incomingCallTitle', { defaultValue: 'Incoming Call' });
}

function buildAcceptLabel(
  callKind: 'emergency' | 'help' | 'call',
  t: (key: string, options?: TranslationOptions) => string
) {
  if (callKind === 'emergency') {
    return t('assist.acceptEmergency');
  }

  return t('assist.acceptCall', { defaultValue: 'Accept Call' });
}

function buildDeclineLabel(t: (key: string, options?: TranslationOptions) => string) {
  return t('assist.declineCall', { defaultValue: 'Decline' });
}

function buildIncomingBody(
  callKind: 'emergency' | 'help' | 'call',
  t: (key: string, options?: TranslationOptions) => string
) {
  if (callKind === 'emergency') {
    return t('emergency.assistantIncomingBody');
  }

  return t('assist.assistantIncomingCallBody', {
    defaultValue: 'Incoming assistance call. Answer now to start speaking immediately.',
  });
}

export function GlobalEmergencyOverlay({ children }: GlobalEmergencyOverlayProps) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const role = useAuthStore((state) => state.role);
  const mode = useSettingsStore((state) => state.settings.mode);
  const language = useSettingsStore((state) => state.settings.language);
  const incomingEmergency = useAppStore((state) => state.incomingEmergency);
  const clearIncomingEmergency = useAppStore((state) => state.clearIncomingEmergency);
  const setActiveSession = useAppStore((state) => state.setActiveSession);
  const upsertSession = useAppStore((state) => state.upsertSession);
  const upsertAlert = useAppStore((state) => state.upsertAlert);
  const [acceptingIncoming, setAcceptingIncoming] = useState(false);
  const [decliningIncoming, setDecliningIncoming] = useState(false);
  const lastTripleTapAt = useRef(0);
  const incomingAlert = incomingEmergency?.alert ?? null;
  const incomingSession = incomingEmergency?.session ?? null;
  const callLanguage = useMemo(() => resolveCallLanguage(language), [language]);
  const t = useCallback(
    (key: string, options?: TranslationOptions) => translate(key, callLanguage, options),
    [callLanguage]
  );

  const emergencyEnabled =
    isAuthenticated &&
    role !== 'assistant' &&
    (role === 'blind' || role === 'malvoyant' || (!role && (mode === 'blind' || mode === 'low_vision')));

  const startIncomingFeedback = useCallback(() => {
    void startRepeatingHapticVibration([0, 900, 450, 900, 450, 1100]);
    void startIncomingCallRingtone();
  }, []);

  const stopIncomingFeedback = useCallback(() => {
    stopHapticVibration();
    void stopIncomingCallRingtone();
  }, []);

  const handleTripleTap = useCallback(() => {
    if (!emergencyEnabled) {
      return;
    }

    const now = Date.now();
    if (now - lastTripleTapAt.current < TAP_DEBOUNCE_MS) {
      return;
    }

    lastTripleTapAt.current = now;
    void triggerEmergency({
      alertType: 'sos',
      riskLevel: 'HIGH',
      triggerSource: 'triple_tap',
    }).catch(() => undefined);
  }, [emergencyEnabled]);

  const tripleTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(3)
        .maxDelay(260)
        .maxDuration(220)
        .shouldCancelWhenOutside(false)
        .cancelsTouchesInView(false)
        .onEnd((_event, success) => {
          if (success) {
            runOnJS(handleTripleTap)();
          }
        }),
    [handleTripleTap]
  );

  useEffect(() => {
    if (role !== 'assistant' || !incomingEmergency) {
      stopIncomingFeedback();
      return;
    }

    startIncomingFeedback();
    return () => {
      stopIncomingFeedback();
    };
  }, [incomingEmergency, role, startIncomingFeedback, stopIncomingFeedback]);

  const acceptIncomingEmergency = useCallback(async () => {
    const sessionId = incomingSession?.id;
    if (!sessionId) {
      return;
    }

    setAcceptingIncoming(true);
    stopIncomingFeedback();
    try {
      const session = await api.post(`/assist/sessions/${sessionId}/accept`, {});
      upsertSession(session);
      setActiveSession(session);
      if (incomingAlert) {
        upsertAlert({
          ...incomingAlert,
          status: 'acknowledged',
          acknowledged_at: new Date().toISOString(),
        });
      }

      clearIncomingEmergency();
      await hapticFeedback('success');
      await speak('emergency.assistantOpeningSession', callLanguage);
      router.push(
        `/assist/session?sessionId=${encodeURIComponent(sessionId)}&type=${encodeURIComponent(
          incomingEmergency?.call_kind ?? 'help'
        )}` as any
      );
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : t('common.error');
      startIncomingFeedback();
      await hapticFeedback('error');
      Alert.alert(t('common.error'), message);
    } finally {
      setAcceptingIncoming(false);
    }
  }, [
    clearIncomingEmergency,
    incomingAlert,
    incomingEmergency?.call_kind,
    incomingSession?.id,
    callLanguage,
    startIncomingFeedback,
    setActiveSession,
    stopIncomingFeedback,
    t,
    upsertAlert,
    upsertSession,
  ]);

  const declineIncomingEmergency = useCallback(async () => {
    const sessionId = incomingSession?.id;
    if (!sessionId) {
      clearIncomingEmergency();
      stopIncomingFeedback();
      return;
    }

    setDecliningIncoming(true);
    stopIncomingFeedback();
    try {
      const session = await api.patch(`/assist/sessions/${sessionId}`, { status: 'cancelled' });
      upsertSession(session);
      clearIncomingEmergency();
      await hapticFeedback('warning');
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : t('common.error');
      startIncomingFeedback();
      await hapticFeedback('error');
      Alert.alert(t('common.error'), message);
    } finally {
      setDecliningIncoming(false);
    }
  }, [
    clearIncomingEmergency,
    incomingSession?.id,
    startIncomingFeedback,
    stopIncomingFeedback,
    t,
    upsertSession,
  ]);

  const incomingCallerName =
    incomingEmergency?.caller_name ||
    incomingAlert?.blind_user_name ||
    incomingSession?.blind_user_name ||
    t('dashboard.pairedUsers');
  const incomingTitle = buildIncomingTitle(incomingEmergency?.call_kind ?? 'emergency', t);
  const acceptLabel = buildAcceptLabel(incomingEmergency?.call_kind ?? 'emergency', t);
  const declineLabel = buildDeclineLabel(t);
  const incomingBody = buildIncomingBody(incomingEmergency?.call_kind ?? 'emergency', t);
  const incomingTimestamp = buildIncomingTimestamp(
    incomingAlert?.created_at ?? incomingSession?.created_at ?? incomingEmergency?.received_at,
    t
  );
  const incomingStatus = buildIncomingStatus(
    incomingEmergency?.call_kind ?? 'emergency',
    incomingSession?.status ?? incomingAlert?.status,
    t
  );
  const incomingLocation = buildIncomingLocation(
    incomingAlert?.latitude ?? incomingSession?.latitude,
    incomingAlert?.longitude ?? incomingSession?.longitude,
    incomingAlert?.accuracy ?? incomingSession?.location_accuracy,
    t
  );

  const content = (
    <View style={styles.shell}>
      {children}

      {role === 'assistant' && incomingEmergency ? (
        <View pointerEvents="auto" style={styles.modalLayer}>
          <View style={styles.incomingScreen} accessible accessibilityRole="alert">
            <View style={styles.incomingTop}>
              <View style={styles.incomingAvatar}>
                <FontAwesome5
                  name={(incomingEmergency?.call_kind ?? 'emergency') === 'emergency' ? 'exclamation-triangle' : 'phone'}
                  size={30}
                  color="#FFFFFF"
                />
              </View>
              <Text style={styles.incomingEyebrow}>{incomingTitle}</Text>
              <Text style={styles.incomingTitle}>{incomingCallerName}</Text>
              <Text style={styles.incomingMeta}>{incomingTimestamp}</Text>
            </View>

            <Text style={styles.incomingBody}>{incomingBody}</Text>

            <View style={styles.incomingDetails}>
              <View style={styles.incomingDetailCard}>
                <Text style={styles.incomingDetailValue}>{incomingStatus}</Text>
              </View>
              <View style={styles.incomingDetailCard}>
                <Text style={styles.incomingDetailValue}>{incomingLocation}</Text>
              </View>
            </View>

            <View style={styles.incomingActions}>
              <TouchableOpacity
                style={[styles.callActionButton, styles.declineButton]}
                onPress={() => {
                  void declineIncomingEmergency();
                }}
                accessibilityRole="button"
                accessibilityLabel={declineLabel}
                disabled={decliningIncoming || acceptingIncoming}
              >
                {decliningIncoming ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <>
                    <FontAwesome5 name="phone-slash" size={22} color="#FFFFFF" />
                    <Text style={styles.callActionText}>{declineLabel}</Text>
                  </>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.callActionButton, styles.acceptButton]}
                onPress={() => {
                  void acceptIncomingEmergency();
                }}
                accessibilityRole="button"
                accessibilityLabel={acceptLabel}
                disabled={acceptingIncoming || decliningIncoming}
              >
                {acceptingIncoming ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <>
                    <FontAwesome5 name="phone" size={22} color="#FFFFFF" />
                    <Text style={styles.callActionText}>{acceptLabel}</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );

  if (!emergencyEnabled) {
    return content;
  }

  return <GestureDetector gesture={tripleTapGesture}>{content}</GestureDetector>;
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
  },
  modalLayer: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(1, 4, 9, 0.96)',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 24,
  },
  incomingScreen: {
    flex: 1,
    borderRadius: 32,
    backgroundColor: '#050B12',
    borderWidth: 2,
    borderColor: '#7F1D1D',
    paddingHorizontal: 24,
    paddingVertical: 32,
    justifyContent: 'space-between',
  },
  incomingTop: {
    alignItems: 'center',
    gap: 14,
    paddingTop: 28,
  },
  incomingAvatar: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  incomingEyebrow: {
    color: '#FCA5A5',
    fontSize: 18,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 1.2,
    textAlign: 'center',
  },
  incomingTitle: {
    color: '#FFFFFF',
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '900',
    textAlign: 'center',
  },
  incomingMeta: {
    color: '#CBD5E1',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  incomingBody: {
    color: '#F8FAFC',
    fontSize: 22,
    lineHeight: 32,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 24,
    marginBottom: 18,
  },
  incomingDetails: {
    gap: 12,
    marginBottom: 16,
  },
  incomingDetailCard: {
    borderRadius: 20,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: '#1E293B',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  incomingDetailValue: {
    color: '#E2E8F0',
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  incomingActions: {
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
});
