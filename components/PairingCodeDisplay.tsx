import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import { isAuthenticationRequiredError } from '@/services/apiClient';
import { getOrCreatePairingCode, speakPairingCode } from '@/services/pairingCode';
import { useAuthStore } from '@/stores/authStore';
import type { AppMode } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';
import {
  formatPairingCode,
  PAIRING_CODE_PLACEHOLDER,
  spellPairingCode,
} from '@/utils/pairingCode';
import { FontAwesome5 } from '@expo/vector-icons';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'react-native-qrcode-svg';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  findNodeHandle,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

type PairingCodeDisplayProps = {
  mode: AppMode;
  language: 'fr' | 'en' | 'ar';
  onContinue?: () => void | Promise<void>;
};

const QR_CODE_SIZE = 180;

export function PairingCodeDisplay({ mode, language, onContinue }: PairingCodeDisplayProps) {
  const { t } = useLanguage();
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const [code, setCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<View>(null);
  const continueButtonRef = useRef<View>(null);
  const announcedCodeRef = useRef<string | null>(null);
  const isLowVision = mode === 'low_vision';
  const sessionReady =
    authHydrated && isAuthenticated && sessionVerified && Boolean(accessToken);
  const continueLabel = String(
    t('pairing.continueAfterCode', { defaultValue: 'Continue' })
  );
  const continueHint = String(
    t('accessibility.doubleTapConfirm', {
      defaultValue: 'Double tap to confirm.',
    })
  );
  const continueAnnouncement = `${continueLabel}. ${continueHint}`;

  const loadCode = useCallback(async () => {
    if (!sessionReady) {
      setLoading(false);
      setError(null);
      setCode(null);
      return;
    }

    setLoading(true);
    setError(null);
    setCode(null);
    try {
      const result = await getOrCreatePairingCode();
      setCode(result.code);
    } catch (err: any) {
      if (isAuthenticationRequiredError(err)) {
        return;
      }

      console.error('[pairing] Failed to fetch pairing code', err);
      const message = err?.message || t('pairing.codeUnavailable');
      setError(message);
      Alert.alert(t('common.error'), message);
    } finally {
      setLoading(false);
    }
  }, [sessionReady, t]);

  useEffect(() => {
    void loadCode();
  }, [loadCode]);

  const announceContinueButton = useCallback(() => {
    AccessibilityInfo.announceForAccessibility(continueAnnouncement);
  }, [continueAnnouncement]);

  const focusContinueButton = useCallback(() => {
    if (Platform.OS === 'web') {
      announceContinueButton();
      return;
    }

    const node = findNodeHandle(continueButtonRef.current);
    if (node) {
      AccessibilityInfo.setAccessibilityFocus(node);
      announceContinueButton();
    }
  }, [announceContinueButton]);

  useEffect(() => {
    if (!code || announcedCodeRef.current === code) {
      return;
    }

    let cancelled = false;
    let continueFocusTimer: ReturnType<typeof setTimeout> | null = null;
    announcedCodeRef.current = code;
    const focusTimer = setTimeout(() => {
      if (cancelled) {
        return;
      }

      if (Platform.OS === 'web') {
        return;
      }

      const node = findNodeHandle(codeRef.current);
      if (node) {
        AccessibilityInfo.setAccessibilityFocus(node);
      }
    }, 250);

    const announceCode = async () => {
      await speakPairingCode(code, language);
      if (cancelled) {
        return;
      }

      continueFocusTimer = setTimeout(() => {
        if (!cancelled) {
          focusContinueButton();
        }
      }, 250);
    };

    void announceCode();

    return () => {
      cancelled = true;
      clearTimeout(focusTimer);
      if (continueFocusTimer) {
        clearTimeout(continueFocusTimer);
      }
    };
  }, [code, focusContinueButton, language]);

  const canContinue = Boolean(code) && !loading;

  const speakCode = useCallback(async () => {
    if (!code) {
      return;
    }

    await hapticFeedback('light');
    await speakPairingCode(code, language);
  }, [code, language]);

  return (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.container}>
        <View style={styles.header}>
          <View style={styles.iconRing}>
            <FontAwesome5
              name={isLowVision ? 'low-vision' : 'hands-helping'}
              size={30}
              color="#FFFFFF"
            />
          </View>
          <Text style={styles.title}>{t('pairing.myPairingCode')}</Text>
          <Text style={styles.subtitle}>{t('pairing.uniqueCodeInstructions')}</Text>
        </View>

        <View
          ref={codeRef}
          style={styles.codePanel}
          accessible
          accessibilityRole="text"
          accessibilityLabel={
            code
              ? t('pairing.codeAccessibilityLabel', { code: spellPairingCode(code) })
              : t('common.loading')
          }
        >
          {loading ? (
            <ActivityIndicator size="large" color="#FFFFFF" />
          ) : (
            <Text
              style={styles.codeText}
              adjustsFontSizeToFit
              minimumFontScale={0.42}
            >
              {code ? formatPairingCode(code) : PAIRING_CODE_PLACEHOLDER}
            </Text>
          )}
        </View>

        {code ? (
          <>
            <View style={styles.qrCard}>
              <QRCode
                value={code}
                size={QR_CODE_SIZE}
                backgroundColor="#FFFFFF"
                color="#03111F"
                quietZone={12}
              />
            </View>
            <Text style={styles.qrHint}>
              {t('pairing.assistantScanHint', {
                defaultValue:
                  'Your assistant can scan this QR code or enter the 6-digit code manually.',
              })}
            </Text>
          </>
        ) : null}

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <TouchableOpacity
          style={[styles.speakButton, !code && styles.buttonDisabled]}
          onPress={speakCode}
          disabled={!code}
          accessibilityRole="button"
          accessibilityLabel={t('pairing.speakCode')}
          accessibilityHint={t('accessibility.doubleTapActivate')}
        >
          <FontAwesome5 name="volume-up" size={18} color="#03111F" />
          <Text style={styles.speakButtonText}>{t('pairing.speakCode')}</Text>
        </TouchableOpacity>

        {onContinue ? (
          <TouchableOpacity
            ref={continueButtonRef}
            style={[styles.continueButton, !canContinue && styles.buttonDisabled]}
            onPress={onContinue}
            disabled={!canContinue}
            onFocus={announceContinueButton}
            accessibilityRole="button"
            accessibilityLabel={continueLabel}
            accessibilityHint={canContinue ? continueHint : t('common.loading')}
          >
            <Text style={styles.continueButtonText}>{continueLabel}</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    flexGrow: 1,
  },
  container: {
    flexGrow: 1,
    paddingHorizontal: 22,
    paddingTop: 34,
    paddingBottom: 26,
  },
  header: {
    alignItems: 'center',
    marginBottom: 28,
  },
  iconRing: {
    width: 74,
    height: 74,
    borderRadius: 37,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0EA5E9',
    marginBottom: 18,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 32,
    fontWeight: '900',
    textAlign: 'center',
    marginBottom: 12,
  },
  subtitle: {
    color: '#D7E4EA',
    fontSize: 17,
    lineHeight: 25,
    textAlign: 'center',
  },
  codePanel: {
    minHeight: 180,
    borderRadius: 20,
    borderWidth: 3,
    borderColor: '#FFFFFF',
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
    paddingHorizontal: 14,
  },
  codeText: {
    color: '#FFFFFF',
    fontSize: 52,
    fontWeight: '900',
    letterSpacing: 4,
    textAlign: 'center',
  },
  qrCard: {
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 16,
    marginBottom: 18,
  },
  qrHint: {
    color: '#D7E4EA',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    marginTop: -6,
    marginBottom: 18,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'center',
    marginBottom: 16,
  },
  speakButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    backgroundColor: '#EAF4FF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginBottom: 14,
  },
  speakButtonText: {
    color: '#03111F',
    fontSize: 17,
    fontWeight: '900',
  },
  continueButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    backgroundColor: '#8FD8FF',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 'auto',
  },
  continueButtonText: {
    color: '#03111F',
    fontSize: 18,
    fontWeight: '900',
  },
  buttonDisabled: {
    opacity: 0.5,
  },
});
