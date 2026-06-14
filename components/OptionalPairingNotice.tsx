import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import type { AppMode } from '@/stores/settingsStore';
import { getHomeRouteForMode, getSettingsRouteForMode } from '@/utils/appRoutes';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

type OptionalPairingNoticeProps = {
  mode: AppMode;
};

export function OptionalPairingNotice({ mode }: OptionalPairingNoticeProps) {
  const { t } = useLanguage();

  const continueToApp = async () => {
    await hapticFeedback('success');
    router.replace(getHomeRouteForMode(mode) as any);
  };

  return (
    <View style={styles.container}>
      <View style={styles.iconRing}>
        <FontAwesome5 name="link" size={28} color="#60A5FA" />
      </View>
      <Text style={styles.title}>
        {t('pairing.optionalTitle', {
          defaultValue: 'Assistant connection is optional',
        })}
      </Text>
      <Text style={styles.body}>
        {t('pairing.optionalBody', {
          defaultValue:
            'You can start using the app right away. If you ever want to connect an assistant, your pairing code is available only in Settings.',
        })}
      </Text>

      <TouchableOpacity
        style={styles.primaryButton}
        onPress={() => {
          void continueToApp();
        }}
        accessibilityRole="button"
        accessibilityLabel={t('pairing.continueToHome')}
      >
        <Text style={styles.primaryButtonText}>{t('pairing.continueToHome')}</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.secondaryButton}
        onPress={() => router.push(getSettingsRouteForMode(mode) as any)}
        accessibilityRole="button"
        accessibilityLabel={t('settings.title')}
      >
        <Text style={styles.secondaryButtonText}>{t('settings.title')}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 22,
    paddingTop: 34,
    paddingBottom: 26,
    alignItems: 'center',
  },
  iconRing: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#1D4ED81A',
    borderWidth: 1.5,
    borderColor: '#60A5FA66',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 12,
  },
  body: {
    color: '#D7E4EA',
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'center',
    marginBottom: 24,
  },
  primaryButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    width: '100%',
    borderRadius: 16,
    backgroundColor: '#8FD8FF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  primaryButtonText: {
    color: '#03111F',
    fontSize: 18,
    fontWeight: '900',
  },
  secondaryButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#274056',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0D1A26',
  },
  secondaryButtonText: {
    color: '#E2E8F0',
    fontSize: 16,
    fontWeight: '800',
  },
});
