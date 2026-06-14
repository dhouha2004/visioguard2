import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import { api, isAuthenticationRequiredError } from '@/services/apiClient';
import { getOrCreatePairingCode, speakPairingCode } from '@/services/pairingCode';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { AppLanguage } from '@/stores/settingsStore';
import type { UserProfileResponse } from '@/types/auth';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';
import {
  formatPairingCode,
  normalizePairingCode,
  PAIRING_CODE_PLACEHOLDER,
  spellPairingCode,
} from '@/utils/pairingCode';
import type { PairingStatus } from '@/utils/postLoginFlow';
import { FontAwesome5 } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'react-native-qrcode-svg';
import {
  ActivityIndicator,
  Alert,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

type PairingCodeProfileSectionProps = {
  language: AppLanguage;
};

type IdentityState = {
  code: string | null;
  connectionStatus: string | null;
  assistantName: string | null;
};

type UnlinkResponse = {
  unlinked: boolean;
  count: number;
  pairings: PairingStatus[];
};

const QR_CODE_SIZE = 180;

export function PairingCodeProfileSection({ language }: PairingCodeProfileSectionProps) {
  const { t } = useLanguage();
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const setPairings = useAppStore((state) => state.setPairings);
  const [identity, setIdentity] = useState<IdentityState>({
    code: null,
    connectionStatus: null,
    assistantName: null,
  });
  const [loading, setLoading] = useState(true);
  const [unlinking, setUnlinking] = useState(false);
  const sessionReady =
    authHydrated && isAuthenticated && sessionVerified && Boolean(accessToken);

  const loadIdentity = useCallback(async () => {
    if (!sessionReady) {
      setIdentity({
        code: null,
        connectionStatus: null,
        assistantName: null,
      });
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const profile = await api.get<UserProfileResponse>('/users/me');
      let pairingCode = normalizePairingCode(profile.pairing_code);

      if (!pairingCode) {
        try {
          const pairingIdentity = await getOrCreatePairingCode();
          pairingCode = pairingIdentity.code;
        } catch (error) {
          if (isAuthenticationRequiredError(error)) {
            return;
          }

          console.warn('[pairing] Failed to regenerate pairing code for profile section', error);
        }
      }

      setIdentity({
        code: pairingCode,
        connectionStatus: profile.connection_status ?? null,
        assistantName: profile.assistant_name ?? null,
      });
    } catch (error) {
      if (isAuthenticationRequiredError(error)) {
        return;
      }

      console.error('[pairing] Failed to load pairing identity from profile', error);
      setIdentity({
        code: null,
        connectionStatus: null,
        assistantName: null,
      });
    } finally {
      setLoading(false);
    }
  }, [sessionReady]);

  useEffect(() => {
    void loadIdentity();
  }, [loadIdentity]);

  const speakCode = async () => {
    if (!identity.code) {
      return;
    }

    await hapticFeedback('light');
    await speakPairingCode(identity.code, language);
  };

  const unlink = useCallback(async () => {
    if (!sessionReady) {
      return;
    }

    setUnlinking(true);
    try {
      const response = await api.delete<UnlinkResponse>('/pairing/unlink');
      setPairings(response.pairings ?? []);
      await hapticFeedback('success');
      await loadIdentity();
    } catch (err: any) {
      if (isAuthenticationRequiredError(err)) {
        return;
      }

      console.error('[pairing] Failed to unlink active pairing', err);
      await hapticFeedback('error');
      Alert.alert(
        String(t('common.error')),
        err?.message || String(t('assistantSettings.unlinkFailed'))
      );
    } finally {
      setUnlinking(false);
    }
  }, [loadIdentity, sessionReady, setPairings, t]);

  const confirmUnlink = useCallback(() => {
    Alert.alert(
      String(t('assistantSettings.unlinkConfirmTitle')),
      String(t('assistantSettings.unlinkConfirmMessage')),
      [
        { text: String(t('common.cancel')), style: 'cancel' },
        {
          text: String(t('assistantSettings.unlinkAccount')),
          style: 'destructive',
          onPress: () => void unlink(),
        },
      ]
    );
  }, [t, unlink]);

  const isActive = identity.connectionStatus === 'active';
  const spokenCode = spellPairingCode(identity.code);
  const pairedName = identity.assistantName ?? t('assistantSettings.noPairedUser');

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.iconBox} accessible={false}>
          <FontAwesome5 name="id-card" size={18} color="#000000" />
        </View>
        <View style={styles.headerCopy}>
          <Text style={styles.sectionTitle}>{t('pairing.myPairingCode')}</Text>
          <Text style={styles.sectionSubtitle}>
            {isActive ? t('pairing.activePairing') : t('pairing.waitingForAssistant')}
          </Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color="#A8E2FF" />
          <Text style={styles.loadingText}>{t('common.loading')}</Text>
        </View>
      ) : (
        <>
          <View
            style={[styles.statusBadge, isActive ? styles.statusBadgeActive : styles.statusBadgeIdle]}
            accessible
            accessibilityRole="text"
            accessibilityLabel={String(
              isActive
                ? t('pairing.paired', { name: pairedName })
                : t('pairing.waitingForAssistant')
            )}
          >
            <FontAwesome5
              name={isActive ? 'link' : 'clock'}
              size={14}
              color={isActive ? '#F7FBFF' : '#D9EAFF'}
            />
            <Text style={[styles.statusBadgeText, isActive ? styles.statusBadgeTextActive : null]}>
              {isActive ? t('pairing.paired', { name: pairedName }) : t('pairing.waitingForAssistant')}
            </Text>
          </View>

          {isActive ? <Text style={styles.assistantName}>{pairedName}</Text> : null}

          <Text style={styles.statusLabel}>
            {isActive
              ? t('pairing.codeVisibleWhilePaired', {
                  defaultValue: 'Your code remains available in case you need to reconnect later.',
                })
              : t('pairing.uniqueCodeInstructions')}
          </Text>

          <View
            style={styles.codeBox}
            accessible
            accessibilityRole="text"
            accessibilityLabel={
              identity.code
                ? t('pairing.codeAccessibilityLabel', { code: spokenCode })
                : t('pairing.codeUnavailable')
            }
          >
            <Text
              style={styles.codeText}
              adjustsFontSizeToFit
              minimumFontScale={0.78}
            >
              {identity.code ? formatPairingCode(identity.code) : PAIRING_CODE_PLACEHOLDER}
            </Text>
          </View>

          {identity.code ? (
            <>
              <View style={styles.qrCard} accessible={false}>
                <QRCode
                  value={identity.code}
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

          <TouchableOpacity
            style={[styles.repeatButton, !identity.code && styles.buttonDisabled]}
            onPress={speakCode}
            disabled={!identity.code}
            accessibilityRole="button"
            accessibilityLabel={t('pairing.speakCode')}
            accessibilityHint={t('accessibility.doubleTapActivate')}
            activeOpacity={0.82}
          >
            <FontAwesome5 name="volume-up" size={18} color="#000000" />
            <Text style={styles.repeatText}>{t('pairing.speakCode')}</Text>
          </TouchableOpacity>

          {isActive ? (
            <TouchableOpacity
              style={[styles.unlinkButton, unlinking && styles.buttonDisabled]}
              onPress={confirmUnlink}
              disabled={unlinking}
              accessibilityRole="button"
              accessibilityLabel={t('assistantSettings.unlinkAccessibilityLabel')}
              accessibilityHint={t('accessibility.doubleTapConfirm')}
              activeOpacity={0.82}
            >
              <FontAwesome5 name="unlink" size={16} color="#FCA5A5" />
              <Text style={styles.unlinkText}>
                {unlinking
                  ? String(t('common.loading'))
                  : String(t('assistantSettings.unlinkAccount'))}
              </Text>
            </TouchableOpacity>
          ) : null}
        </>
      )}
    </View>
  );
}

