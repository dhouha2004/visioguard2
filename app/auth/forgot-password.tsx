import { PreAuthScaffold } from '@/components/preauth/PreAuthScaffold';
import { getPreAuthModeTheme } from '@/components/preauth/modeTheme';
import { RecordingSafePasswordInput } from '@/components/preauth/RecordingSafePasswordInput';
import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { useSettingsStore } from '@/stores/settingsStore';
import type {
  ForgotPasswordRequest,
  ForgotPasswordResponse,
  ResetPasswordRequest,
  ResetPasswordResponse,
  VerifyPasswordResetCodeRequest,
  VerifyPasswordResetCodeResponse,
} from '@/types/auth';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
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

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_REGEX = /^\d{4,8}$/;

type ForgotPasswordStep = 'request' | 'verify' | 'reset' | 'done';

export default function ForgotPasswordScreen() {
  const { speak } = useLanguage();
  const selectedMode = useSettingsStore((state) => state.registrationDraft.mode ?? state.settings.mode);
  const selectedLanguage = useSettingsStore((state) => state.settings.language);
  const theme = useMemo(() => getPreAuthModeTheme(selectedMode), [selectedMode]);

  const [step, setStep] = useState<ForgotPasswordStep>('request');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [resetToken, setResetToken] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);

  const copy = useMemo(
    () =>
      ({
        en: {
          title: 'Forgot password',
          subtitles: {
            request: 'Enter your email address and we will send you a verification code.',
            verify: 'Enter the verification code from your email to continue.',
            reset: 'Choose a new password for your account.',
            done: 'Your password has been updated successfully.',
          },
          labels: {
            email: 'Email address',
            code: 'Verification code',
            newPassword: 'New password',
            confirmPassword: 'Confirm new password',
          },
          actions: {
            sendCode: 'Send code',
            verifyCode: 'Verify code',
            resetPassword: 'Reset password',
            resendCode: 'Send another code',
            backToLogin: 'Back to sign in',
          },
          messages: {
            invalidEmail: 'Enter a valid email address.',
            invalidCode: 'Enter the 6-digit verification code from your email.',
            missingPassword: 'Enter and confirm your new password.',
            passwordMismatch: 'The new password and confirmation must match.',
            codeSent: 'If that account exists, a verification code has been sent.',
            codeVerified: 'Code verified. You can now create a new password.',
            passwordReset: 'Password updated successfully. You can now sign in.',
          },
        },
        fr: {
          title: 'Mot de passe oublié',
          subtitles: {
            request: 'Entrez votre adresse email et nous vous enverrons un code de vérification.',
            verify: 'Entrez le code reçu par email pour continuer.',
            reset: 'Choisissez un nouveau mot de passe pour votre compte.',
            done: 'Votre mot de passe a été mis à jour avec succès.',
          },
          labels: {
            email: 'Adresse email',
            code: 'Code de vérification',
            newPassword: 'Nouveau mot de passe',
            confirmPassword: 'Confirmer le nouveau mot de passe',
          },
          actions: {
            sendCode: 'Envoyer le code',
            verifyCode: 'Vérifier le code',
            resetPassword: 'Réinitialiser le mot de passe',
            resendCode: 'Renvoyer un code',
            backToLogin: 'Retour à la connexion',
          },
          messages: {
            invalidEmail: 'Entrez une adresse email valide.',
            invalidCode: 'Entrez le code de vérification à 6 chiffres reçu par email.',
            missingPassword: 'Entrez et confirmez votre nouveau mot de passe.',
            passwordMismatch: 'Le nouveau mot de passe et sa confirmation doivent correspondre.',
            codeSent: 'Si ce compte existe, un code de vérification a été envoyé.',
            codeVerified: 'Code vérifié. Vous pouvez maintenant créer un nouveau mot de passe.',
            passwordReset: 'Mot de passe mis à jour. Vous pouvez maintenant vous connecter.',
          },
        },
        ar: {
          title: 'نسيت كلمة المرور',
          subtitles: {
            request: 'أدخل بريدك الإلكتروني وسنرسل لك رمز تحقق.',
            verify: 'أدخل رمز التحقق الذي وصلك عبر البريد الإلكتروني للمتابعة.',
            reset: 'اختر كلمة مرور جديدة لحسابك.',
            done: 'تم تحديث كلمة المرور بنجاح.',
          },
          labels: {
            email: 'البريد الإلكتروني',
            code: 'رمز التحقق',
            newPassword: 'كلمة المرور الجديدة',
            confirmPassword: 'تأكيد كلمة المرور الجديدة',
          },
          actions: {
            sendCode: 'إرسال الرمز',
            verifyCode: 'التحقق من الرمز',
            resetPassword: 'إعادة تعيين كلمة المرور',
            resendCode: 'إرسال رمز جديد',
            backToLogin: 'العودة إلى تسجيل الدخول',
          },
          messages: {
            invalidEmail: 'أدخل بريداً إلكترونياً صالحاً.',
            invalidCode: 'أدخل رمز التحقق المكوّن من 6 أرقام الذي وصلك بالبريد الإلكتروني.',
            missingPassword: 'أدخل كلمة المرور الجديدة وأكدها.',
            passwordMismatch: 'يجب أن تتطابق كلمة المرور الجديدة مع التأكيد.',
            codeSent: 'إذا كان الحساب موجوداً، فقد تم إرسال رمز تحقق.',
            codeVerified: 'تم التحقق من الرمز. يمكنك الآن إنشاء كلمة مرور جديدة.',
            passwordReset: 'تم تحديث كلمة المرور. يمكنك الآن تسجيل الدخول.',
          },
        },
      })[selectedLanguage],
    [selectedLanguage]
  );

  const speakAndAlert = async (message: string) => {
    await speak(message, { lang: selectedLanguage });
    Alert.alert(copy.title, message);
  };

  const submitEmail = async () => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      await hapticFeedback('warning');
      await speakAndAlert(copy.messages.invalidEmail);
      return;
    }

    setLoading(true);
    try {
      const payload: ForgotPasswordRequest = { email: normalizedEmail };
      const response = await api.post<ForgotPasswordResponse>('/auth/forgot-password', payload);
      const message = response.detail || copy.messages.codeSent;
      setEmail(normalizedEmail);
      setStatusMessage(message);
      setStep('verify');
      await hapticFeedback('success');
      await speak(message, { lang: selectedLanguage });
    } catch (error) {
      await hapticFeedback('error');
      const message = error instanceof Error ? error.message : copy.messages.invalidEmail;
      await speakAndAlert(message);
    } finally {
      setLoading(false);
    }
  };

  const submitCode = async () => {
    if (!CODE_REGEX.test(code.trim())) {
      await hapticFeedback('warning');
      await speakAndAlert(copy.messages.invalidCode);
      return;
    }

    setLoading(true);
    try {
      const payload: VerifyPasswordResetCodeRequest = {
        email: email.trim().toLowerCase(),
        code: code.trim(),
      };
      const response = await api.post<VerifyPasswordResetCodeResponse>(
        '/auth/forgot-password/verify',
        payload
      );
      setResetToken(response.reset_token);
      setStatusMessage(response.detail || copy.messages.codeVerified);
      setStep('reset');
      await hapticFeedback('success');
      await speak(response.detail || copy.messages.codeVerified, { lang: selectedLanguage });
    } catch (error) {
      await hapticFeedback('error');
      const message = error instanceof Error ? error.message : copy.messages.invalidCode;
      await speakAndAlert(message);
    } finally {
      setLoading(false);
    }
  };

  const submitPasswordReset = async () => {
    if (!newPassword || !confirmPassword) {
      await hapticFeedback('warning');
      await speakAndAlert(copy.messages.missingPassword);
      return;
    }

    if (newPassword !== confirmPassword) {
      await hapticFeedback('warning');
      await speakAndAlert(copy.messages.passwordMismatch);
      return;
    }

    setLoading(true);
    try {
      const payload: ResetPasswordRequest = {
        reset_token: resetToken,
        password: newPassword,
      };
      const response = await api.post<ResetPasswordResponse>('/auth/forgot-password/reset', payload);
      const message = response.detail || copy.messages.passwordReset;
      setStatusMessage(message);
      setStep('done');
      await hapticFeedback('success');
      await speak(message, { lang: selectedLanguage });
    } catch (error) {
      await hapticFeedback('error');
      const message = error instanceof Error ? error.message : copy.messages.missingPassword;
      await speakAndAlert(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <PreAuthScaffold
        title={copy.title}
        subtitle={copy.subtitles[step]}
        theme={theme}
        titleAccessibilityHint={copy.title}
        subtitleAccessibilityHint={copy.subtitles[step]}
        onBack={() => router.back()}
        backAccessibilityLabel={copy.actions.backToLogin}
      >
        <View style={styles.form}>
          <Text style={[styles.label, { color: theme.mutedText }]}>{copy.labels.email}</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.inputBackground,
                borderColor: theme.border,
                color: theme.text,
              },
            ]}
            value={email}
            onChangeText={setEmail}
            editable={step === 'request' && !loading}
            placeholder="email@example.com"
            placeholderTextColor={theme.mutedText}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={copy.labels.email}
          />

          {step === 'verify' || step === 'reset' ? (
            <>
              <Text style={[styles.label, { color: theme.mutedText }]}>{copy.labels.code}</Text>
              <TextInput
                style={[
                  styles.input,
                  {
                    backgroundColor: theme.inputBackground,
                    borderColor: theme.border,
                    color: theme.text,
                  },
                ]}
                value={code}
                onChangeText={setCode}
                editable={step === 'verify' && !loading}
                placeholder="123456"
                placeholderTextColor={theme.mutedText}
                keyboardType="number-pad"
                maxLength={6}
                accessibilityLabel={copy.labels.code}
              />
            </>
          ) : null}

          {step === 'reset' ? (
            <>
              <Text style={[styles.label, { color: theme.mutedText }]}>{copy.labels.newPassword}</Text>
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
                  style={[styles.passwordInput, { color: theme.text }]}
                  value={newPassword}
                  onChangeText={setNewPassword}
                  editable={step === 'reset' && !loading}
                  placeholder={copy.labels.newPassword}
                  placeholderTextColor={theme.mutedText}
                  revealed={passwordVisible}
                  accessibilityLabel={copy.labels.newPassword}
                />
                <TouchableOpacity
                  style={styles.visibilityButton}
                  onPress={() => setPasswordVisible((current) => !current)}
                  accessibilityRole="button"
                  accessibilityLabel={passwordVisible ? 'Hide password' : 'Show password'}
                >
                  <FontAwesome5
                    name={passwordVisible ? 'eye-slash' : 'eye'}
                    size={18}
                    color={theme.accent}
                  />
                </TouchableOpacity>
              </View>

              <Text style={[styles.label, { color: theme.mutedText }]}>
                {copy.labels.confirmPassword}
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
                  style={[styles.passwordInput, { color: theme.text }]}
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  editable={step === 'reset' && !loading}
                  placeholder={copy.labels.confirmPassword}
                  placeholderTextColor={theme.mutedText}
                  revealed={confirmPasswordVisible}
                  accessibilityLabel={copy.labels.confirmPassword}
                />
                <TouchableOpacity
                  style={styles.visibilityButton}
                  onPress={() => setConfirmPasswordVisible((current) => !current)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    confirmPasswordVisible ? 'Hide password confirmation' : 'Show password confirmation'
                  }
                >
                  <FontAwesome5
                    name={confirmPasswordVisible ? 'eye-slash' : 'eye'}
                    size={18}
                    color={theme.accent}
                  />
                </TouchableOpacity>
              </View>
            </>
          ) : null}

          {statusMessage ? (
            <View
              style={[
                styles.statusCard,
                {
                  backgroundColor: theme.panel,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text style={[styles.statusText, { color: theme.text }]}>{statusMessage}</Text>
            </View>
          ) : null}

          {step === 'request' ? (
            <TouchableOpacity
              style={[styles.button, { backgroundColor: theme.accent }, loading && styles.buttonDisabled]}
              onPress={() => void submitEmail()}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={copy.actions.sendCode}
            >
              <Text style={styles.buttonText}>{copy.actions.sendCode}</Text>
            </TouchableOpacity>
          ) : null}

          {step === 'verify' ? (
            <>
              <TouchableOpacity
                style={[
                  styles.button,
                  { backgroundColor: theme.accent },
                  loading && styles.buttonDisabled,
                ]}
                onPress={() => void submitCode()}
                disabled={loading}
                accessibilityRole="button"
                accessibilityLabel={copy.actions.verifyCode}
              >
                <Text style={styles.buttonText}>{copy.actions.verifyCode}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.secondary}
                onPress={() => {
                  setCode('');
                  setStep('request');
                }}
                accessibilityRole="button"
                accessibilityLabel={copy.actions.resendCode}
              >
                <Text style={[styles.secondaryText, { color: theme.accent }]}>
                  {copy.actions.resendCode}
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {step === 'reset' ? (
            <TouchableOpacity
              style={[styles.button, { backgroundColor: theme.accent }, loading && styles.buttonDisabled]}
              onPress={() => void submitPasswordReset()}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={copy.actions.resetPassword}
            >
              <Text style={styles.buttonText}>{copy.actions.resetPassword}</Text>
            </TouchableOpacity>
          ) : null}

          {step === 'done' ? (
            <TouchableOpacity
              style={[styles.button, { backgroundColor: theme.accent }]}
              onPress={() => router.replace('/preauth/login' as any)}
              accessibilityRole="button"
              accessibilityLabel={copy.actions.backToLogin}
            >
              <Text style={styles.buttonText}>{copy.actions.backToLogin}</Text>
            </TouchableOpacity>
          ) : null}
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
    fontSize: 13,
    fontWeight: '800',
    marginTop: 4,
  },
  input: {
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
  },
  passwordField: {
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingLeft: 14,
    paddingRight: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  passwordInput: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 10,
    fontSize: 15,
  },
  visibilityButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    minHeight: STANDARD_ICON_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  statusCard: {
    borderRadius: 14,
    borderWidth: 1.5,
    padding: 10,
    marginTop: 4,
  },
  statusText: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  button: {
    borderRadius: 14,
    minHeight: STANDARD_BUTTON_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
    paddingHorizontal: 14,
  },
  buttonDisabled: {
    opacity: 0.65,
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  secondary: {
    minHeight: STANDARD_BUTTON_HEIGHT - 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
});
