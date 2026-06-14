import { AlertMap } from '@/components/AlertMap';
import { useAssistantDashboardActions } from '@/hooks/useAssistantDashboardActions';
import { usePairingActions } from '@/hooks/usePairingActions';
import { useTranslation } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import { api, isAuthenticationRequiredError } from '@/services/apiClient';
import { useAppStore } from '@/stores/appStore';
import {
  getSanitizedAccessToken,
  hasAuthenticatedSession,
  useAuthStore,
} from '@/stores/authStore';
import { useDashboardPreferencesStore } from '@/stores/dashboardPreferencesStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { AssistanceSession, EmergencyAlert } from '@/types/emergency';
import {
  canDismissAssistantAlert,
  getAlertStatusLabel,
  getExpiryAlertDetails,
  isFinalSessionStatus,
  isProtectedAssistantAlert,
} from '@/utils/assistantHistory';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { FontAwesome5 } from '@expo/vector-icons';
import { Redirect, router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const EMPTY_HIDDEN_ALERT_IDS: string[] = [];

function normalizeToken(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isEmergencySessionType(sessionType?: string | null): boolean {
  return normalizeToken(sessionType) === 'emergency';
}

function riskColor(level: string): string {
  switch (level) {
    case 'HIGH':
      return '#DC2626';
    case 'MEDIUM':
      return '#F59E0B';
    default:
      return '#16A34A';
  }
}

function formatTimestamp(value?: string | null): string {
  if (!value) {
    return '';
  }

  return new Date(value).toLocaleString();
}

function buildGreetingName(fullName: string | null, email: string | null): string | null {
  const normalizedFullName = fullName?.trim();
  if (normalizedFullName) {
    return normalizedFullName.split(/\s+/)[0] ?? normalizedFullName;
  }

  const emailName = email?.trim().split('@')[0]?.replace(/[._-]+/g, ' ').trim();
  if (emailName) {
    return emailName.split(/\s+/)[0] ?? emailName;
  }

  return null;
}

function formatAlertType(alertType: string): string {
  return alertType.replace(/_/g, ' ').replace(/\b\w/g, (value) => value.toUpperCase());
}

function openSession(sessionId: string) {
  router.push(`/assist/session?sessionId=${encodeURIComponent(sessionId)}` as any);
}

function filterHiddenAlerts(
  items: EmergencyAlert[],
  hiddenAlertIdSet: ReadonlySet<string>
): EmergencyAlert[] {
  if (items.length === 0 || hiddenAlertIdSet.size === 0) {
    return items;
  }

  const nextItems = items.filter((alert) => !hiddenAlertIdSet.has(alert.id));
  return nextItems.length === items.length ? items : nextItems;
}

export default function AssistantDashboardScreen() {
  const { t } = useTranslation();
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const currentUserId = useSettingsStore((state) => state.userId);
  const fullName = useSettingsStore((state) => state.fullName);
  const email = useSettingsStore((state) => state.email);
  const sessions = useAppStore((state) => state.sessions);
  const setSessions = useAppStore((state) => state.setSessions);
  const upsertSession = useAppStore((state) => state.upsertSession);
  const pairings = useAppStore((state) => state.pairings);
  const setPairings = useAppStore((state) => state.setPairings);
  const alerts = useAppStore((state) => state.alerts);
  const setAlerts = useAppStore((state) => state.setAlerts);
  const upsertAlert = useAppStore((state) => state.upsertAlert);
  const setActiveSession = useAppStore((state) => state.setActiveSession);
  const dashboardPreferencesHydrated = useDashboardPreferencesStore((state) => state.hasHydrated);
  const hiddenAlertIdsByUser = useDashboardPreferencesStore((state) => state.hiddenAlertIdsByUser);
  const hiddenAlertIds = useMemo(
    () =>
      currentUserId
        ? hiddenAlertIdsByUser[currentUserId] ?? EMPTY_HIDDEN_ALERT_IDS
        : EMPTY_HIDDEN_ALERT_IDS,
    [currentUserId, hiddenAlertIdsByUser]
  );
  const [loading, setLoading] = useState(false);
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const hiddenAlertIdSet = useMemo(() => new Set(hiddenAlertIds), [hiddenAlertIds]);
  const sanitizedAccessToken = getSanitizedAccessToken(accessToken);
  const sessionReady = hasAuthenticatedSession({
    accessToken,
    hasHydrated: authHydrated,
    isAuthenticated,
    sessionVerified,
  });
  const sessionsById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions]
  );
  const { dismissAlert, dismissingAlertIds } = useAssistantDashboardActions();
  const { unlinkPairing, unlinkingPairingIds } = usePairingActions();

  const loadDashboard = useCallback(async () => {
    if (!sessionReady) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [sessionData, pairingData, alertData] = await Promise.all([
        api.get<AssistanceSession[]>('/assist/sessions'),
        api.get('/pairing/status'),
        api.get<EmergencyAlert[]>('/alerts'),
      ]);

      setSessions(sessionData);
      setPairings(pairingData);
      setAlerts(alertData);
    } catch (error) {
      if (isAuthenticationRequiredError(error)) {
        return;
      }

      console.error('[assistant-dashboard] Failed to refresh pairing dashboard', error);
    } finally {
      setLoading(false);
    }
  }, [sessionReady, setAlerts, setPairings, setSessions]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const visibleAlerts = useMemo(
    () => filterHiddenAlerts(alerts, hiddenAlertIdSet),
    [alerts, hiddenAlertIdSet]
  );
  const activeSessions = useMemo(
    () => sessions.filter((session) => !isFinalSessionStatus(session.status)),
    [sessions]
  );
  const activePairings = useMemo(
    () => pairings.filter((pairing) => pairing.status === 'active'),
    [pairings]
  );
  const hasActivePairing = activePairings.length > 0;
  const openAlerts = useMemo(
    () =>
      hasActivePairing
        ? visibleAlerts.filter((alert) => !['resolved', 'acknowledged'].includes(normalizeToken(alert.status)))
        : [],
    [hasActivePairing, visibleAlerts]
  );
  const selectedAlert = useMemo(
    () => visibleAlerts.find((alert) => alert.id === selectedAlertId) || visibleAlerts[0],
    [selectedAlertId, visibleAlerts]
  );
  const hasSelectedLocation =
    selectedAlert?.latitude != null && selectedAlert?.longitude != null;
  const priorityAlert = openAlerts[0] ?? visibleAlerts[0] ?? null;
  const prioritySession = activeSessions[0] ?? null;
  const priorityAlertNeedsAck =
    priorityAlert != null &&
    !['acknowledged', 'resolved'].includes(normalizeToken(priorityAlert.status));
  const priorityAccent = priorityAlert
    ? riskColor(priorityAlert.risk_level)
    : prioritySession
      ? isEmergencySessionType(prioritySession.session_type)
        ? '#DC2626'
        : '#0EA5E9'
      : hasActivePairing
        ? '#16A34A'
        : '#0EA5E9';
  const priorityEyebrow = priorityAlert
    ? t('dashboard.emergencies')
    : prioritySession
      ? t('dashboard.activeSessions')
      : hasActivePairing
        ? t('dashboard.title', { defaultValue: 'Assistant dashboard' })
        : t('pairing.title');
  const priorityTitle = priorityAlert
    ? priorityAlert.blind_user_name || t('emergency.title')
    : prioritySession
      ? prioritySession.blind_user_name || t('assist.title')
      : hasActivePairing
        ? t('dashboard.monitoringReady', { defaultValue: 'Monitoring is active' })
        : t('pairing.connectTitle', { defaultValue: 'Connect to User' });
  const priorityBody = priorityAlert
    ? [
        formatAlertType(priorityAlert.alert_type),
        priorityAlert.message ?? '',
        formatTimestamp(priorityAlert.created_at),
      ]
        .filter((value): value is string => Boolean(value && value.trim()))
        .join(' • ')
    : prioritySession
      ? [
          `${prioritySession.session_type.toUpperCase()} - ${prioritySession.status.toUpperCase()}`,
          formatTimestamp(prioritySession.created_at),
        ]
          .filter((value): value is string => Boolean(value && value.trim()))
          .join(' • ')
      : hasActivePairing
        ? t('dashboard.monitoringReadyBody', {
            defaultValue:
              'Incoming-call style alerts and danger notifications will appear here as soon as a linked user needs help.',
          })
        : t('pairing.connectSubtitle', {
            defaultValue:
              'Pair with a user to start receiving emergency alerts and live assistance calls.',
          });
  const priorityActionLabel = priorityAlert
    ? priorityAlertNeedsAck
      ? t('assist.acceptEmergency')
      : priorityAlert.session_id
        ? t('emergency.openEmergency')
        : t('dashboard.openAlert', { defaultValue: 'Open alert' })
    : prioritySession
      ? t('dashboard.openSession', { defaultValue: 'Open session' })
      : hasActivePairing
        ? t('pairing.manageConnection', { defaultValue: 'Manage linked users' })
        : t('pairing.connectTitle', { defaultValue: 'Connect to User' });
  const greetingName = useMemo(() => buildGreetingName(fullName, email), [email, fullName]);
  const greetingText = useMemo(
    () => (greetingName ? t('home.greeting', { name: greetingName }) : t('dashboard.title')),
    [greetingName, t]
  );

  useEffect(() => {
    setSelectedAlertId((current) => {
      if (current && visibleAlerts.some((alert) => alert.id === current)) {
        return current;
      }

      return visibleAlerts[0]?.id ?? null;
    });
  }, [visibleAlerts]);

  const acceptEmergency = useCallback(
    async (alert: EmergencyAlert) => {
      try {
        if (alert.session_id) {
          const session = await api.post<AssistanceSession>(
            `/assist/sessions/${alert.session_id}/accept`,
            {}
          );
          upsertSession(session);
          setActiveSession(session);
          upsertAlert({
            ...alert,
            status: 'acknowledged',
            acknowledged_at: new Date().toISOString(),
          });
          await hapticFeedback('success');
          openSession(session.id);
          return;
        }

        const updatedAlert = await api.post<EmergencyAlert>(`/alerts/${alert.id}/acknowledge`, {});
        upsertAlert(updatedAlert);
        await hapticFeedback('success');
      } catch (error: unknown) {
        if (isAuthenticationRequiredError(error)) {
          return;
        }

        const message = error instanceof Error && error.message ? error.message : t('common.error');
        Alert.alert(t('common.error'), message);
      }
    },
    [setActiveSession, t, upsertAlert, upsertSession]
  );

  const dismissAlertFromDashboard = useCallback(
    async (alert: EmergencyAlert) => {
      if (selectedAlertId === alert.id) {
        setSelectedAlertId(null);
      }

      try {
        await dismissAlert(alert);
      } catch (error: unknown) {
        if (isAuthenticationRequiredError(error)) {
          return;
        }

        const message = error instanceof Error && error.message ? error.message : t('common.error');
        Alert.alert(t('common.error'), message);
      }
    },
    [dismissAlert, selectedAlertId, sessionsById, t]
  );

  const handleRemovePairedUser = useCallback(
    (pairing: (typeof activePairings)[number]) => {
      const pairingName =
        pairing.blind_user_name ||
        pairing.assistant_user_name ||
        t('pairing.activePairing', { defaultValue: 'Active pairing' });

      Alert.alert(
        t('pairing.removePairedUser', { defaultValue: 'Remove paired user' }),
        t('pairing.removePairedUserConfirm', {
          defaultValue: 'Are you sure you want to remove {{name}} from linked users?',
          name: pairingName,
        }),
        [
          {
            text: t('common.cancel', { defaultValue: 'Cancel' }),
            style: 'cancel',
          },
          {
            text: t('pairing.removePairedUserAction', { defaultValue: 'Remove' }),
            style: 'destructive',
            onPress: () => {
              void (async () => {
                try {
                  await unlinkPairing(pairing);
                } catch (error) {
                  if (isAuthenticationRequiredError(error)) {
                    return;
                  }

                  const message =
                    error instanceof Error && error.message ? error.message : t('common.error');
                  Alert.alert(t('common.error'), message);
                }
              })();
            },
          },
        ]
      );
    },
    [t, unlinkPairing]
  );

  const handleAlertPress = useCallback(
    (alert: EmergencyAlert) => {
      setSelectedAlertId(alert.id);
    },
    []
  );
  const openPairingScreen = useCallback(() => {
    router.push('/pairing');
  }, []);
  const openAssistantSettings = useCallback(() => {
    router.push('/assistant/settings');
  }, []);
  const handlePriorityAction = useCallback(() => {
    if (priorityAlert) {
      if (priorityAlertNeedsAck) {
        void acceptEmergency(priorityAlert);
        return;
      }

      if (priorityAlert.session_id) {
        openSession(priorityAlert.session_id);
        return;
      }

      handleAlertPress(priorityAlert);
      return;
    }

    if (prioritySession) {
      setActiveSession(prioritySession);
      openSession(prioritySession.id);
      return;
    }

    openPairingScreen();
  }, [
    acceptEmergency,
    handleAlertPress,
    openPairingScreen,
    priorityAlert,
    priorityAlertNeedsAck,
    prioritySession,
    setActiveSession,
  ]);

  const isDashboardLoading = loading || !dashboardPreferencesHydrated || !sessionReady;
  const shouldRedirectToLogin =
    authHydrated && (!isAuthenticated || !sanitizedAccessToken);

  if (shouldRedirectToLogin) {
    return <Redirect href="/preauth/login" />;
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.screenLayer}>
        <View style={styles.header}>
          <View style={styles.headerTitleWrap}>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={styles.title}
            >
              {greetingText}
            </Text>
          </View>
          <View style={styles.headerActions}>
            <TouchableOpacity
              style={styles.iconButton}
              onPress={openPairingScreen}
              accessibilityRole="button"
              accessibilityLabel={t('pairing.title')}
            >
              <FontAwesome5 name="link" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.iconButton}
              onPress={openAssistantSettings}
              accessibilityRole="button"
              accessibilityLabel={t('settings.title')}
            >
              <FontAwesome5 name="cog" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <View
            style={[
              styles.heroCard,
              {
                borderColor: `${priorityAccent}55`,
              },
            ]}
          >
            <View style={[styles.heroBadge, { backgroundColor: `${priorityAccent}1A` }]}>
              <Text style={[styles.heroBadgeText, { color: priorityAccent }]}>{priorityEyebrow}</Text>
            </View>

            <Text style={styles.heroTitle}>{priorityTitle}</Text>
            <Text style={styles.heroBody}>{priorityBody}</Text>

            <TouchableOpacity
              style={[styles.heroPrimaryButton, { backgroundColor: priorityAccent }]}
              onPress={handlePriorityAction}
              accessibilityRole="button"
              accessibilityLabel={priorityActionLabel}
            >
              <Text style={styles.heroPrimaryButtonText}>{priorityActionLabel}</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.quickActionRow}>
            <TouchableOpacity
              style={styles.quickActionButton}
              onPress={openPairingScreen}
              accessibilityRole="button"
              accessibilityLabel={t('pairing.manageConnection', {
                defaultValue: 'Manage linked users',
              })}
            >
              <FontAwesome5 name="link" size={20} color="#38BDF8" />
              <Text style={styles.quickActionButtonText}>
                {hasActivePairing
                  ? t('pairing.manageConnection', {
                      defaultValue: 'Manage linked users',
                    })
                  : t('pairing.connectTitle', {
                      defaultValue: 'Connect to User',
                    })}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.quickActionButton}
              onPress={openAssistantSettings}
              accessibilityRole="button"
              accessibilityLabel={t('settings.title')}
            >
              <FontAwesome5 name="cog" size={20} color="#CBD5E1" />
              <Text style={styles.quickActionButtonText}>{t('settings.title')}</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.statsRow}>
            <StatCard label={t('dashboard.activeSessions')} value={activeSessions.length} accent="#0EA5E9" />
            <StatCard label={t('dashboard.pairedUsers')} value={activePairings.length} accent="#16A34A" />
            <StatCard label={t('dashboard.emergencies')} value={openAlerts.length} accent="#DC2626" />
          </View>

          {hasActivePairing ? (
            <>
              <Text style={styles.sectionTitle}>{t('dashboard.emergencies')}</Text>
              {hasSelectedLocation ? (
                <View style={styles.mapCard}>
                  <AlertMap
                    latitude={selectedAlert.latitude as number}
                    longitude={selectedAlert.longitude as number}
                    title={selectedAlert.blind_user_name || t('emergency.title')}
                    description={
                      selectedAlert.message?.trim() ||
                      `${selectedAlert.risk_level} ${formatTimestamp(selectedAlert.created_at)}`
                    }
                    accessibilityLabel={`${selectedAlert.risk_level} ${t('emergency.title')}`}
                    accuracy={selectedAlert.accuracy}
                  />
                  <Text style={styles.mapCaption}>
                    {selectedAlert.blind_user_name || t('emergency.title')} - {formatAlertType(selectedAlert.alert_type)}
                  </Text>
                  {selectedAlert.message ? (
                    <Text style={styles.mapDescription}>{selectedAlert.message}</Text>
                  ) : null}
                  <Text style={styles.mapMeta}>{formatTimestamp(selectedAlert.created_at)}</Text>
                </View>
              ) : (
                <EmptyCard label={isDashboardLoading ? t('common.loading') : t('dashboard.noSessions')} />
              )}

              <View style={styles.cardGroup}>
                {visibleAlerts.length === 0 ? (
                  <EmptyCard label={isDashboardLoading ? t('common.loading') : t('dashboard.noSessions')} />
                ) : (
                  visibleAlerts.map((alert) => {
                    const selected = alert.id === selectedAlert?.id;
                    const accent = riskColor(alert.risk_level);
                    const allowDismiss = canDismissAssistantAlert(alert, sessionsById);
                    const allowAcknowledge = !['acknowledged', 'resolved'].includes(
                      normalizeToken(alert.status)
                    );
                    const isDismissing = dismissingAlertIds.has(alert.id);
                    const expiryDetails = getExpiryAlertDetails(alert);
                    const isProtected = isProtectedAssistantAlert(alert, sessionsById);
                    const hasProtectedExpiry = expiryDetails?.isProtected ?? false;
                    const acknowledgeLabel = alert.session_id
                      ? t('assist.acceptEmergency')
                      : t('dashboard.acknowledgeAction', { defaultValue: 'Acknowledge' });
                    const dismissDisabledHint = hasProtectedExpiry
                      ? t('dashboard.protectedDismissHint', {
                          defaultValue:
                            'This protected expiry alert stays visible until you dismiss it manually.',
                        })
                      : t('dashboard.dismissDisabledHint', {
                          defaultValue:
                            'This alert can be dismissed after it is acknowledged or the emergency call has ended.',
                        });

                    return (
                      <View
                        key={alert.id}
                        style={[
                          styles.alertCard,
                          { borderColor: selected ? accent : '#22313D' },
                        ]}
                      >
                        <Pressable
                          style={({ pressed }) => [
                            styles.alertCardPressable,
                            pressed && styles.primaryCardPressed,
                          ]}
                          onPress={() => {
                            handleAlertPress(alert);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`${alert.risk_level} ${formatAlertType(alert.alert_type)}`}
                        >
                          <View style={styles.alertHeader}>
                            <View style={[styles.alertIcon, { backgroundColor: `${accent}1A` }]}>
                              <FontAwesome5 name="exclamation-circle" size={16} color={accent} />
                            </View>
                            <View style={styles.alertCopy}>
                              <Text style={styles.alertTitle}>
                                {alert.blind_user_name || t('emergency.title')}
                              </Text>
                              <Text style={styles.alertMeta}>
                                {formatAlertType(alert.alert_type)} - {formatTimestamp(alert.created_at)}
                              </Text>
                            </View>
                            <View style={styles.alertBadges}>
                              {isProtected ? (
                                <View style={styles.protectedBadge}>
                                  <Text style={styles.protectedBadgeText}>
                                    {t('dashboard.protectedAction', { defaultValue: 'Protected' })}
                                  </Text>
                                </View>
                              ) : null}
                              <View style={[styles.riskBadge, { backgroundColor: accent }]}>
                                <Text style={styles.riskBadgeText}>{alert.risk_level}</Text>
                              </View>
                            </View>
                          </View>
                        </Pressable>

                        {alert.message ? (
                          <Text numberOfLines={2} style={styles.alertMessagePreview}>
                            {alert.message}
                          </Text>
                        ) : null}
                        {expiryDetails?.daysRemaining != null ? (
                          <Text style={styles.alertDetail}>
                            {expiryDetails.daysRemaining < 0
                              ? t('dashboard.expiryExpiredDays', {
                                  defaultValue: '{{count}} days overdue',
                                  count: Math.abs(expiryDetails.daysRemaining),
                                })
                              : expiryDetails.daysRemaining === 0
                                ? t('dashboard.expiryToday', { defaultValue: 'Expires today' })
                                : t('dashboard.expiryDaysRemaining', {
                                    defaultValue: '{{count}} days remaining',
                                    count: expiryDetails.daysRemaining,
                                  })}
                          </Text>
                        ) : null}

                        <View style={styles.alertFooter}>
                          <Text style={styles.alertStatus}>
                            {getAlertStatusLabel(alert).toUpperCase()}
                          </Text>
                          <View style={styles.alertActions} pointerEvents="box-none">
                            {alert.session_id ? (
                              <Pressable
                                style={({ pressed }) => [
                                  styles.openSessionButton,
                                  pressed && styles.actionButtonPressed,
                                ]}
                                onPress={() => {
                                  openSession(alert.session_id as string);
                                }}
                                hitSlop={6}
                                accessibilityRole="button"
                                accessibilityLabel={t('emergency.openEmergency')}
                              >
                                <Text style={styles.openSessionText}>{t('emergency.openEmergency')}</Text>
                              </Pressable>
                            ) : null}
                            {allowAcknowledge ? (
                              <Pressable
                                style={({ pressed }) => [
                                  styles.ackButton,
                                  pressed && styles.actionButtonPressed,
                                ]}
                                onPress={() => {
                                  void acceptEmergency(alert);
                                }}
                                hitSlop={6}
                                accessibilityRole="button"
                                accessibilityLabel={acknowledgeLabel}
                              >
                                <Text style={styles.ackButtonText}>{acknowledgeLabel}</Text>
                              </Pressable>
                            ) : null}
                            <Pressable
                              style={({ pressed }) => [
                                styles.dismissButton,
                                !allowDismiss && styles.inlineActionButtonDisabled,
                                isDismissing && styles.actionButtonDisabled,
                                pressed && !isDismissing && styles.actionButtonPressed,
                              ]}
                              onPress={() => {
                                if (isDismissing) {
                                  return;
                                }

                                if (!allowDismiss) {
                                  Alert.alert(
                                    t('dashboard.dismissAction', { defaultValue: 'Dismiss' }),
                                    dismissDisabledHint
                                  );
                                  return;
                                }

                                void dismissAlertFromDashboard(alert);
                              }}
                              disabled={isDismissing}
                              hitSlop={6}
                              accessibilityRole="button"
                              accessibilityState={{ disabled: isDismissing, busy: isDismissing }}
                              accessibilityLabel={t('dashboard.dismissAlert', {
                                defaultValue: 'Dismiss alert',
                              })}
                              accessibilityHint={
                                allowDismiss
                                  ? t('dashboard.dismissHint', {
                                      defaultValue: 'Dismiss completed alerts from this dashboard.',
                                    })
                                  : dismissDisabledHint
                              }
                            >
                              {isDismissing ? (
                                <ActivityIndicator size="small" color="#FCA5A5" />
                              ) : (
                                <View style={styles.inlineActionButtonContent}>
                                  <FontAwesome5
                                    name="trash-alt"
                                    size={12}
                                    color={allowDismiss ? '#FBCFE8' : '#94A3B8'}
                                  />
                                  <Text
                                    style={[
                                      styles.dismissButtonText,
                                      !allowDismiss && styles.inlineActionButtonTextDisabled,
                                    ]}
                                  >
                                    {t('dashboard.dismissAction', { defaultValue: 'Dismiss' })}
                                  </Text>
                                </View>
                              )}
                            </Pressable>
                          </View>
                        </View>
                      </View>
                    );
                  })
                )}
              </View>

              <Text style={styles.sectionTitle}>{t('dashboard.activeSessions')}</Text>
              <View style={styles.cardGroup}>
                {activeSessions.length === 0 ? (
                  <EmptyCard label={isDashboardLoading ? t('common.loading') : t('dashboard.noSessions')} />
                ) : (
                  activeSessions.map((session) => (
                    <View
                      key={session.id}
                      style={styles.sessionCard}
                    >
                      <View style={styles.sessionHeader}>
                        <Pressable
                          style={({ pressed }) => [
                            styles.sessionPrimaryAction,
                            pressed && styles.primaryCardPressed,
                          ]}
                          onPress={() => {
                            setActiveSession(session);
                            openSession(session.id);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`${session.blind_user_name || t('assist.title')} ${session.status}`}
                        >
                          <View style={styles.sessionIcon}>
                            <FontAwesome5
                              name={isEmergencySessionType(session.session_type) ? 'phone-alt' : 'hands-helping'}
                              size={16}
                              color="#FFFFFF"
                            />
                          </View>
                          <View style={styles.sessionCopy}>
                            <Text style={styles.sessionTitle}>
                              {session.blind_user_name || t('assist.title')}
                            </Text>
                            <Text style={styles.sessionMeta}>
                              {session.session_type.toUpperCase()} - {session.status.toUpperCase()}
                            </Text>
                          </View>
                          <FontAwesome5 name="chevron-right" size={14} color="#94A3B8" />
                        </Pressable>
                        <View style={styles.sessionActions} pointerEvents="box-none">
                          {isEmergencySessionType(session.session_type) ? (
                            <Pressable
                              style={({ pressed }) => [
                                styles.inlineActionButton,
                                styles.inlineActionButtonDanger,
                                styles.inlineActionButtonDisabled,
                                pressed && styles.actionButtonPressed,
                              ]}
                              onPress={() => {
                                Alert.alert(
                                  t('dashboard.clearAction', { defaultValue: 'Clear' }),
                                  t('dashboard.clearDisabledHint', {
                                    defaultValue: 'Emergency calls can be cleared after they end.',
                                  })
                                );
                              }}
                              accessibilityRole="button"
                              accessibilityLabel={t('dashboard.clearEmergencyCall', {
                                defaultValue: 'Clear emergency call',
                              })}
                              accessibilityHint={t('dashboard.clearDisabledHint', {
                                defaultValue: 'Emergency calls can be cleared after they end.',
                              })}
                            >
                              <View style={styles.inlineActionButtonContent}>
                                <FontAwesome5 name="trash-alt" size={12} color="#94A3B8" />
                                <Text style={styles.inlineActionButtonTextDisabled}>
                                  {t('dashboard.clearAction', { defaultValue: 'Clear' })}
                                </Text>
                              </View>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    </View>
                  ))
                )}
              </View>
            </>
          ) : null}

          <Text style={styles.sectionTitle}>{t('dashboard.pairedUsers')}</Text>
          <View style={styles.cardGroup}>
            {activePairings.length === 0 ? (
              <EmptyCard label={isDashboardLoading ? t('common.loading') : t('assistantSettings.noPairedUser')} />
            ) : (
              activePairings.map((pairing) => (
                <View
                  key={pairing.id}
                  style={styles.pairingCard}
                  accessible
                  accessibilityRole="text"
                  accessibilityLabel={pairing.blind_user_name || pairing.assistant_user_name || pairing.status}
                >
                  <View style={styles.statusDot} />
                  <View style={styles.pairingCopy}>
                    <Text style={styles.pairingName}>
                      {pairing.blind_user_name || pairing.assistant_user_name || pairing.status}
                    </Text>
                    <Text style={styles.pairingMeta}>{pairing.status.toUpperCase()}</Text>
                  </View>
                  <Pressable
                    style={({ pressed }) => [
                      styles.removePairingButton,
                      unlinkingPairingIds.has(pairing.id) && styles.inlineActionButtonDisabled,
                      pressed &&
                        !unlinkingPairingIds.has(pairing.id) &&
                        styles.actionButtonPressed,
                    ]}
                    onPress={() => {
                      if (unlinkingPairingIds.has(pairing.id)) {
                        return;
                      }

                      handleRemovePairedUser(pairing);
                    }}
                    disabled={unlinkingPairingIds.has(pairing.id)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: unlinkingPairingIds.has(pairing.id),
                      busy: unlinkingPairingIds.has(pairing.id),
                    }}
                    accessibilityLabel={t('pairing.removePairedUserAction', {
                      defaultValue: 'Remove',
                    })}
                    accessibilityHint={t('pairing.removePairedUserHint', {
                      defaultValue: 'Remove this linked user from your active pairings.',
                    })}
                  >
                    {unlinkingPairingIds.has(pairing.id) ? (
                      <ActivityIndicator size="small" color="#FECACA" />
                    ) : (
                      <View style={styles.inlineActionButtonContent}>
                        <FontAwesome5 name="trash-alt" size={12} color="#FECACA" />
                        <Text style={styles.removePairingButtonText}>
                          {t('pairing.removePairedUserAction', { defaultValue: 'Remove' })}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                </View>
              ))
            )}
          </View>
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent: string;
}) {
  return (
    <View style={[styles.statCard, { borderColor: `${accent}55` }]}>
      <Text style={[styles.statValue, { color: accent }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function EmptyCard({ label }: { label: string }) {
  return (
    <View style={styles.emptyCard}>
      <FontAwesome5 name="map-marker-alt" size={22} color="#577082" />
      <Text style={styles.emptyText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#071119',
    paddingHorizontal: 18,
    paddingTop: 16,
  },
  screenLayer: {
    flex: 1,
  },
  header: {
    minHeight: 72,
    borderRadius: 26,
    backgroundColor: '#0F1B26',
    borderWidth: 1,
    borderColor: '#22313D',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 18,
  },
  headerTitleWrap: {
    flex: 1,
    marginRight: 12,
  },
  headerActions: {
    flexDirection: 'row',
    gap: 10,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    lineHeight: 30,
  },
  iconButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: STANDARD_ICON_BUTTON_SIZE / 2,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0F1B26',
    borderWidth: 1,
    borderColor: '#22313D',
  },
  content: {
    paddingBottom: 132,
  },
  heroCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
    marginBottom: 16,
  },
  heroBadge: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  heroBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 26,
    lineHeight: 32,
    fontWeight: '900',
  },
  heroBody: {
    color: '#D7E4EA',
    fontSize: 15,
    lineHeight: 22,
  },
  heroPrimaryButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    marginTop: 4,
  },
  heroPrimaryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  quickActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 18,
  },
  quickActionButton: {
    flex: 1,
    minHeight: 78,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#22313D',
    backgroundColor: '#0F1B26',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  quickActionButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  statsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 22,
  },
  statCard: {
    flex: 1,
    backgroundColor: '#0F1B26',
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  statValue: {
    fontSize: 28,
    fontWeight: '800',
    marginBottom: 6,
  },
  statLabel: {
    color: '#A0B1BC',
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
  },
  sectionTitle: {
    color: '#D7E4EA',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
  },
  cardGroup: {
    gap: 12,
    marginBottom: 20,
  },
  pairingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0F1B26',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 16,
  },
  pairingCopy: {
    flex: 1,
  },
  pairingName: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  pairingMeta: {
    color: '#93A4AE',
    fontSize: 12,
    fontWeight: '600',
  },
  removePairingButton: {
    minWidth: 92,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#FB718566',
    backgroundColor: '#3F1118',
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removePairingButtonText: {
    color: '#FECACA',
    fontSize: 13,
    fontWeight: '700',
  },
  statusDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#16A34A',
    marginRight: 14,
  },
  sessionCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 16,
  },
  sessionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sessionPrimaryAction: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingRight: 12,
  },
  primaryCardPressed: {
    opacity: 0.88,
  },
  sessionIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0EA5E9',
    marginRight: 12,
  },
  sessionCopy: {
    flex: 1,
  },
  sessionTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  sessionMeta: {
    color: '#93A4AE',
    fontSize: 12,
    fontWeight: '600',
  },
  sessionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginLeft: 12,
    zIndex: 99,
    elevation: 8,
  },
  mapCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 12,
    marginBottom: 18,
  },
  mapCaption: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  mapDescription: {
    color: '#CBD5E1',
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 6,
  },
  mapMeta: {
    color: '#93A4AE',
    fontSize: 12,
  },
  alertCard: {
    position: 'relative',
    backgroundColor: '#0F1B26',
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
  },
  alertCardPressable: {
    borderRadius: 16,
  },
  alertHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  alertIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  alertCopy: {
    flex: 1,
  },
  alertTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  alertMeta: {
    color: '#93A4AE',
    fontSize: 12,
    lineHeight: 18,
  },
  alertMessagePreview: {
    color: '#CBD5E1',
    fontSize: 13,
    lineHeight: 18,
    marginTop: 10,
  },
  alertDetail: {
    color: '#FDE68A',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 8,
  },
  alertBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  protectedBadge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: '#3F3C17',
    borderWidth: 1,
    borderColor: '#EAB308',
  },
  protectedBadgeText: {
    color: '#FDE68A',
    fontSize: 11,
    fontWeight: '800',
  },
  riskBadge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  riskBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  alertFooter: {
    marginTop: 14,
    gap: 12,
  },
  alertStatus: {
    color: '#A0B1BC',
    fontSize: 12,
    fontWeight: '700',
  },
  alertActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    zIndex: 99,
    elevation: 8,
  },
  ackButton: {
    flexGrow: 1,
    flexBasis: 132,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#16A34A',
    zIndex: 99,
    elevation: 8,
  },
  ackButtonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  openSessionButton: {
    flexGrow: 1,
    flexBasis: 132,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    zIndex: 99,
    elevation: 8,
  },
  openSessionText: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '700',
  },
  dismissButton: {
    flexGrow: 1,
    flexBasis: 132,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#3F1D2E',
    borderWidth: 1,
    borderColor: '#7F1D4A',
    zIndex: 99,
    elevation: 8,
  },
  inlineActionButton: {
    minWidth: 44,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 10,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    zIndex: 99,
    elevation: 8,
  },
  inlineActionButtonDanger: {
    backgroundColor: '#27111D',
    borderColor: '#4A1D31',
  },
  inlineActionButtonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dismissButtonText: {
    color: '#FBCFE8',
    fontSize: 13,
    fontWeight: '700',
  },
  inlineActionButtonTextDisabled: {
    color: '#94A3B8',
  },
  inlineActionButtonDisabled: {
    opacity: 0.58,
  },
  actionButtonPressed: {
    opacity: 0.84,
  },
  actionButtonDisabled: {
    opacity: 0.72,
  },
  emptyCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#22313D',
    paddingVertical: 30,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 10,
    marginBottom: 18,
  },
  emptyText: {
    color: '#93A4AE',
    fontSize: 14,
    textAlign: 'center',
  },
});
