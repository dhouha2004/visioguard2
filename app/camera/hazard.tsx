import { hapticFeedback, hapticVibrate, speak } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { triggerEmergency } from '@/services/emergencyService';
import { useSettingsStore } from '@/stores/settingsStore';
import { getHomeRouteForMode } from '@/utils/appRoutes';
import { FontAwesome5 } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from '@/i18n/LanguageContext';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * BF6: Risk detection & emergency alerts.
 * Detects fire/smoke, auto-sends emergency email + GPS to trusted contacts.
 */
export default function HazardScreen() {
  const { t } = useTranslation();
  const { imageUri } = useLocalSearchParams<{ imageUri?: string }>();
  const language = useSettingsStore((s) => s.settings.language);
  const mode = useSettingsStore((s) => s.settings.mode);
  const homeRoute = getHomeRouteForMode(mode);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{
    hazards: any[];
    severity: string;
    advice_text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alertSent, setAlertSent] = useState(false);

  const sendEmergencyAlert = useCallback(async () => {
    try {
      await triggerEmergency({
        alertType: 'hazard',
        message: 'Hazard detected: fire or smoke',
        triggerSource: 'hazard',
        navigate: false,
      });
      setAlertSent(true);
    } catch {
      // Best effort
    }
  }, []);

  const processImage = useCallback(async (uri: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.uploadFile('/ai/hazard', uri, 'file', { language });
      if (!data.ok) {
        throw new Error(data.message || t('common.error'));
      }
      const r = data.result;
      setResult({ hazards: r.hazards, severity: r.severity, advice_text: r.advice_text });

      if (r.severity === 'CRITICAL' || r.severity === 'HIGH') {
        await hapticVibrate();
        await hapticFeedback('error');
        await speak(r.advice_text || t('hazard.fire'), language);
        // Auto-send emergency alert with GPS
        await sendEmergencyAlert();
      } else if (r.hazards.length > 0) {
        await hapticFeedback('warning');
        await speak(r.advice_text || r.hazards.map((h: any) => h.type).join(', '), language);
      } else {
        await hapticFeedback('success');
        await speak(r.advice_text || t('hazard.safe'), language);
      }

      router.replace(homeRoute as any);
    } catch (err: any) {
      setError(err.message || t('common.error'));
      await hapticFeedback('error');
    } finally {
      setLoading(false);
    }
  }, [homeRoute, language, sendEmergencyAlert, t]);

  useEffect(() => {
    if (imageUri) {
      processImage(decodeURIComponent(imageUri));
    } else {
      router.replace('/camera/framing?mode=hazard');
    }
  }, [imageUri, processImage]);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          accessibilityLabel={t('common.back')}
        >
          <FontAwesome5 name="arrow-left" size={20} color="#FFF" />
        </TouchableOpacity>
        <Text style={styles.title}>{t('hazard.title')}</Text>
        <View style={{ width: 20 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color="#E50914" />
            <Text style={styles.loadingText}>{t('camera.analyzing')}</Text>
          </View>
        ) : error ? (
          <View style={styles.center}>
            <FontAwesome5 name="exclamation-triangle" size={40} color="#E50914" />
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity
              style={styles.retryButton}
              onPress={() => router.replace('/camera/framing?mode=hazard')}
              accessibilityLabel={t('common.retry')}
            >
              <Text style={styles.retryText}>{t('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : result ? (
          <View style={styles.resultContainer}>
            <View style={[
              styles.severityCard,
              result.severity === 'CRITICAL' || result.severity === 'HIGH' ? styles.dangerCard :
              result.severity === 'MEDIUM' || result.severity === 'LOW' ? styles.warningCard : styles.safeCard,
            ]}>
              <FontAwesome5
                name={result.severity === 'NONE' ? 'check-circle' : 'fire'}
                size={64}
                color={result.severity === 'NONE' ? '#00C853' :
                       result.severity === 'CRITICAL' || result.severity === 'HIGH' ? '#E50914' : '#FF9800'}
              />
              <Text style={styles.severityText}>
                {result.severity === 'NONE' ? t('hazard.safe') :
                 t('hazard.severity', { level: result.severity })}
              </Text>
            </View>

            {result.advice_text ? (
              <View style={[styles.hazardRow, { borderWidth: 1, borderColor: '#FF9800', borderRadius: 12 }]}>
                <FontAwesome5 name="info-circle" size={16} color="#FF9800" />
                <Text style={[styles.hazardName, { color: '#FF9800' }]}>{result.advice_text}</Text>
              </View>
            ) : null}

            {result.hazards.map((h: any, i: number) => (
              <View key={i} style={styles.hazardRow}>
                <FontAwesome5 name="exclamation-triangle" size={16} color="#E50914" />
                <Text style={styles.hazardName}>{h.type}</Text>
                <Text style={styles.hazardConf}>{Math.round(h.confidence * 100)}%</Text>
              </View>
            ))}

            {alertSent && (
              <View style={styles.alertSentCard}>
                <FontAwesome5 name="paper-plane" size={16} color="#00C853" />
                <Text style={styles.alertSentText}>{t('emergency.triggered')}</Text>
              </View>
            )}

            <TouchableOpacity
              style={styles.newScanButton}
              onPress={() => router.replace('/camera/framing?mode=hazard')}
              accessibilityLabel={t('camera.capture')}
            >
              <FontAwesome5 name="camera" size={16} color="#FFF" />
              <Text style={styles.newScanText}>{t('camera.capture')}</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A0A1A', padding: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 },
  title: { fontSize: 20, fontWeight: 'bold', color: '#FFF' },
  scrollContent: { flexGrow: 1 },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 16 },
  loadingText: { color: '#CCC', fontSize: 16 },
  errorText: { color: '#E50914', fontSize: 16 },
  retryButton: { backgroundColor: '#0066FF', borderRadius: 12, paddingHorizontal: 24, paddingVertical: 12 },
  retryText: { color: '#FFF', fontWeight: 'bold' },
  resultContainer: { flexGrow: 1, justifyContent: 'center', gap: 16, paddingBottom: 12 },
  severityCard: { borderRadius: 20, padding: 32, alignItems: 'center', gap: 16, borderWidth: 2 },
  dangerCard: { backgroundColor: '#1A0505', borderColor: '#E50914' },
  warningCard: { backgroundColor: '#1A1A0A', borderColor: '#FF9800' },
  safeCard: { backgroundColor: '#051A0A', borderColor: '#00C853' },
  severityText: { fontSize: 22, fontWeight: 'bold', color: '#FFF' },
  hazardRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: '#1A1A2E', borderRadius: 12, padding: 14,
  },
  hazardName: { flex: 1, color: '#FFF', fontSize: 16, fontWeight: '600' },
  hazardConf: { color: '#888', fontSize: 14 },
  alertSentCard: {
    flexDirection: 'row', backgroundColor: '#0A1A0A', borderRadius: 12,
    padding: 12, gap: 8, alignItems: 'center', borderWidth: 1, borderColor: '#00C853',
  },
  alertSentText: { color: '#00C853', fontSize: 14 },
  newScanButton: {
    flexDirection: 'row', backgroundColor: '#333', borderRadius: 12,
    padding: 14, alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  newScanText: { color: '#FFF', fontSize: 16 },
});
