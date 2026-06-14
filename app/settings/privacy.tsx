import { useTranslation } from '@/i18n/LanguageContext';
import { speak } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { useSettingsStore } from '@/stores/settingsStore';
import { resetClientSession } from '@/utils/authSession';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { getLowVisionPalette, getLowVisionVisualScale } from '@/utils/lowVisionTheme';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Alert, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function PrivacyScreen() {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const palette = getLowVisionPalette(settings.high_contrast, settings.color_theme);
  const visualScale = getLowVisionVisualScale(settings.font_scale);

  const toggle = async (key: string, value: boolean) => {
    updateSettings({ [key]: value } as any);
    speak(value ? t('common.enabled') : t('common.disabled'));
    try {
      await api.patch('/users/me/settings', { [key]: value });
    } catch {
      // offline updates still apply locally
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
          {t('settings.privacy')}
        </Text>
        <View style={{ width: STANDARD_ICON_BUTTON_SIZE }} />
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View
          style={[
            styles.card,
            {
              backgroundColor: palette.surface,
              borderColor: palette.border,
            },
          ]}
        >
          <FontAwesome5
            name="user-secret"
            size={24}
            color={palette.primary}
            style={styles.cardIcon}
          />
          <Text
            style={[
              styles.cardTitle,
              {
                color: palette.textPrimary,
                fontSize: 17 * visualScale,
              },
            ]}
          >
            {t('settings.privateMode')}
          </Text>
          <Text
            style={[
              styles.cardDesc,
              {
                color: palette.textSecondary,
                fontSize: 13 * visualScale,
                lineHeight: 18 * visualScale,
              },
            ]}
          >
            {t('settings.privateModeDesc')}
          </Text>
          <View style={[styles.switchRow, { borderTopColor: palette.border }]}>
            <Text
              style={[
                styles.switchLabel,
                {
                  color: palette.textSecondary,
                  fontSize: 14 * visualScale,
                },
              ]}
            >
              {settings.private_mode ? t('common.enabled') : t('common.disabled')}
            </Text>
            <Switch
              value={settings.private_mode}
              onValueChange={(value) => void toggle('private_mode', value)}
              trackColor={{ false: palette.border, true: palette.primary }}
              thumbColor="#FFFFFF"
            />
          </View>
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: palette.surface,
              borderColor: palette.border,
            },
          ]}
        >
          <FontAwesome5 name="clock" size={24} color={palette.info} style={styles.cardIcon} />
          <Text
            style={[
              styles.cardTitle,
              {
                color: palette.textPrimary,
                fontSize: 17 * visualScale,
              },
            ]}
          >
            {t('settings.dataRetention')}
          </Text>
          <Text
            style={[
              styles.cardDesc,
              {
                color: palette.textSecondary,
                fontSize: 13 * visualScale,
                lineHeight: 18 * visualScale,
              },
            ]}
          >
            {t('settings.dataRetentionDesc')}
          </Text>
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: palette.surface,
              borderColor: palette.border,
            },
          ]}
        >
          <FontAwesome5 name="trash-alt" size={24} color={palette.primary} style={styles.cardIcon} />
          <Text
            style={[
              styles.cardTitle,
              {
                color: palette.textPrimary,
                fontSize: 17 * visualScale,
              },
            ]}
          >
            {t('settings.mediaTTL')}
          </Text>
          <Text
            style={[
              styles.cardDesc,
              {
                color: palette.textSecondary,
                fontSize: 13 * visualScale,
                lineHeight: 18 * visualScale,
              },
            ]}
          >
            {t('settings.mediaTTLDesc')}
          </Text>
        </View>

        <TouchableOpacity
          style={[
            styles.dangerButton,
            {
              backgroundColor: palette.surface,
              borderColor: palette.danger,
            },
          ]}
          onPress={() => {
            Alert.alert(t('settings.deleteAllData'), t('settings.deleteAllDataConfirm'), [
              { text: t('common.cancel'), style: 'cancel' },
              {
                text: t('common.confirm'),
                style: 'destructive',
                onPress: async () => {
                  try {
                    await api.delete('/users/me');
                    resetClientSession();
                    router.replace('/preauth/login' as any);
                  } catch (error: any) {
                    Alert.alert(t('common.error'), error.message);
                  }
                },
              },
            ]);
          }}
        >
          <FontAwesome5 name="exclamation-triangle" size={14} color={palette.danger} />
          <Text
            style={[
              styles.dangerText,
              {
                color: palette.danger,
                fontSize: 14 * visualScale,
              },
            ]}
          >
            {t('settings.deleteAllData')}
          </Text>
        </TouchableOpacity>

        <View style={{ height: 40 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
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
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 20,
    marginTop: 16,
  },
  cardIcon: {
    alignSelf: 'center',
  },
  cardTitle: {
    textAlign: 'center',
    marginTop: 12,
    fontWeight: 'bold',
  },
  cardDesc: {
    textAlign: 'center',
    marginTop: 8,
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 16,
    borderTopWidth: 1,
    paddingTop: 12,
  },
  switchLabel: {},
  dangerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    minHeight: STANDARD_BUTTON_HEIGHT,
    marginTop: 24,
  },
  dangerText: {
    fontWeight: 'bold',
  },
});
