import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback, stopSpeaking } from '@/services/accessibility';
import { savePreRegistrationLanguage } from '@/services/preRegistrationPreferences';
import type { AppLanguage } from '@/stores/settingsStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useMemo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { PreAuthScaffold } from '@/components/preauth/PreAuthScaffold';
import { getPreAuthModeTheme } from '@/components/preauth/modeTheme';

const LANGUAGE_OPTIONS: {
  code: AppLanguage;
}[] = [
  { code: 'fr' },
  { code: 'en' },
  { code: 'ar' },
];

export default function PreAuthLanguageScreen() {
  const { t, speak } = useLanguage();
  const mode = useSettingsStore((state) => state.settings.mode);
  const setPreferredAuthScreen = useSettingsStore((state) => state.setPreferredAuthScreen);
  const theme = useMemo(() => getPreAuthModeTheme(mode), [mode]);

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      stopSpeaking();
      void speak('preauth.language.voiceIntro');
    });

    return () => cancelAnimationFrame(frameId);
  }, [speak]);

  const handleSelect = async (nextLanguage: AppLanguage) => {
    setPreferredAuthScreen('login');
    await savePreRegistrationLanguage(nextLanguage);
    await hapticFeedback('success');
    const selectedLabel = t(`preauth.language.options.${nextLanguage}.label`, {
      lng: nextLanguage,
    });
    await speak('preauth.language.selectedSpeech', {
      lang: nextLanguage,
      language: selectedLabel,
    });
    router.replace('/preauth/login' as any);
  };

  return (
    <PreAuthScaffold
      title={String(t('preauth.language.title'))}
      subtitle={String(t('preauth.language.subtitle'))}
      theme={theme}
      progress={{
        currentStep: 1,
        totalSteps: 3,
        label: String(t('preauth.common.stepLabel', { step: 1, total: 3 })),
        hint: String(t('preauth.common.stepHint')),
      }}
      titleAccessibilityHint={String(t('preauth.common.titleHint'))}
      subtitleAccessibilityHint={String(t('preauth.common.subtitleHint'))}
    >
      <View style={styles.options}>
        {LANGUAGE_OPTIONS.map((option) => {
          const label = String(t(`preauth.language.options.${option.code}.label`));
          const description = String(t(`preauth.language.options.${option.code}.description`));

          return (
            <TouchableOpacity
              key={option.code}
              style={[styles.option, { backgroundColor: theme.panel, borderColor: theme.border }]}
              onPress={() => void handleSelect(option.code)}
              accessibilityRole="button"
              accessibilityLabel={String(
                t(`preauth.language.options.${option.code}.accessibilityLabel`)
              )}
              accessibilityHint={String(t('preauth.language.optionHint'))}
              activeOpacity={0.85}
            >
              <View style={[styles.icon, { backgroundColor: `${theme.accent}1A` }]}>
                <FontAwesome5 name="language" size={22} color={theme.accent} />
              </View>
              <View style={styles.optionText}>
                <Text
                  style={[styles.optionLabel, { color: theme.text }]}
                  accessibilityRole="text"
                  accessibilityLabel={label}
                  accessibilityHint={String(t('preauth.common.optionTitleHint'))}
                >
                  {label}
                </Text>
                <Text
                  style={[styles.optionDescription, { color: theme.mutedText }]}
                  accessibilityRole="text"
                  accessibilityLabel={description}
                  accessibilityHint={String(t('preauth.common.optionDescriptionHint'))}
                >
                  {description}
                </Text>
              </View>
              <FontAwesome5 name="chevron-right" size={15} color={theme.accent} />
            </TouchableOpacity>
          );
        })}
      </View>
    </PreAuthScaffold>
  );
}

const styles = StyleSheet.create({
  options: {
    gap: 14,
  },
  option: {
    minHeight: 88,
    borderRadius: 18,
    borderWidth: 1.5,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  icon: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionText: {
    flex: 1,
  },
  optionLabel: {
    fontSize: 22,
    fontWeight: '800',
  },
  optionDescription: {
    marginTop: 4,
    fontSize: 14,
    lineHeight: 20,
  },
});
