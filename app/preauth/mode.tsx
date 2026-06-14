import { AccessibleActionButton } from '@/components/preauth/AccessibleActionButton';
import { PreAuthScaffold } from '@/components/preauth/PreAuthScaffold';
import { getPreAuthModeTheme } from '@/components/preauth/modeTheme';
import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback, stopSpeaking } from '@/services/accessibility';
import {
  savePreRegistrationMode,
} from '@/services/preRegistrationPreferences';
import type { AppMode } from '@/stores/settingsStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

const MODE_OPTIONS: {
  mode: AppMode;
  icon: 'hands-helping' | 'low-vision' | 'headset';
}[] = [
  {
    mode: 'blind',
    icon: 'hands-helping',
  },
  {
    mode: 'low_vision',
    icon: 'low-vision',
  },
  {
    mode: 'assistant',
    icon: 'headset',
  },
];

export default function PreAuthModeScreen() {
  const { t, speak } = useLanguage();
  const currentMode = useSettingsStore((state) => state.settings.mode);
  const languageSelectionComplete = useSettingsStore(
    (state) => state.languageSelectionComplete
  );
  const registrationDraftMode = useSettingsStore((state) => state.registrationDraft.mode);
  const setPreferredAuthScreen = useSettingsStore((state) => state.setPreferredAuthScreen);
  const [selectedMode, setSelectedMode] = useState<AppMode | null>(registrationDraftMode);
  const theme = useMemo(
    () => getPreAuthModeTheme(selectedMode ?? registrationDraftMode ?? currentMode),
    [currentMode, registrationDraftMode, selectedMode]
  );

  useEffect(() => {
    setSelectedMode(registrationDraftMode);
  }, [registrationDraftMode]);

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      stopSpeaking();
      void speak('preauth.mode.voiceIntro');
    });

    return () => cancelAnimationFrame(frameId);
  }, [speak]);

  useEffect(() => {
    if (!languageSelectionComplete) {
      router.replace('/preauth/language' as any);
    }
  }, [languageSelectionComplete]);

  const chooseMode = async (mode: AppMode, title: string) => {
    setSelectedMode(mode);
    await savePreRegistrationMode(mode);
    await hapticFeedback('medium');
    await speak('preauth.mode.selectedSpeech', { mode: title });
  };

  const continueToRegister = async () => {
    if (!selectedMode) {
      return;
    }

    await savePreRegistrationMode(selectedMode);
    setPreferredAuthScreen('register');
    router.push('/preauth/register' as any);
  };

  return (
    <PreAuthScaffold
      title={String(t('preauth.mode.title'))}
      subtitle={String(t('preauth.mode.subtitle'))}
      theme={theme}
      progress={{
        currentStep: 2,
        totalSteps: 3,
        label: String(t('preauth.common.stepLabel', { step: 2, total: 3 })),
        hint: String(t('preauth.common.stepHint')),
      }}
      titleAccessibilityHint={String(t('preauth.common.titleHint'))}
      subtitleAccessibilityHint={String(t('preauth.common.subtitleHint'))}
      onBack={() => {
        setPreferredAuthScreen('login');
        router.replace('/preauth/login' as any);
      }}
      backAccessibilityLabel={String(t('common.back'))}
      backAccessibilityHint={String(t('accessibility.doubleTapGoBack'))}
    >
      <View style={styles.options}>
        {MODE_OPTIONS.map((option) => {
          const selected = selectedMode === option.mode;
          const optionTheme = getPreAuthModeTheme(option.mode);
          const title = String(t(`preauth.mode.options.${option.mode}.title`));
          const description = String(t(`preauth.mode.options.${option.mode}.description`));

          return (
            <TouchableOpacity
              key={option.mode}
              style={[
                styles.card,
                {
                  backgroundColor: theme.panel,
                  borderColor: selected ? optionTheme.accent : theme.border,
                },
              ]}
              onPress={() => void chooseMode(option.mode, title)}
              accessibilityRole="button"
              accessibilityLabel={String(t('preauth.mode.selectOptionLabel', { mode: title }))}
              accessibilityHint={String(t('preauth.mode.optionHint'))}
              accessibilityState={{ selected }}
              activeOpacity={0.85}
            >
              <View style={[styles.icon, { backgroundColor: `${optionTheme.accent}1A` }]}>
                <FontAwesome5 name={option.icon} size={24} color={optionTheme.accent} />
              </View>
              <View style={styles.cardCopy}>
                <Text
                  style={[styles.cardTitle, { color: theme.text }]}
                  accessibilityRole="text"
                  accessibilityLabel={title}
                  accessibilityHint={String(t('preauth.common.optionTitleHint'))}
                >
                  {title}
                </Text>
                <Text
                  style={[styles.cardDescription, { color: theme.mutedText }]}
                  accessibilityRole="text"
                  accessibilityLabel={description}
                  accessibilityHint={String(t('preauth.common.optionDescriptionHint'))}
                >
                  {description}
                </Text>
              </View>
              {selected ? (
                <FontAwesome5 name="check-circle" size={20} color={optionTheme.accent} />
              ) : null}
            </TouchableOpacity>
          );
        })}
      </View>

      <AccessibleActionButton
        label={String(t('preauth.mode.continue'))}
        hint={String(t('preauth.mode.continueHint'))}
        icon="arrow-right"
        theme={theme}
        disabled={!selectedMode}
        onPress={() => void continueToRegister()}
      />
    </PreAuthScaffold>
  );
}

const styles = StyleSheet.create({
  options: {
    gap: 14,
  },
  card: {
    minHeight: 104,
    borderRadius: 18,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  icon: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardCopy: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 22,
    fontWeight: '800',
  },
  cardDescription: {
    marginTop: 5,
    fontSize: 14,
    lineHeight: 20,
  },
});
