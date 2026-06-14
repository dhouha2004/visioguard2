import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import {
  areAllCorePermissionsGranted,
  CorePermissionKind,
  CorePermissionSnapshot,
  getCorePermissionSnapshot,
  requestAllCorePermissions,
  requestCorePermission,
} from '@/services/devicePermissions';
import { useSettingsStore } from '@/stores/settingsStore';
import { getHomeRouteForMode } from '@/utils/appRoutes';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';
import { reconcilePermissionState } from '@/utils/permissionState';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useRef } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const DEFAULT_SNAPSHOT: CorePermissionSnapshot = {
  camera: 'undetermined',
  microphone: 'undetermined',
  location: 'undetermined',
  notifications: 'undetermined',
};

type PermissionCard = {
  key: Exclude<CorePermissionKind, 'notifications'>;
  icon: 'camera' | 'microphone' | 'map-marker-alt';
  reasonKey: string;
};

const permissionCards: PermissionCard[] = [
  { key: 'camera', icon: 'camera', reasonKey: 'permissions.cameraReason' },
  { key: 'microphone', icon: 'microphone', reasonKey: 'permissions.microphoneReason' },
  { key: 'location', icon: 'map-marker-alt', reasonKey: 'permissions.locationReason' },
];

async function syncPermissionSnapshot(snapshot: CorePermissionSnapshot) {
  try {
    await api.patch('/auth/permissions', {
      camera_status: snapshot.camera,
      microphone_status: snapshot.microphone,
      location_status: snapshot.location,
    });
  } catch {
    // Permission state still stays local if the API is temporarily unreachable.
  }
}

