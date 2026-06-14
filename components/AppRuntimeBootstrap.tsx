import { useEffect } from 'react';
import { router } from 'expo-router';
import { AppState } from 'react-native';

import { hapticFeedback, speak } from '@/services/accessibility';
import {
  API_BASE_URL_DIAGNOSTICS,
  api,
  getApiBaseUrl,
  getApiBaseUrlCandidates,
} from '@/services/apiClient';
import { describeEmergencyCallError, logEmergencyCallDebug } from '@/services/emergencyCallDebug';
import {
  getStoredEmergencyTrackingContext,
  refreshEmergencyTrackingAuth,
  restoreEmergencyLocationTrackingIfNeeded,
  stopEmergencyLocationTracking,
} from '@/services/emergencyLocationTracking';
import {
  ensurePushTokenRegistered,
  subscribeToEmergencyNotifications,
  type EmergencyNotificationTarget,
} from '@/services/pushNotifications';
import { realtimeClient } from '@/services/realtime';
import { useAppStore } from '@/stores/appStore';
import { hasAuthenticatedSession, useAuthStore } from '@/stores/authStore';
import { useDashboardPreferencesStore } from '@/stores/dashboardPreferencesStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type {
  AssistanceSession,
  EmergencyAlert,
  EmergencyRiskLevel,
  IncomingEmergency,
  RealtimeEnvelope,
} from '@/types/emergency';
import { resolveCallLanguage } from '@/utils/callLanguage';

const FINAL_SESSION_STATUSES = new Set(['ended', 'cancelled']);

function openSessionRoute(sessionId: string, sessionType?: string | null) {
  const encodedSessionId = encodeURIComponent(sessionId);
  const encodedType =
    typeof sessionType === 'string' && sessionType.trim().length > 0
      ? `&type=${encodeURIComponent(sessionType)}`
      : '';
  router.push(`/assist/session?sessionId=${encodedSessionId}${encodedType}` as any);
}

