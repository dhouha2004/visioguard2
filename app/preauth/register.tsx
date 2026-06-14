import { AccessibleActionButton } from '@/components/preauth/AccessibleActionButton';
import { PreAuthScaffold } from '@/components/preauth/PreAuthScaffold';
import { RecordingSafePasswordInput } from '@/components/preauth/RecordingSafePasswordInput';
import { SocialAuthButtons } from '@/components/preauth/SocialAuthButtons';
import { getPreAuthModeTheme } from '@/components/preauth/modeTheme';
import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback, stopSpeaking } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import {
  authenticateWithSocialProvider,
} from '@/services/socialAuth';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { SocialProvider, UserProfileResponse } from '@/types/auth';
import { finalizeAuthenticatedProfile, resetClientSession } from '@/utils/authSession';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { preparePostRegistrationRoute } from '@/utils/postLoginFlow';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

export default function PreAuthRegisterScreen() {
  const { t, speak } = useLanguage();
  const register = useAuthStore((state) => state.register);
  const applyTokenResponse = useAuthStore((state) => state.applyTokenResponse);
  const setSessionBootstrapping = useAuthStore((state) => state.setSessionBootstrapping);
  const languageSelectionComplete = useSettingsStore(
    (state) => state.languageSelectionComplete
  );
  const settings = useSettingsStore((state) => state.settings);
  const registrationDraft = useSettingsStore((state) => state.registrationDraft);
  const setPreferredAuthScreen = useSettingsStore((state) => state.setPreferredAuthScreen);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);
  const selectedLanguage = settings.language;
  const selectedMode = registrationDraft.mode ?? settings.mode;
  const theme = useMemo(() => getPreAuthModeTheme(selectedMode), [selectedMode]);
  const selectedModeName = String(t(`preauth.auth.modeNames.${selectedMode}`));
  const selectedLanguageName = String(t(`languageNames.${selectedLanguage}`));
  const socialCopy = useMemo(
    () =>
      ({
        en: {
          divider: 'or',
          google: 'Continue with Google',
          apple: 'Continue with iCloud',
          googleHint: 'Signs in or creates your account with Google.',
          appleHint: 'Signs in or creates your account with iCloud.',
          verifying: 'Verifying profile... loading your interface.',
        },
        fr: {
          divider: 'ou',
          google: 'Continuer avec Google',
          apple: 'Continuer avec iCloud',
          googleHint: 'Connecte ou cree votre compte avec Google.',
          appleHint: 'Connecte ou cree votre compte avec iCloud.',
          verifying: 'Verification du profil... chargement de votre interface.',
        },
        ar: {
          divider: 'أو',
          google: 'المتابعة بحساب Google',
          apple: 'المتابعة بحساب iCloud',
          googleHint: 'يسجل الدخول أو ينشئ الحساب بحساب Google.',
          appleHint: 'يسجل الدخول أو ينشئ الحساب بحساب iCloud.',
          verifying: 'جار التحقق من الملف الشخصي وتحميل الواجهة.',
        },
      })[selectedLanguage],
    [selectedLanguage]
  );

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      stopSpeaking();
      void speak('preauth.auth.registerVoiceIntro', { lang: selectedLanguage });
    });

    return () => cancelAnimationFrame(frameId);
  }, [selectedLanguage, speak]);

  useEffect(() => {
    if (!languageSelectionComplete) {
      router.replace('/preauth/language' as any);
      return;
    }

    if (!registrationDraft.mode) {
      router.replace('/preauth/mode' as any);
    }
  }, [languageSelectionComplete, registrationDraft.mode]);

  const submit = async () => {
    if (!languageSelectionComplete) {
      router.replace('/preauth/language' as any);
      return;
    }

    if (!registrationDraft.mode) {
      router.replace('/preauth/mode' as any);
      return;
    }

    if (!fullName.trim() || !email.trim() || !password || !confirmPassword) {
      const title = String(t('preauth.auth.alerts.missingTitle'));
      const message = String(t('preauth.auth.alerts.missingRegister'));
      Alert.alert(title, message);
      void speak(message, { lang: selectedLanguage });
      return;
    }

    if (password !== confirmPassword) {
      const title = String(t('preauth.auth.alerts.passwordMismatchTitle'));
      const message = String(t('preauth.auth.alerts.passwordMismatch'));
      Alert.alert(title, message);
      void speak(message, { lang: selectedLanguage });
      return;
    }

    setSessionBootstrapping(true);
    setLoading(true);
    try {
      await register(
        email.trim().toLowerCase(),
        password,
        fullName.trim(),
        selectedLanguage,
        registrationDraft.mode
      );

      void speak(socialCopy.verifying, { lang: selectedLanguage });
      const user = await api.get<UserProfileResponse>('/users/me');
      const { accountMode, profileLanguage } = await finalizeAuthenticatedProfile(
        user,
        registrationDraft.mode
      );
      await hapticFeedback('success');
      void speak('preauth.auth.welcome', {
        lang: profileLanguage,
        name: user.full_name,
      });

      const nextRoute = await preparePostRegistrationRoute(user, accountMode);
      router.replace(nextRoute as any);
    } catch (error: any) {
      resetClientSession();
      const message = error?.message || String(t('preauth.auth.alerts.unableCreate'));
      await hapticFeedback('error');
      Alert.alert(String(t('preauth.auth.alerts.signUpFailed')), message);
      void speak(message, { lang: selectedLanguage });
    } finally {
      setSessionBootstrapping(false);
      setLoading(false);
    }
  };

  const handleSocialAuth = async (provider: SocialProvider) => {
    setSessionBootstrapping(true);
    setLoading(true);
    try {
      const tokens = await authenticateWithSocialProvider(provider, {
        language: selectedLanguage,
        mode: selectedMode,
      });
      applyTokenResponse(tokens);
      void speak(socialCopy.verifying, { lang: selectedLanguage });
      const user = await api.get<UserProfileResponse>('/users/me');
      const { accountMode, profileLanguage } = await finalizeAuthenticatedProfile(
        user,
        selectedMode
      );
      await hapticFeedback('success');
      void speak('preauth.auth.welcome', {
        lang: profileLanguage,
        name: user.full_name,
      });

      const nextRoute = await preparePostRegistrationRoute(user, accountMode);
      router.replace(nextRoute as any);
    } catch (error: any) {
      resetClientSession();
      const message = error?.message || String(t('preauth.auth.alerts.unableCreate'));
      await hapticFeedback('error');
      Alert.alert(String(t('preauth.auth.alerts.signUpFailed')), message);
      void speak(message, { lang: selectedLanguage });
    } finally {
      setSessionBootstrapping(false);
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.select({ ios: 'padding', android: 'height' })}
      keyboardVerticalOffset={Platform.select({ ios: 0, android: 24 })}
      style={{ flex: 1 }}
    >
      <PreAuthScaffold
        title={String(t('preauth.auth.registerTitle', { mode: selectedModeName }))}
        subtitle={String(
          t('preauth.auth.registerSubtitle', {
            language: selectedLanguage.toUpperCase(),
            mode: selectedModeName,
          })
        )}
        theme={theme}
        progress={{
          currentStep: 3,
          totalSteps: 3,
          label: String(t('preauth.common.stepLabel', { step: 3, total: 3 })),
          hint: String(t('preauth.common.stepHint')),
        }}
        titleAccessibilityHint={String(t('preauth.common.titleHint'))}
        subtitleAccessibilityHint={String(t('preauth.common.subtitleHint'))}
        onBack={() => router.replace('/preauth/mode' as any)}
        backAccessibilityLabel={String(t('common.back'))}
        backAccessibilityHint={String(t('accessibility.doubleTapGoBack'))}
      >
        <View
          style={[
            styles.selectionSummary,
            {
              backgroundColor: theme.panel,
              borderColor: theme.border,
            },
          ]}
          accessible
          accessibilityRole="text"
          accessibilityLabel={String(
            t('preauth.auth.registerSelectionSummary', {
              language: selectedLanguageName,
              mode: selectedModeName,
            })
          )}
        >
          <Text style={[styles.selectionLabel, { color: theme.mutedText }]}>
            {String(t('preauth.auth.selectedLanguage'))}
          </Text>
          <Text style={[styles.selectionValue, { color: theme.text }]}>
            {selectedLanguageName}
          </Text>
          <Text style={[styles.selectionLabel, { color: theme.mutedText }]}>
            {String(t('preauth.auth.selectedMode'))}
          </Text>
          <Text style={[styles.selectionValue, { color: theme.text }]}>
            {selectedModeName}
          </Text>
        </View>

        <View style={styles.form}>
          <Text
            style={[styles.label, { color: theme.mutedText, fontSize: theme.labelTextSize }]}
            accessibilityRole="text"
            accessibilityLabel={String(t('preauth.auth.labels.fullName'))}
            accessibilityHint={String(t('preauth.auth.hints.fullNameLabel'))}
          >
            {String(t('preauth.auth.labels.fullName'))}
          </Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.inputBackground,
                borderColor: theme.border,
                color: theme.text,
                fontSize: theme.inputTextSize,
              },
            ]}
            value={fullName}
            onChangeText={setFullName}
            placeholder={String(t('preauth.auth.placeholders.fullName'))}
            placeholderTextColor={theme.mutedText}
            accessibilityRole="text"
            accessibilityLabel={String(t('preauth.auth.labels.fullName'))}
            accessibilityHint={String(t('preauth.auth.hints.fullNameInput'))}
          />

          <Text
            style={[styles.label, { color: theme.mutedText, fontSize: theme.labelTextSize }]}
            accessibilityRole="text"
            accessibilityLabel={String(t('preauth.auth.labels.email'))}
            accessibilityHint={String(t('preauth.auth.hints.emailLabel'))}
          >
            {String(t('preauth.auth.labels.email'))}
          </Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.inputBackground,
                borderColor: theme.border,
                color: theme.text,
                fontSize: theme.inputTextSize,
              },
            ]}
            value={email}
            onChangeText={setEmail}
            placeholder={String(t('preauth.auth.placeholders.email'))}
            placeholderTextColor={theme.mutedText}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityRole="text"
            accessibilityLabel={String(t('preauth.auth.labels.email'))}
            accessibilityHint={String(t('preauth.auth.hints.emailInput'))}
          />

          <Text
            style={[styles.label, { color: theme.mutedText, fontSize: theme.labelTextSize }]}
            accessibilityRole="text"
            accessibilityLabel={String(t('preauth.auth.labels.password'))}
            accessibilityHint={String(t('preauth.auth.hints.passwordLabel'))}
          >
            {String(t('preauth.auth.labels.password'))}
          </Text>
          <View
            style={[
              styles.passwordField,
              {
                backgroundColor: theme.inputBackground,
                borderColor: theme.border,
              },
            ]}
          >
            <RecordingSafePasswordInput
              style={[
                styles.passwordInput,
                {
                  color: theme.text,
                  fontSize: theme.inputTextSize,
                },
              ]}
              value={password}
              onChangeText={setPassword}
              placeholder={String(t('preauth.auth.placeholders.password'))}
              placeholderTextColor={theme.mutedText}
              revealed={passwordVisible}
              accessibilityRole="text"
              accessibilityLabel={String(t('preauth.auth.labels.password'))}
              accessibilityHint={String(t('preauth.auth.hints.passwordInput'))}
            />
            <TouchableOpacity
              style={styles.visibilityButton}
              onPress={() => setPasswordVisible((current) => !current)}
              accessibilityRole="button"
              accessibilityLabel={String(
                t(passwordVisible ? 'accessibility.passwordHide' : 'accessibility.passwordShow')
              )}
              accessibilityHint={String(t('accessibility.doubleTapActivate'))}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <FontAwesome5
                name={passwordVisible ? 'eye-slash' : 'eye'}
                size={18}
                color={theme.accent}
              />
            </TouchableOpacity>
          </View>

          <Text
            style={[styles.label, { color: theme.mutedText, fontSize: theme.labelTextSize }]}
            accessibilityRole="text"
            accessibilityLabel={String(t('preauth.auth.labels.confirmPassword'))}
            accessibilityHint={String(t('preauth.auth.hints.confirmPasswordLabel'))}
          >
            {String(t('preauth.auth.labels.confirmPassword'))}
          </Text>
          <View
            style={[
              styles.passwordField,
              {
                backgroundColor: theme.inputBackground,
                borderColor: theme.border,
              },
            ]}
          >
            <RecordingSafePasswordInput
              style={[
                styles.passwordInput,
                {
                  color: theme.text,
                  fontSize: theme.inputTextSize,
                },
              ]}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder={String(t('preauth.auth.placeholders.confirmPassword'))}
              placeholderTextColor={theme.mutedText}
              revealed={confirmPasswordVisible}
              returnKeyType="go"
              onSubmitEditing={() => {
                if (!loading) {
                  void submit();
                }
              }}
              accessibilityRole="text"
              accessibilityLabel={String(t('preauth.auth.labels.confirmPassword'))}
              accessibilityHint={String(t('preauth.auth.hints.confirmPasswordInput'))}
            />
            <TouchableOpacity
              style={styles.visibilityButton}
              onPress={() => setConfirmPasswordVisible((current) => !current)}
              accessibilityRole="button"
              accessibilityLabel={String(
                t(
                  confirmPasswordVisible
                    ? 'preauth.auth.accessibility.confirmPasswordHide'
                    : 'preauth.auth.accessibility.confirmPasswordShow'
                )
              )}
              accessibilityHint={String(t('accessibility.doubleTapActivate'))}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <FontAwesome5
                name={confirmPasswordVisible ? 'eye-slash' : 'eye'}
                size={18}
                color={theme.accent}
              />
            </TouchableOpacity>
          </View>

          <AccessibleActionButton
            label={String(
              loading
                ? t('preauth.auth.actions.creatingAccount')
                : t('preauth.auth.actions.createAccount')
            )}
            hint={String(t('preauth.auth.actionHints.createAccount'))}
            icon="user-plus"
            theme={theme}
            disabled={loading}
            onPress={() => void submit()}
          />

          <SocialAuthButtons
            dividerLabel={socialCopy.divider}
            googleLabel={socialCopy.google}
            googleHint={socialCopy.googleHint}
            appleLabel={socialCopy.apple}
            appleHint={socialCopy.appleHint}
            theme={theme}
            disabled={loading}
            onPressGoogle={() => void handleSocialAuth('google')}
            onPressApple={() => void handleSocialAuth('apple')}
          />

          <TouchableOpacity
            style={styles.secondary}
            onPress={() => {
              setPreferredAuthScreen('login');
              router.push('/preauth/login' as any);
            }}
            accessibilityRole="button"
            accessibilityLabel={String(t('preauth.auth.actions.goToLogin'))}
            accessibilityHint={String(t('preauth.auth.actionHints.goToLogin'))}
          >
            <Text
              style={[styles.secondaryText, { color: theme.accent }]}
              accessibilityRole="text"
              accessibilityLabel={String(t('preauth.auth.actions.goToLogin'))}
              accessibilityHint={String(t('preauth.auth.actionHints.goToLogin'))}
            >
              {String(t('preauth.auth.actions.goToLogin'))}
            </Text>
          </TouchableOpacity>
        </View>
      </PreAuthScaffold>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  selectionSummary: {
    borderRadius: 16,
    borderWidth: 1.5,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
    gap: 2,
  },
  selectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  selectionValue: {
    fontSize: 16,
    fontWeight: '800',
    marginBottom: 4,
  },
  form: {
    gap: 6,
  },
  label: {
    fontWeight: '800',
    marginTop: 6,
  },
  input: {
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  passwordField: {
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingLeft: 14,
    paddingRight: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  passwordInput: {
    flex: 1,
    minHeight: 50,
    paddingVertical: 10,
  },
  visibilityButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    minHeight: STANDARD_ICON_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  secondary: {
    minHeight: STANDARD_BUTTON_HEIGHT - 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  secondaryText: {
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
});
