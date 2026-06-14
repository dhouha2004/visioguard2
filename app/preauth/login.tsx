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
import {
  preparePostLoginRoute,
} from '@/utils/postLoginFlow';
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

export default function PreAuthLoginScreen() {
  const { t, speak } = useLanguage();
  const login = useAuthStore((state) => state.login);
  const applyTokenResponse = useAuthStore((state) => state.applyTokenResponse);
  const setSessionBootstrapping = useAuthStore((state) => state.setSessionBootstrapping);
  const languageSelectionComplete = useSettingsStore(
    (state) => state.languageSelectionComplete
  );
  const settings = useSettingsStore((state) => state.settings);
  const registrationDraft = useSettingsStore((state) => state.registrationDraft);
  const setPreferredAuthScreen = useSettingsStore((state) => state.setPreferredAuthScreen);
  const setRegistrationDraftMode = useSettingsStore((state) => state.setRegistrationDraftMode);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const themeMode = registrationDraft.mode ?? settings.mode;
  const activeLanguage = settings.language;
  const theme = useMemo(() => getPreAuthModeTheme(themeMode), [themeMode]);
  const socialCopy = useMemo(
    () =>
      ({
        en: {
          divider: 'or',
          forgotPassword: 'Forgot password?',
          google: 'Continue with Google',
          apple: 'Continue with iCloud',
          forgotHint: 'Opens the password reset flow.',
          googleHint: 'Signs in or creates your account with Google.',
          appleHint: 'Signs in or creates your account with iCloud.',
          verifying: 'Verifying profile... loading your interface.',
          unavailableTitle: 'Sign-in unavailable',
          googleUnavailable: 'Google sign-in is not enabled on this server yet.',
          appleUnavailable: 'iCloud sign-in is not enabled on this server yet.',
        },
        fr: {
          divider: 'ou',
          forgotPassword: 'Mot de passe oublie ?',
          google: 'Continuer avec Google',
          apple: 'Continuer avec iCloud',
          forgotHint: 'Ouvre la reinitialisation du mot de passe.',
          googleHint: 'Connecte ou cree votre compte avec Google.',
          appleHint: 'Connecte ou cree votre compte avec iCloud.',
          verifying: 'Verification du profil... chargement de votre interface.',
          unavailableTitle: 'Connexion indisponible',
          googleUnavailable: 'La connexion Google n’est pas encore active sur ce serveur.',
          appleUnavailable: 'La connexion iCloud n’est pas encore active sur ce serveur.',
        },
        ar: {
          divider: 'أو',
          forgotPassword: 'نسيت كلمة المرور؟',
          google: 'المتابعة بحساب Google',
          apple: 'المتابعة بحساب iCloud',
          forgotHint: 'يفتح مسار إعادة تعيين كلمة المرور.',
          googleHint: 'يسجل الدخول أو ينشئ الحساب بحساب Google.',
          appleHint: 'يسجل الدخول أو ينشئ الحساب بحساب iCloud.',
          verifying: 'جار التحقق من الملف الشخصي وتحميل الواجهة.',
        },
      })[activeLanguage],
    [activeLanguage]
  );

  useEffect(() => {
    if (!languageSelectionComplete) {
      router.replace('/preauth/language' as any);
    }
  }, [languageSelectionComplete]);

  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      stopSpeaking();
      void speak('preauth.auth.loginVoiceIntro', { lang: activeLanguage });
    });

    return () => cancelAnimationFrame(frameId);
  }, [activeLanguage, speak]);

  const submit = async () => {
    if (!email.trim() || !password) {
      const title = String(t('preauth.auth.alerts.missingTitle'));
      const message = String(t('preauth.auth.alerts.missingLogin'));
      Alert.alert(title, message);
      void speak(message, { lang: activeLanguage });
      return;
    }

    setSessionBootstrapping(true);
    setLoading(true);
    try {
      await login(email.trim().toLowerCase(), password);
      void speak(socialCopy.verifying, { lang: activeLanguage });
      const user = await api.get<UserProfileResponse>('/users/me');
      const { accountMode, profileLanguage } = await finalizeAuthenticatedProfile(
        user,
        themeMode
      );
      await hapticFeedback('success');
      void speak('preauth.auth.welcome', {
        lang: profileLanguage,
        name: user.full_name,
      });

      const nextRoute = await preparePostLoginRoute(user, accountMode);
      router.replace(nextRoute as any);
    } catch (error: any) {
      resetClientSession();
      const message = error?.message || String(t('preauth.auth.alerts.unableSignIn'));
      await hapticFeedback('error');
      Alert.alert(String(t('preauth.auth.alerts.loginFailed')), message);
      void speak(message, { lang: activeLanguage });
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
        language: activeLanguage,
        mode: themeMode,
      });
      applyTokenResponse(tokens);
      void speak(socialCopy.verifying, { lang: activeLanguage });
      const user = await api.get<UserProfileResponse>('/users/me');
      const { accountMode, profileLanguage } = await finalizeAuthenticatedProfile(user, themeMode);
      await hapticFeedback('success');
      void speak('preauth.auth.welcome', {
        lang: profileLanguage,
        name: user.full_name,
      });

      const nextRoute = await preparePostLoginRoute(user, accountMode);
      router.replace(nextRoute as any);
    } catch (error: any) {
      resetClientSession();
      const message = error?.message || String(t('preauth.auth.alerts.unableSignIn'));
      await hapticFeedback('error');
      Alert.alert(String(t('preauth.auth.alerts.loginFailed')), message);
      void speak(message, { lang: activeLanguage });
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
        title={String(t('auth.signIn'))}
        subtitle={String(
          t('preauth.auth.loginSubtitle', {
            language: activeLanguage.toUpperCase(),
          })
        )}
        theme={theme}
        titleAccessibilityHint={String(t('preauth.common.titleHint'))}
        subtitleAccessibilityHint={String(t('preauth.common.subtitleHint'))}
      >
        <View style={styles.form}>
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
              returnKeyType="go"
              onSubmitEditing={() => {
                if (!loading) {
                  void submit();
                }
              }}
              accessibilityRole="text"
              accessibilityLabel={String(t('preauth.auth.labels.password'))}
              accessibilityHint={String(t('preauth.auth.hints.loginPasswordInput'))}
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

          <TouchableOpacity
            style={styles.inlineSecondary}
            onPress={() => router.push('/auth/forgot-password' as any)}
            accessibilityRole="button"
            accessibilityLabel={socialCopy.forgotPassword}
            accessibilityHint={socialCopy.forgotHint}
          >
            <Text style={[styles.inlineSecondaryText, { color: theme.accent }]}>
              {socialCopy.forgotPassword}
            </Text>
          </TouchableOpacity>

          <AccessibleActionButton
            label={String(
              loading ? t('preauth.auth.actions.signingIn') : t('preauth.auth.actions.signIn')
            )}
            hint={String(t('preauth.auth.actionHints.signIn'))}
            icon="sign-in-alt"
            theme={theme}
            disabled={loading}
            onPress={() => void submit()}
          />

          <TouchableOpacity
            style={styles.secondary}
            onPress={() => {
              setPreferredAuthScreen('register');
              setRegistrationDraftMode(null);
              router.push('/preauth/mode' as any);
            }}
            accessibilityRole="button"
            accessibilityLabel={String(t('preauth.auth.actions.goToRegister'))}
            accessibilityHint={String(t('preauth.auth.actionHints.goToRegister'))}
          >
            <Text
              style={[styles.secondaryText, { color: theme.accent }]}
              accessibilityRole="text"
              accessibilityLabel={String(t('preauth.auth.actions.goToRegister'))}
              accessibilityHint={String(t('preauth.auth.actionHints.goToRegister'))}
            >
              {String(t('preauth.auth.actions.goToRegister'))}
            </Text>
          </TouchableOpacity>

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
              router.push('/preauth/language' as any);
            }}
            accessibilityRole="button"
            accessibilityLabel={String(t('preauth.auth.actions.changeLanguage'))}
            accessibilityHint={String(t('preauth.auth.actionHints.changeLanguage'))}
          >
            <Text
              style={[styles.secondaryText, { color: theme.mutedText }]}
              accessibilityRole="text"
              accessibilityLabel={String(t('preauth.auth.actions.changeLanguage'))}
              accessibilityHint={String(t('preauth.auth.actionHints.changeLanguage'))}
            >
              {String(t('preauth.auth.actions.changeLanguage'))}
            </Text>
          </TouchableOpacity>

        </View>
      </PreAuthScaffold>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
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
  inlineSecondary: {
    alignSelf: 'flex-end',
    minHeight: 26,
    justifyContent: 'center',
    marginTop: 2,
  },
  inlineSecondaryText: {
    fontSize: 14,
    fontWeight: '800',
    textAlign: 'right',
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