function applySessionLocationFromEvent(session: AssistanceSession, event: RealtimeEnvelope): AssistanceSession {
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

function buildLocallyEndedSession(
  session: AssistanceSession,
  event?: Pick<RealtimeEnvelope, 'timestamp'>
): AssistanceSession {
  return {
    ...session,
    status: 'ended',
    ended_at:
      typeof event?.timestamp === 'string'
        ? event.timestamp
        : session.ended_at ?? new Date().toISOString(),
  };
}

function normalizeToken(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isOpenNavigationAlert(alert: EmergencyAlert): boolean {
  const status = normalizeToken(alert.status);
  return normalizeToken(alert.alert_type).startsWith('navigation_') && !['dismissed', 'resolved'].includes(status);
}

function applyAlertLocationFromEvent(alert: EmergencyAlert, event: RealtimeEnvelope): EmergencyAlert {
  return {
    ...alert,
    latitude: typeof event.latitude === 'number' ? event.latitude : alert.latitude,
    longitude: typeof event.longitude === 'number' ? event.longitude : alert.longitude,
    accuracy: typeof event.accuracy === 'number' ? event.accuracy : alert.accuracy,
  };
}

function buildIncomingEmergencyFromNotification(target: EmergencyNotificationTarget) {
  if (!target.sessionId) {
    return null;
  }

  const riskLevel: EmergencyRiskLevel =
    target.riskLevel === 'LOW' || target.riskLevel === 'MEDIUM' || target.riskLevel === 'HIGH'
      ? target.riskLevel
      : 'HIGH';
  const callKind: IncomingEmergency['call_kind'] =
    target.sessionType === 'emergency' || target.type === 'emergency.created'
      ? 'emergency'
      : target.sessionType === 'call'
        ? 'call'
        : 'help';

  return {
    alert:
      target.type === 'emergency.created'
        ? {
            id: target.alertId ?? `notification-${target.sessionId}`,
            blind_user_id: '',
            assistant_user_id: null,
            session_id: target.sessionId,
            blind_user_name: target.callerName,
            alert_type: 'sos',
            risk_level: riskLevel,
            status: target.alertStatus ?? 'created',
            latitude: target.latitude,
            longitude: target.longitude,
            accuracy: target.accuracy,
            contacts_notified: 0,
            contacts_failed: 0,
            assistant_notified: true,
            created_at: target.timestamp ?? new Date().toISOString(),
            trigger_source: target.triggerSource ?? 'button',
          }
        : null,
    session: {
      id: target.sessionId,
      blind_user_id: '',
      assistant_user_id: null,
      blind_user_name: target.callerName,
      status: target.sessionStatus ?? 'pending',
      session_type: target.sessionType ?? (target.type === 'emergency.created' ? 'emergency' : 'help'),
      latitude: target.latitude,
      longitude: target.longitude,
      location_accuracy: target.accuracy,
      created_at: target.timestamp ?? new Date().toISOString(),
    },
    source: 'push' as const,
    received_at: new Date().toISOString(),
    call_kind: callKind,
    caller_name: target.callerName,
  };
}

export function AppRuntimeBootstrap() {
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const role = useAuthStore((state) => state.role);
  const language = useSettingsStore((state) => state.settings.language);
  const callLanguage = resolveCallLanguage(language);
  const sessionReady = hasAuthenticatedSession({
    accessToken,
    hasHydrated: authHydrated,
    isAuthenticated,
    sessionVerified,
  });

  useEffect(() => {
    if (!__DEV__) {
      return;
    }

    let cancelled = false;
    const activeBaseUrl = getApiBaseUrl();
    const healthUrl = `${activeBaseUrl}/health`;

    logEmergencyCallDebug({
      scope: 'network',
      message: 'Resolved client network configuration',
      data: {
        ...API_BASE_URL_DIAGNOSTICS,
        activeBaseUrl,
        runtimeCandidateBaseUrls: getApiBaseUrlCandidates(),
        healthUrl,
      },
    });

    void (async () => {
      try {
        const response = await fetch(healthUrl, {
          method: 'GET',
        });
        const payload = await response
          .json()
          .catch(() => null);

        if (cancelled) {
          return;
        }

        logEmergencyCallDebug({
          level: response.ok ? 'info' : 'warn',
          scope: 'network',
          message: response.ok
            ? 'Local API health check succeeded'
            : 'Local API health check returned a non-success status',
          data: {
            healthUrl,
            status: response.status,
            payload: payload ?? undefined,
          },
        });
      } catch (error) {
        if (cancelled) {
          return;
        }

        logEmergencyCallDebug({
          level: 'warn',
          scope: 'network',
          message: 'Local API health check failed before login',
          data: {
            healthUrl,
            ...describeEmergencyCallError(error),
          },
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!sessionReady || !accessToken) {
      realtimeClient.disconnect();
      return;
    }

    realtimeClient.connect(accessToken);
    if (role !== 'assistant') {
      void (async () => {
        const storedContext = await getStoredEmergencyTrackingContext();
        if (!storedContext) {
          return;
        }

        try {
          const session = await api.get<AssistanceSession>(`/assist/sessions/${storedContext.sessionId}`);
          useAppStore.getState().upsertSession(session);
          useAppStore.getState().setActiveSession(session);

          if (FINAL_SESSION_STATUSES.has(session.status)) {
            await stopEmergencyLocationTracking(session.id);
            return;
          }

          await refreshEmergencyTrackingAuth(accessToken);
          await restoreEmergencyLocationTrackingIfNeeded();
        } catch {
          await stopEmergencyLocationTracking(storedContext.sessionId);
        }
      })();
    }

    return () => {
      realtimeClient.disconnect();
    };
  }, [accessToken, role, sessionReady]);

  useEffect(() => {
    if (!sessionReady) {
      return;
    }

    void ensurePushTokenRegistered().catch(() => undefined);
  }, [sessionReady]);

  useEffect(() => {
    if (!sessionReady) {
      return;
    }

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void ensurePushTokenRegistered().catch(() => undefined);
      }
    });

    return () => {
      subscription.remove();
    };
  }, [sessionReady]);

  useEffect(() => {
    if (!sessionReady) {
      return;
    }

    const handleRealtime = (event: RealtimeEnvelope) => {
      const appStore = useAppStore.getState();

      if (event.type === 'alert.dismissed' && event.alert_id) {
        appStore.removeAlert(event.alert_id);
        if (appStore.incomingEmergency?.alert?.id === event.alert_id) {
          appStore.clearIncomingEmergency();
        }
        return;
      }

      if (event.type === 'emergency.cleared' && event.call_id) {
        appStore.removeSession(event.call_id);
        for (const alertId of event.alert_ids ?? []) {
          if (typeof alertId === 'string') {
            appStore.removeAlert(alertId);
          }
        }
        if (
          appStore.incomingEmergency?.session?.id === event.call_id ||
          appStore.incomingEmergency?.alert?.session_id === event.call_id
        ) {
          appStore.clearIncomingEmergency();
        }
        appStore.setEmergencyActive(false);
        return;
      }

      if (event.type === 'webrtc.hangup' && event.session_id) {
        const activeSession = appStore.activeSession;
        const matchingSession =
          (activeSession?.id === event.session_id ? activeSession : null) ??
          appStore.sessions.find((session) => session.id === event.session_id) ??
          (appStore.incomingEmergency?.session?.id === event.session_id
            ? appStore.incomingEmergency.session
            : null);

        if (matchingSession) {
          const endedSession = buildLocallyEndedSession(matchingSession, event);
          appStore.upsertSession(endedSession);
          if (activeSession?.id === endedSession.id) {
            appStore.setActiveSession(null);
          }
          if (endedSession.session_type === 'emergency') {
            void stopEmergencyLocationTracking(endedSession.id);
          }
        } else if (activeSession?.id === event.session_id) {
          appStore.setActiveSession(null);
        }

        if (
          appStore.incomingEmergency?.session?.id === event.session_id ||
          appStore.incomingEmergency?.alert?.session_id === event.session_id
        ) {
          appStore.clearIncomingEmergency();
        }

        appStore.setEmergencyActive(false);
        return;
      }

      if (event.alert) {
        const currentUserId = useSettingsStore.getState().userId;
        const alertIsHidden = currentUserId
          ? useDashboardPreferencesStore.getState().isAlertHiddenForUser(currentUserId, event.alert.id)
          : false;

        if (!alertIsHidden) {
          appStore.upsertAlert(event.alert);
        }
      }

      if (event.session) {
        appStore.upsertSession(event.session);

        const activeSession = useAppStore.getState().activeSession;
        if (FINAL_SESSION_STATUSES.has(event.session.status)) {
          if (activeSession?.id === event.session.id) {
            appStore.setActiveSession(null);
          }
          appStore.setEmergencyActive(false);
          if (appStore.incomingEmergency?.session?.id === event.session.id) {
            appStore.clearIncomingEmergency();
          }
          if (event.session.session_type === 'emergency') {
            void stopEmergencyLocationTracking(event.session.id);
          }
        } else if (
          !activeSession ||
          activeSession.id === event.session.id ||
          FINAL_SESSION_STATUSES.has(activeSession.status)
        ) {
          appStore.setActiveSession(event.session);
        } else if (
          appStore.incomingEmergency?.session?.id === event.session.id &&
          (event.session.status === 'accepted' || event.session.status === 'connecting' || event.session.status === 'connected')
        ) {
          appStore.clearIncomingEmergency();
        }
      }

      if (event.type === 'location.update' && event.session_id) {
        const current = useAppStore
          .getState()
          .sessions.find((session) => session.id === event.session_id);

        if (current) {
          const nextSession = applySessionLocationFromEvent(current, event);
          appStore.upsertSession(nextSession);

          if (useAppStore.getState().activeSession?.id === nextSession.id) {
            appStore.setActiveSession(nextSession);
          }
        }
      }

      if (event.type === 'location.update' && !event.session_id && typeof event.user_id === 'string') {
        const navigationAlerts = useAppStore
          .getState()
          .alerts.filter(
            (alert) => alert.blind_user_id === event.user_id && isOpenNavigationAlert(alert)
          );

        for (const alert of navigationAlerts) {
          appStore.upsertAlert(applyAlertLocationFromEvent(alert, event));
        }
      }

      if (
        role === 'assistant' &&
        (
          (event.type === 'emergency.created' && event.alert && event.session) ||
          ((event.type === 'session.created' || event.type === 'assistance_request') && event.session)
        )
      ) {
        appStore.setIncomingEmergency({
          alert: event.alert ?? null,
          session: event.session ?? null,
          source: 'realtime',
          received_at: new Date().toISOString(),
          call_kind:
            event.session?.session_type === 'emergency'
              ? 'emergency'
              : event.session?.session_type === 'call'
                ? 'call'
                : 'help',
          caller_name: event.session?.blind_user_name ?? event.alert?.blind_user_name ?? null,
        });
        void hapticFeedback('warning');
      }

      if (
        (event.type === 'emergency.accepted' || event.type === 'alert.acknowledged') &&
        role !== 'assistant'
      ) {
        void hapticFeedback('success');
        void speak('emergency.assistantAccepted', callLanguage);
      }
    };

    const unsubscribe = realtimeClient.subscribe(handleRealtime);
    return unsubscribe;
  }, [callLanguage, role, sessionReady]);

  useEffect(() => {
    if (!sessionReady) {
      return;
    }

    return subscribeToEmergencyNotifications((target, interaction, action) => {
      const incoming = buildIncomingEmergencyFromNotification(target);
      if (role === 'assistant' && incoming) {
        useAppStore.getState().setIncomingEmergency(incoming);
      }

      if (interaction !== 'response' || !target.sessionId || role !== 'assistant') {
        return;
      }

      if (action === 'accept') {
        void api
          .post<AssistanceSession>(`/assist/sessions/${target.sessionId}/accept`, {})
          .then((session) => {
            const appStore = useAppStore.getState();
            appStore.upsertSession(session);
            appStore.setActiveSession(session);
            appStore.clearIncomingEmergency();
            void hapticFeedback('success');
            void speak('emergency.assistantOpeningSession', callLanguage);
            openSessionRoute(session.id, session.session_type);
          })
          .catch(() => undefined);
        return;
      }

      if (action === 'decline') {
        void api
          .patch<AssistanceSession>(`/assist/sessions/${target.sessionId}`, { status: 'cancelled' })
          .then((session) => {
            const appStore = useAppStore.getState();
            appStore.upsertSession(session);
            appStore.clearIncomingEmergency();
          })
          .catch(() => undefined);
        return;
      }
    });
  }, [callLanguage, role, sessionReady]);

  return null;
}