const monospaceFont = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

const styles = StyleSheet.create({
  card: {
    marginTop: 16,
    marginBottom: 8,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: '#A8E2FF',
    backgroundColor: '#000000',
    padding: 16,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 14,
  },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: 8,
    backgroundColor: '#EAF4FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCopy: {
    flex: 1,
  },
  sectionTitle: {
    color: '#FFFFFF',
    fontSize: 19,
    fontWeight: '900',
  },
  sectionSubtitle: {
    color: '#D9EAFF',
    fontSize: 14,
    fontWeight: '800',
    marginTop: 2,
  },
  loadingRow: {
    minHeight: 86,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  statusBadge: {
    minHeight: 42,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    marginBottom: 12,
    alignSelf: 'flex-start',
  },
  statusBadgeActive: {
    backgroundColor: '#0E3858',
    borderColor: '#8FD8FF66',
  },
  statusBadgeIdle: {
    backgroundColor: '#12283A',
    borderColor: '#D3E8FF66',
  },
  statusBadgeText: {
    color: '#D9EAFF',
    fontSize: 13,
    fontWeight: '800',
  },
  statusBadgeTextActive: {
    color: '#F7FBFF',
  },
  assistantName: {
    color: '#D9EAFF',
    fontSize: 22,
    lineHeight: 30,
    fontWeight: '900',
    marginBottom: 10,
  },
  statusLabel: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '700',
    marginBottom: 12,
  },
  codeBox: {
    minHeight: 102,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    marginBottom: 12,
  },
  qrCard: {
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 16,
    marginBottom: 12,
  },
  qrHint: {
    color: '#D9EAFF',
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: -2,
    marginBottom: 12,
  },
  codeText: {
    color: '#FFFFFF',
    fontFamily: monospaceFont,
    fontSize: 44,
    fontWeight: '900',
    letterSpacing: 4,
    textAlign: 'center',
  },
  repeatButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 8,
    backgroundColor: '#EAF4FF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 14,
  },
  repeatText: {
    color: '#03111F',
    fontSize: 17,
    fontWeight: '900',
  },
  unlinkButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: '#FCA5A5',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 14,
    marginTop: 12,
  },
  unlinkText: {
    color: '#FCA5A5',
    fontSize: 17,
    fontWeight: '900',
  },
  buttonDisabled: {
    opacity: 0.5,
  },
});