export default function AuthPermissionsScreen() {
  const { t, speak } = useLanguage();
  const language = useSettingsStore((state) => state.settings.language);
  const mode = useSettingsStore((state) => state.settings.mode);
  const setPermissionsOnboardingComplete = useSettingsStore(
    (state) => state.setPermissionsOnboardingComplete
  );
  const [permissions, setPermissions] = useState<CorePermissionSnapshot>(DEFAULT_SNAPSHOT);
  const hasAutoNavigatedRef = useRef(false);
  const allGranted = areAllCorePermissionsGranted(permissions);

  const finishIfReady = useCallback(async () => {
    if (hasAutoNavigatedRef.current) {
      return;
    }

    hasAutoNavigatedRef.current = true;
    await hapticFeedback('success');
    await speak('permissions.saved', { lang: language });
    router.replace(getHomeRouteForMode(mode) as any);
  }, [language, mode, speak]);

  const refreshPermissions = useCallback(async () => {
    const { allGranted: granted, snapshot } = await reconcilePermissionState();
    if (snapshot) {
      setPermissions(snapshot);
    }

    if (granted) {
      await finishIfReady();
    } else {
      hasAutoNavigatedRef.current = false;
    }
  }, [finishIfReady]);

  useEffect(() => {
    void refreshPermissions();
  }, [refreshPermissions]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshPermissions();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [refreshPermissions]);

  const permissionLabel = useMemo(
    () => ({
      camera: t('permissions.camera'),
      microphone: t('permissions.microphone'),
      location: t('permissions.location'),
      notifications: t('permissions.notifications'),
    }),
    [t]
  );

  const statusLabel = useCallback(
    (status: CorePermissionSnapshot[CorePermissionKind]) => {
      switch (status) {
        case 'granted':
          return t('permissions.granted');
        case 'denied':
          return t('permissions.denied');
        default:
          return t('permissions.notAsked');
      }
    },
    [t]
  );

  const requestOne = useCallback(
    async (kind: CorePermissionKind) => {
      const snapshot = await requestCorePermission(kind);
      setPermissions(snapshot);
      await syncPermissionSnapshot(snapshot);
      await hapticFeedback(snapshot[kind] === 'granted' ? 'success' : 'warning');
      await speak(
        `${permissionLabel[kind]} ${statusLabel(snapshot[kind])}`,
        { lang: language }
      );
      if (areAllCorePermissionsGranted(snapshot)) {
        await finishIfReady();
      }
    },
    [finishIfReady, language, permissionLabel, speak, statusLabel]
  );

  const requestAll = useCallback(async () => {
    const snapshot = await requestAllCorePermissions();
    setPermissions(snapshot);
    await syncPermissionSnapshot(snapshot);
    const granted = areAllCorePermissionsGranted(snapshot);
    await hapticFeedback(granted ? 'success' : 'warning');
    await speak(granted ? 'permissions.allGranted' : 'permissions.required', { lang: language });
    if (granted) {
      await finishIfReady();
    }
  }, [finishIfReady, language, speak]);

  const continueToApp = useCallback(async () => {
    const snapshot = await getCorePermissionSnapshot();
    setPermissions(snapshot);

    if (!areAllCorePermissionsGranted(snapshot)) {
      await hapticFeedback('warning');
      await speak('permissions.required', { lang: language });
      return;
    }

    await syncPermissionSnapshot(snapshot);
    setPermissionsOnboardingComplete(true);
    await finishIfReady();
  }, [finishIfReady, language, setPermissionsOnboardingComplete, speak]);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <View style={styles.iconRing}>
            <FontAwesome5 name="shield-alt" size={30} color="#0D9488" />
          </View>
          <Text style={styles.title}>{t('permissions.title')}</Text>
          <Text style={styles.subtitle}>{t('permissions.subtitle')}</Text>
        </View>

        <View style={styles.cardList}>
          {permissionCards.map((card) => {
            const state = permissions[card.key];
            const granted = state === 'granted';
            const denied = state === 'denied';
            const accentColor = granted ? '#16A34A' : denied ? '#DC2626' : '#0D9488';

            return (
              <View
                key={card.key}
                style={[styles.permissionCard, { borderColor: `${accentColor}55` }]}
                accessible
                accessibilityRole="text"
                accessibilityLabel={`${permissionLabel[card.key]} ${statusLabel(state)}. ${t(card.reasonKey)}`}
              >
                <View style={styles.permissionHeader}>
                  <View style={[styles.permissionIcon, { backgroundColor: `${accentColor}1A` }]}>
                    <FontAwesome5 name={card.icon} size={18} color={accentColor} />
                  </View>
                  <View style={styles.permissionCopy}>
                    <Text style={styles.permissionTitle}>{permissionLabel[card.key]}</Text>
                    <Text style={[styles.permissionStatus, { color: accentColor }]}>
                      {statusLabel(state)}
                    </Text>
                    <Text style={styles.permissionReason}>{t(card.reasonKey)}</Text>
                  </View>
                </View>

                <TouchableOpacity
                  style={[
                    styles.permissionButton,
                    denied ? styles.secondaryButton : styles.primaryButton,
                  ]}
                  onPress={() =>
                    denied ? Linking.openSettings() : requestOne(card.key)
                  }
                  accessibilityRole="button"
                  accessibilityLabel={
                    denied
                      ? t('permissions.openSettings')
                      : t('permissions.requestOne', { permission: permissionLabel[card.key] })
                  }
                >
                  <Text
                    style={[
                      styles.permissionButtonText,
                      denied && styles.secondaryButtonText,
                    ]}
                  >
                    {denied
                      ? t('permissions.openSettings')
                      : t('permissions.requestOne', { permission: permissionLabel[card.key] })}
                  </Text>
                </TouchableOpacity>
              </View>
            );
          })}
        </View>

        <TouchableOpacity
          style={styles.bulkButton}
          onPress={requestAll}
          accessibilityRole="button"
          accessibilityLabel={t('permissions.grantAll')}
        >
          <FontAwesome5 name="check-double" size={16} color="#FFFFFF" />
          <Text style={styles.bulkButtonText}>{t('permissions.grantAll')}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.continueButton, !allGranted && styles.continueButtonDisabled]}
          onPress={continueToApp}
          accessibilityRole="button"
          accessibilityLabel={t('permissions.continueToApp')}
          accessibilityHint={allGranted ? undefined : t('permissions.required')}
        >
          <Text style={styles.continueButtonText}>{t('permissions.continueToApp')}</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#06131A',
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 32,
  },
  hero: {
    alignItems: 'center',
    marginBottom: 28,
  },
  iconRing: {
    width: 78,
    height: 78,
    borderRadius: 39,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0D94881A',
    borderWidth: 1.5,
    borderColor: '#0D948855',
    marginBottom: 18,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '800',
    marginBottom: 10,
  },
  subtitle: {
    color: '#93A4AE',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  cardList: {
    gap: 14,
    marginBottom: 20,
  },
  permissionCard: {
    backgroundColor: '#0D1A22',
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 16,
  },
  permissionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  permissionIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  permissionCopy: {
    flex: 1,
  },
  permissionTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 4,
  },
  permissionStatus: {
    fontSize: 13,
    fontWeight: '600',
  },
  permissionReason: {
    color: '#AFC0C9',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 8,
  },
  permissionButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButton: {
    backgroundColor: '#0D9488',
  },
  secondaryButton: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: '#355163',
  },
  permissionButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButtonText: {
    color: '#D7E4EA',
  },
  bulkButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    backgroundColor: '#0F766E',
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  bulkButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  continueButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#2D4B5D',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#0B1620',
  },
  continueButtonDisabled: {
    opacity: 0.58,
  },
  continueButtonText: {
    color: '#D7E4EA',
    fontSize: 16,
    fontWeight: '700',
  },
});
