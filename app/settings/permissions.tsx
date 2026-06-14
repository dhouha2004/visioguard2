import { useTranslation } from '@/i18n/LanguageContext';
import { hapticFeedback, speak } from '@/services/accessibility';
import {
  arePushNotificationsSupported,
  getNotificationPermissionState,
  isBackgroundLocationSupported,
  requestNotificationPermissionState,
} from '@/services/devicePermissions';
import { getLocationErrorMessage, requestLocationPermissions } from '@/services/locationService';
import { ensurePushTokenRegistered } from '@/services/pushNotifications';
import { useSettingsStore } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { reconcilePermissionState } from '@/utils/permissionState';
import { getLowVisionPalette, getLowVisionVisualScale } from '@/utils/lowVisionTheme';
import { FontAwesome5 } from '@expo/vector-icons';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { Camera } from 'expo-camera';
import * as Location from 'expo-location';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  AppState,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type PermStatus = 'undetermined' | 'granted' | 'denied';
type SettingsPalette = ReturnType<typeof getLowVisionPalette>;

export default function PermissionsScreen() {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const palette = getLowVisionPalette(settings.high_contrast, settings.color_theme);
  const visualScale = getLowVisionVisualScale(settings.font_scale);
  const notificationsSupported = arePushNotificationsSupported();
  const backgroundLocationSupported = isBackgroundLocationSupported();
  const setPermissionsOnboardingComplete = useSettingsStore(
    (state) => state.setPermissionsOnboardingComplete
  );
  const [camera, setCamera] = useState<PermStatus>('undetermined');
  const [microphone, setMicrophone] = useState<PermStatus>('undetermined');
  const [location, setLocation] = useState<PermStatus>('undetermined');
  const [backgroundLocation, setBackgroundLocation] = useState<PermStatus>('undetermined');
  const [notifications, setNotifications] = useState<PermStatus>('undetermined');

  const checkPermissions = useCallback(async () => {
    const cam = await Camera.getCameraPermissionsAsync();
    setCamera(cam.granted ? 'granted' : cam.canAskAgain ? 'undetermined' : 'denied');

    const mic = await getRecordingPermissionsAsync();
    setMicrophone(mic.granted ? 'granted' : mic.canAskAgain ? 'undetermined' : 'denied');

    const loc = await Location.getForegroundPermissionsAsync();
    setLocation(loc.granted ? 'granted' : loc.canAskAgain ? 'undetermined' : 'denied');

    if (backgroundLocationSupported) {
      try {
        const bgLoc = await Location.getBackgroundPermissionsAsync();
        setBackgroundLocation(
          bgLoc.granted ? 'granted' : bgLoc.canAskAgain ? 'undetermined' : 'denied'
        );
      } catch {
        setBackgroundLocation('denied');
      }
    } else {
      setBackgroundLocation('denied');
    }

    setNotifications(await getNotificationPermissionState());
    const { allGranted } = await reconcilePermissionState();
    setPermissionsOnboardingComplete(allGranted);
  }, [backgroundLocationSupported, setPermissionsOnboardingComplete]);

  useEffect(() => {
    void checkPermissions();
  }, [checkPermissions]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void checkPermissions();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [checkPermissions]);

  const requestCamera = async () => {
    const res = await Camera.requestCameraPermissionsAsync();
    setCamera(res.granted ? 'granted' : 'denied');
    await hapticFeedback('light');
    speak(res.granted ? t('permissions.granted') : t('permissions.denied'));
    await checkPermissions();
  };

  const requestMicrophone = async () => {
    const res = await requestRecordingPermissionsAsync();
    setMicrophone(res.granted ? 'granted' : 'denied');
    await hapticFeedback('light');
    speak(res.granted ? t('permissions.granted') : t('permissions.denied'));
    await checkPermissions();
  };

  const requestLocation = async () => {
    const res = await Location.requestForegroundPermissionsAsync();
    setLocation(res.granted ? 'granted' : 'denied');
    await hapticFeedback('light');
    speak(res.granted ? t('permissions.granted') : t('permissions.denied'));
    await checkPermissions();
  };

  const requestBackgroundLocation = async () => {
    if (!backgroundLocationSupported) {
      await hapticFeedback('warning');
      Alert.alert(
        'Background location',
        'Background location requires a development build or standalone app.'
      );
      return;
    }

    try {
      await requestLocationPermissions({ background: true });
      setLocation('granted');
      setBackgroundLocation('granted');
      await hapticFeedback('light');
      speak(t('permissions.granted'));
      await checkPermissions();
    } catch (error) {
      const foreground = await Location.getForegroundPermissionsAsync();
      const background = await Location.getBackgroundPermissionsAsync();
      setLocation(foreground.granted ? 'granted' : foreground.canAskAgain ? 'undetermined' : 'denied');
      setBackgroundLocation(
        background.granted ? 'granted' : background.canAskAgain ? 'undetermined' : 'denied'
      );
      await hapticFeedback('error');
      Alert.alert(t('common.error'), getLocationErrorMessage(error));
      await checkPermissions();
    }
  };

  const requestNotifications = async () => {
    if (!notificationsSupported) {
      await hapticFeedback('warning');
      Alert.alert(
        t('permissions.notifications'),
        'Remote push notifications are not available in Expo Go. Use a development build to enable emergency push alerts.'
      );
      return;
    }

    const nextState = await requestNotificationPermissionState();
    setNotifications(nextState);
    if (nextState === 'granted') {
      void ensurePushTokenRegistered().catch(() => undefined);
    }
    await hapticFeedback('light');
    speak(nextState === 'granted' ? t('permissions.granted') : t('permissions.denied'));
    await checkPermissions();
  };

  const openSettings = () => {
    if (Platform.OS === 'ios') {
      Linking.openURL('app-settings:');
    } else {
      Linking.openSettings();
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: palette.background }]}>
      <View style={[styles.header, { borderBottomColor: palette.border }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          accessibilityLabel={t('common.back')}
          style={[
            styles.backButton,
            {
              backgroundColor: palette.card,
              borderColor: palette.border,
            },
          ]}
        >
          <FontAwesome5 name="arrow-left" size={18} color={palette.textPrimary} />
        </TouchableOpacity>
        <Text
          style={[
            styles.title,
            {
              color: palette.textPrimary,
              fontSize: 20 * visualScale,
            },
          ]}
        >
          {t('settings.permissions')}
        </Text>
        <View style={{ width: STANDARD_ICON_BUTTON_SIZE }} />
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <Text
          style={[
            styles.desc,
            {
              color: palette.textSecondary,
              fontSize: 13 * visualScale,
              lineHeight: 18 * visualScale,
            },
          ]}
        >
          {t('permissions.description')}
        </Text>

        <PermRow
          icon="camera"
          label={t('permissions.camera')}
          status={camera}
          onRequest={requestCamera}
          onOpenSettings={openSettings}
          palette={palette}
          t={t}
          visualScale={visualScale}
        />

        <PermRow
          icon="microphone"
          label={t('permissions.microphone')}
          status={microphone}
          onRequest={requestMicrophone}
          onOpenSettings={openSettings}
          palette={palette}
          t={t}
          visualScale={visualScale}
        />

        <PermRow
          icon="map-marker-alt"
          label={t('permissions.location')}
          status={location}
          onRequest={requestLocation}
          onOpenSettings={openSettings}
          palette={palette}
          t={t}
          visualScale={visualScale}
        />

        <PermRow
          icon="location-arrow"
          label="Background location"
          status={backgroundLocation}
          onRequest={requestBackgroundLocation}
          onOpenSettings={openSettings}
          palette={palette}
          t={t}
          visualScale={visualScale}
        />

        <PermRow
          icon="bell"
          label={t('permissions.notifications')}
          status={notifications}
          onRequest={requestNotifications}
          onOpenSettings={openSettings}
          palette={palette}
          t={t}
          visualScale={visualScale}
        />

        <TouchableOpacity
          style={[
            styles.settingsButton,
            {
              backgroundColor: palette.surface,
              borderColor: palette.primary,
            },
          ]}
          onPress={openSettings}
          accessibilityLabel={t('permissions.openSettings')}
        >
          <FontAwesome5 name="cog" size={14} color={palette.primary} />
          <Text
            style={[
              styles.settingsText,
              {
                color: palette.primary,
                fontSize: 14 * visualScale,
              },
            ]}
          >
            {t('permissions.openSettings')}
          </Text>
        </TouchableOpacity>

        <View style={{ height: 40 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function PermRow({
  icon,
  label,
  status,
  onRequest,
  onOpenSettings,
  palette,
  t,
  visualScale,
}: {
  icon: string;
  label: string;
  status: PermStatus;
  onRequest: () => void;
  onOpenSettings: () => void;
  palette: SettingsPalette;
  t: any;
  visualScale: number;
}) {
  const color =
    status === 'granted'
      ? palette.success
      : status === 'denied'
        ? palette.danger
        : palette.primary;
  const statusText =
    status === 'granted'
      ? t('permissions.granted')
      : status === 'denied'
        ? t('permissions.denied')
        : t('permissions.notAsked');

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
        },
      ]}
    >
      <View style={styles.cardRow}>
        <FontAwesome5 name={icon} size={20} color={color} />
        <View style={styles.cardCopy}>
          <Text
            style={[
              styles.cardLabel,
              {
                color: palette.textPrimary,
                fontSize: 15 * visualScale,
              },
            ]}
          >
            {label}
          </Text>
          <Text
            style={[
              styles.cardStatus,
              {
                color,
                fontSize: 12 * visualScale,
              },
            ]}
          >
            {statusText}
          </Text>
        </View>

        {status !== 'granted' ? (
          <TouchableOpacity
            style={[
              styles.requestBtn,
              {
                backgroundColor: palette.primary,
              },
            ]}
            onPress={status === 'denied' ? onOpenSettings : onRequest}
            accessibilityLabel={`${t('permissions.grant')} ${label}`}
          >
            <Text style={[styles.requestText, { fontSize: 12 * visualScale }]}>
              {status === 'denied' ? t('permissions.openSettings') : t('permissions.grant')}
            </Text>
          </TouchableOpacity>
        ) : (
          <FontAwesome5 name="check-circle" size={20} color={palette.success} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
  },
  backButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontWeight: 'bold',
  },
  scroll: {
    flex: 1,
    paddingHorizontal: 16,
  },
  scrollContent: {
    paddingBottom: 20,
  },
  desc: {
    marginTop: 8,
    marginBottom: 16,
  },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 16,
    marginBottom: 10,
  },
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  cardCopy: {
    flex: 1,
    marginLeft: 14,
  },
  cardLabel: {
    fontWeight: '600',
  },
  cardStatus: {
    marginTop: 2,
  },
  requestBtn: {
    borderRadius: 8,
    paddingHorizontal: 14,
    minHeight: STANDARD_BUTTON_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  requestText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
  },
  settingsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    minHeight: STANDARD_BUTTON_HEIGHT,
    marginTop: 20,
  },
  settingsText: {
    fontWeight: '600',
  },
});
