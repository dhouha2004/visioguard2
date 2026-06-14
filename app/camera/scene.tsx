import { useTranslation } from '@/i18n/LanguageContext';
import { hapticVibrate, speak } from '@/services/accessibility';
import { triggerEmergency } from '@/services/emergencyService';
import { getHighAccuracyLocation } from '@/services/locationService';
import { sendNavigationDangerAlert } from '@/services/navigationDangerAlerts';
import {
  analyzeEnvironmentCapture,
  sanitizeEnvironmentAnalysisText,
  type EnvironmentRiskLevel,
  type ObjectAnalysisLanguage,
  type ObjectAnalysisUserProfile,
  type VisionEnvironmentAnalysisResult,
} from '@/services/visionApi';
import { useSettingsStore } from '@/stores/settingsStore';
import { FontAwesome5 } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type SceneAlertSeverity = 'low' | 'medium' | 'high';

type SceneCopy = {
  assistantAlertSent: string;
  dangerDescriptionLabel: string;
  dangerNow: string;
  descriptionLabel: string;
  detectedAtLabel: string;
  emergencyCallStarted: string;
  mediumWarning: string;
  newScanLabel: string;
  noDangerDescription: string;
  noObjects: string;
  objectsLabel: string;
  recommendedActionLabel: string;
  riskCritical: string;
  riskHigh: string;
  riskLabel: string;
  riskLow: string;
  riskMedium: string;
  riskNone: string;
  sectionDivider: string;
};

const MEDIUM_DANGER_VIBRATION_PATTERN = [0, 180, 90, 190];
const HIGH_DANGER_VIBRATION_PATTERN = [0, 260, 110, 280, 110, 320];

function getSceneCopy(language: ObjectAnalysisLanguage): SceneCopy {
  switch (language) {
    case 'ar':
      return {
        assistantAlertSent: 'تم ارسال تنبيه الى المساعد المرتبط.',
        dangerDescriptionLabel: 'وصف الخطر',
        dangerNow: 'خطر. توقف فورا.',
        descriptionLabel: 'وصف البيئة',
        detectedAtLabel: 'وقت الاكتشاف',
        emergencyCallStarted: 'تم تشغيل نداء الطوارئ مع المساعد.',
        mediumWarning: 'تحذير. يوجد عائق قريب.',
        newScanLabel: 'فحص جديد',
        noDangerDescription: 'لا توجد مخاطر فورية ظاهرة.',
        noObjects: 'لم يتم اكتشاف عناصر قريبة بوضوح.',
        objectsLabel: 'العناصر المكتشفة',
        recommendedActionLabel: 'التوجيه المقترح',
        riskCritical: 'خطر حرج',
        riskHigh: 'خطر مرتفع',
        riskLabel: 'مستوى الخطر',
        riskLow: 'خطر منخفض',
        riskMedium: 'خطر متوسط',
        riskNone: 'المسار يبدو امنا',
        sectionDivider: ' - ',
      };
    case 'fr':
      return {
        assistantAlertSent: "Une alerte a ete envoyee a l'assistant lie.",
        dangerDescriptionLabel: 'Description du danger',
        dangerNow: 'Danger. Arretez-vous immediatement.',
        descriptionLabel: "Description de l'environnement",
        detectedAtLabel: 'Heure de detection',
        emergencyCallStarted: "L'appel d'urgence avec l'assistant a demarre.",
        mediumWarning: 'Attention. Obstacle devant.',
        newScanLabel: 'Nouvelle analyse',
        noDangerDescription: 'Aucun danger immediat detecte.',
        noObjects: 'Aucun repere proche clairement detecte.',
        objectsLabel: 'Reperes detectes',
        recommendedActionLabel: 'Action recommandee',
        riskCritical: 'Danger critique',
        riskHigh: 'Danger eleve',
        riskLabel: 'Niveau de danger',
        riskLow: 'Danger faible',
        riskMedium: 'Danger moyen',
        riskNone: 'Le passage semble degage',
        sectionDivider: ' - ',
      };
    default:
      return {
        assistantAlertSent: 'An alert was sent to the linked assistant.',
        dangerDescriptionLabel: 'Danger description',
        dangerNow: 'Danger detected. Stop immediately.',
        descriptionLabel: 'Environment description',
        detectedAtLabel: 'Detection time',
        emergencyCallStarted: 'Emergency call to the assistant started.',
        mediumWarning: 'Warning. Obstacle ahead.',
        newScanLabel: 'New scan',
        noDangerDescription: 'No immediate danger detected.',
        noObjects: 'No nearby landmarks were clearly detected.',
        objectsLabel: 'Detected landmarks',
        recommendedActionLabel: 'Recommended action',
        riskCritical: 'Critical danger',
        riskHigh: 'High danger',
        riskLabel: 'Danger level',
        riskLow: 'Low danger',
        riskMedium: 'Medium danger',
        riskNone: 'Path looks clear',
        sectionDivider: ' - ',
      };
  }
}

function getUserProfile(mode: string): ObjectAnalysisUserProfile {
  return mode === 'low_vision' ? 'low_vision' : 'blind';
}

function getRiskRank(level: EnvironmentRiskLevel): number {
  switch (level) {
    case 'critical':
      return 4;
    case 'high':
      return 3;
    case 'medium':
      return 2;
    case 'low':
      return 1;
    default:
      return 0;
  }
}

function getAlertSeverity(level: EnvironmentRiskLevel): SceneAlertSeverity {
  if (getRiskRank(level) >= 3) {
    return 'high';
  }

  if (getRiskRank(level) >= 2) {
    return 'medium';
  }

  return 'low';
}

function joinSentences(parts: (string | null | undefined)[]): string {
  return parts
    .map((part) => sanitizeEnvironmentAnalysisText(part ?? '').trim())
    .filter(Boolean)
    .join('. ')
    .replace(/\.\./g, '.')
    .trim();
}

function formatEntityLabel(
  entity: { distance: string; name: string; position: string },
  divider: string
): string {
  return [entity.name, entity.position, entity.distance]
    .map((value) => sanitizeEnvironmentAnalysisText(value).trim())
    .filter(Boolean)
    .join(divider)
    .trim();
}

function buildEnvironmentDescription(result: VisionEnvironmentAnalysisResult): string {
  const summary = sanitizeEnvironmentAnalysisText(result.summary).trim();
  const spokenAlert = sanitizeEnvironmentAnalysisText(result.spokenAlert).trim();
  return summary || spokenAlert;
}

function buildDangerDescription(
  result: VisionEnvironmentAnalysisResult,
  copy: SceneCopy
): string {
  if (getRiskRank(result.riskLevel) < 2) {
    return '';
  }

  const firstHazard = result.hazards[0];
  if (firstHazard) {
    return joinSentences([
      sanitizeEnvironmentAnalysisText(firstHazard.type).trim(),
      sanitizeEnvironmentAnalysisText(firstHazard.position).trim(),
      sanitizeEnvironmentAnalysisText(firstHazard.reason).trim(),
    ]);
  }

  const firstObstacle = result.obstacles[0];
  if (firstObstacle) {
    return formatEntityLabel(firstObstacle, copy.sectionDivider);
  }

  if (getRiskRank(result.riskLevel) >= 2) {
    return sanitizeEnvironmentAnalysisText(result.recommendedAction).trim();
  }

  return '';
}

function buildDetectedObjects(
  result: VisionEnvironmentAnalysisResult,
  copy: SceneCopy
): string[] {
  const seen = new Set<string>();

  return [...result.obstacles, ...result.objects]
    .map((entity) => formatEntityLabel(entity, copy.sectionDivider))
    .filter((label) => {
      if (!label || seen.has(label.toLowerCase())) {
        return false;
      }

      seen.add(label.toLowerCase());
      return true;
    });
}

function getRiskLabel(copy: SceneCopy, level: EnvironmentRiskLevel): string {
  switch (level) {
    case 'critical':
      return copy.riskCritical;
    case 'high':
      return copy.riskHigh;
    case 'medium':
      return copy.riskMedium;
    case 'low':
      return copy.riskLow;
    default:
      return copy.riskNone;
  }
}

function buildAlertPayloadMessage(
  copy: SceneCopy,
  riskLabel: string,
  description: string,
  dangerDescription: string,
  detectedAtIso: string
): string {
  return joinSentences([
    `${copy.riskLabel}: ${riskLabel}`,
    description ? `${copy.descriptionLabel}: ${description}` : null,
    dangerDescription ? `${copy.dangerDescriptionLabel}: ${dangerDescription}` : null,
    `${copy.detectedAtLabel}: ${detectedAtIso}`,
  ]);
}

async function getDangerLocationSnapshot() {
  try {
    const location = await getHighAccuracyLocation({
      allowCached: true,
      maxAgeMs: 45000,
      requiredAccuracyMeters: 100,
      timeoutMs: 4000,
    });

    return {
      accuracy: location.accuracy,
      latitude: location.latitude,
      longitude: location.longitude,
    };
  } catch {
    return {
      accuracy: undefined,
      latitude: undefined,
      longitude: undefined,
    };
  }
}

export default function SceneScreen() {
  const { t } = useTranslation();
  const { imageUri } = useLocalSearchParams<{ imageUri?: string }>();
  const language = useSettingsStore((state) => state.settings.language) as ObjectAnalysisLanguage;
  const mode = useSettingsStore((state) => state.settings.mode);
  const userProfile = getUserProfile(mode);
  const copy = getSceneCopy(language);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assistantStatus, setAssistantStatus] = useState<string | null>(null);
  const [result, setResult] = useState<VisionEnvironmentAnalysisResult | null>(null);

  const processImage = useCallback(
    async (uri: string) => {
      const sceneCopy = getSceneCopy(language);
      setLoading(true);
      setError(null);
      setAssistantStatus(null);
      setResult(null);

      try {
        const nextResult = await analyzeEnvironmentCapture({
          analysisMode: 'standard',
          fileUri: uri,
          language,
          userProfile,
        });
        setResult(nextResult);
        setLoading(false);

        const description = buildEnvironmentDescription(nextResult) || sceneCopy.noDangerDescription;
        const dangerDescription = buildDangerDescription(nextResult, sceneCopy);
        const riskLabel = getRiskLabel(sceneCopy, nextResult.riskLevel);
        const severity = getAlertSeverity(nextResult.riskLevel);
        const recommendedAction = sanitizeEnvironmentAnalysisText(
          nextResult.recommendedAction
        ).trim();
        const detectedAtIso = new Date().toISOString();
        const alertMessage = buildAlertPayloadMessage(
          sceneCopy,
          riskLabel,
          description,
          dangerDescription,
          detectedAtIso
        );

        if (severity === 'high' && dangerDescription) {
          await hapticVibrate(HIGH_DANGER_VIBRATION_PATTERN);
          await speak(
            joinSentences([description, sceneCopy.dangerNow, dangerDescription, recommendedAction]),
            language
          );

          try {
            const emergencyResponse = await triggerEmergency({
              alertType: 'hazard',
              announce: false,
              message: alertMessage,
              riskLevel: 'HIGH',
              triggerSource: 'hazard',
            });

            if (emergencyResponse?.paired_assistant_count) {
              setAssistantStatus(sceneCopy.emergencyCallStarted);
            }
          } catch {
            // The spoken warning should still complete even if emergency escalation fails.
          }
        } else if (severity === 'medium' && dangerDescription) {
          await hapticVibrate(MEDIUM_DANGER_VIBRATION_PATTERN);
          await speak(
            joinSentences([
              description,
              sceneCopy.mediumWarning,
              dangerDescription,
              recommendedAction,
            ]),
            language
          );

          try {
            const location = await getDangerLocationSnapshot();
            const alertResponse = await sendNavigationDangerAlert({
              accuracy: location.accuracy,
              hazard_type:
                sanitizeEnvironmentAnalysisText(nextResult.hazards[0]?.type ?? '').trim() ||
                sanitizeEnvironmentAnalysisText(nextResult.obstacles[0]?.name ?? '').trim() ||
                'environment',
              latitude: location.latitude,
              longitude: location.longitude,
              message: alertMessage,
              risk_level: 'MEDIUM',
              trigger_source: 'hazard',
            });

            if (alertResponse.assistant_alert_sent) {
              setAssistantStatus(sceneCopy.assistantAlertSent);
            }
          } catch {
            // Assistant notifications are best-effort and should not block the result.
          }
        } else {
          await speak(description, language);
        }
      } catch (err) {
        const message =
          err instanceof Error && err.message ? err.message : t('common.error');
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [language, t, userProfile]
  );

  useEffect(() => {
    if (imageUri) {
      void processImage(decodeURIComponent(imageUri));
    } else {
      router.replace('/camera/framing?mode=scene');
    }
  }, [imageUri, processImage]);

  const description = result ? buildEnvironmentDescription(result) || copy.noDangerDescription : '';
  const dangerDescription =
    result ? buildDangerDescription(result, copy) || copy.noDangerDescription : '';
  const displayRiskLevel =
    result && getRiskRank(result.riskLevel) >= 2 ? result.riskLevel : 'none';
  const riskLabel = result ? getRiskLabel(copy, displayRiskLevel) : copy.riskNone;
  const objects = result ? buildDetectedObjects(result, copy) : [];
  const recommendedAction = result
    ? sanitizeEnvironmentAnalysisText(result.recommendedAction).trim()
    : '';
  const severity = result ? getAlertSeverity(result.riskLevel) : 'low';
  const showDangerDetails = Boolean(
    result && getRiskRank(result.riskLevel) >= 2 && dangerDescription !== copy.noDangerDescription
  );

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          accessibilityLabel={t('common.back')}
          accessibilityRole="button"
        >
          <FontAwesome5 name="arrow-left" size={20} color="#FFF" />
        </TouchableOpacity>
        <Text style={styles.title}>{t('scene.title')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#FF9800" />
          <Text style={styles.loadingText}>{t('camera.analyzing')}</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <FontAwesome5 name="exclamation-triangle" size={40} color="#E50914" />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={() => router.replace('/camera/framing?mode=scene')}
            accessibilityLabel={t('common.retry')}
            accessibilityRole="button"
          >
            <Text style={styles.primaryButtonText}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : result ? (
        <ScrollView contentContainerStyle={styles.resultContainer} showsVerticalScrollIndicator={false}>
          <View
            style={[
              styles.riskCard,
              severity === 'high'
                ? styles.highCard
                : severity === 'medium'
                  ? styles.mediumCard
                  : styles.lowCard,
            ]}
          >
            <FontAwesome5
              name={severity === 'high' ? 'exclamation-triangle' : severity === 'medium' ? 'walking' : 'check-circle'}
              size={28}
              color="#FFF"
            />
            <View style={styles.riskCardBody}>
              <Text style={styles.riskLabel}>{copy.riskLabel}</Text>
              <Text style={styles.riskValue}>{riskLabel}</Text>
            </View>
          </View>

          <View style={styles.sectionCard}>
            <Text style={styles.sectionLabel}>{copy.descriptionLabel}</Text>
            <Text style={styles.sectionValue}>{description}</Text>
          </View>

          {showDangerDetails ? (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionLabel}>{copy.dangerDescriptionLabel}</Text>
              <Text style={styles.sectionValue}>{dangerDescription}</Text>
            </View>
          ) : null}

          {severity !== 'low' && recommendedAction ? (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionLabel}>{copy.recommendedActionLabel}</Text>
              <Text style={styles.sectionValue}>{recommendedAction}</Text>
            </View>
          ) : null}

          <View style={styles.sectionCard}>
            <Text style={styles.sectionLabel}>{copy.objectsLabel}</Text>
            {objects.length ? (
              objects.map((item) => (
                <View key={item} style={styles.listRow}>
                  <FontAwesome5 name="circle" size={6} color="#FFB347" />
                  <Text style={styles.listText}>{item}</Text>
                </View>
              ))
            ) : (
              <Text style={styles.sectionMutedValue}>{copy.noObjects}</Text>
            )}
          </View>

          {assistantStatus ? (
            <View style={styles.statusCard}>
              <FontAwesome5 name="paper-plane" size={16} color="#22C55E" />
              <Text style={styles.statusText}>{assistantStatus}</Text>
            </View>
          ) : null}

          <View style={styles.actionRow}>
            <TouchableOpacity
              style={[styles.secondaryButton, styles.actionButton]}
              onPress={() => void speak(description, language)}
              accessibilityLabel={t('ocr.readAloud')}
              accessibilityRole="button"
            >
              <FontAwesome5 name="volume-up" size={16} color="#FFF" />
              <Text style={styles.secondaryButtonText}>{t('ocr.readAloud')}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.primaryButton, styles.actionButton]}
              onPress={() => router.replace('/camera/framing?mode=scene')}
              accessibilityLabel={copy.newScanLabel}
              accessibilityRole="button"
            >
              <FontAwesome5 name="camera" size={16} color="#FFF" />
              <Text style={styles.primaryButtonText}>{copy.newScanLabel}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#08111F',
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 18,
  },
  headerSpacer: {
    width: 20,
  },
  title: {
    color: '#FFF',
    fontSize: 20,
    fontWeight: '700',
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
  },
  loadingText: {
    color: '#D6E2F0',
    fontSize: 16,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 16,
    textAlign: 'center',
  },
  resultContainer: {
    paddingBottom: 28,
    gap: 14,
  },
  riskCard: {
    borderRadius: 18,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 18,
  },
  lowCard: {
    backgroundColor: '#0B2A20',
    borderColor: '#178E69',
  },
  mediumCard: {
    backgroundColor: '#352109',
    borderColor: '#F59E0B',
  },
  highCard: {
    backgroundColor: '#3C1212',
    borderColor: '#EF4444',
  },
  riskCardBody: {
    flex: 1,
    gap: 4,
  },
  riskLabel: {
    color: '#D6E2F0',
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  riskValue: {
    color: '#FFF',
    fontSize: 22,
    fontWeight: '700',
  },
  sectionCard: {
    backgroundColor: '#122033',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#213248',
    padding: 16,
    gap: 10,
  },
  sectionLabel: {
    color: '#93A9C2',
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  sectionValue: {
    color: '#F8FAFC',
    fontSize: 17,
    lineHeight: 24,
  },
  sectionMutedValue: {
    color: '#C7D4E2',
    fontSize: 16,
    lineHeight: 22,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  listText: {
    flex: 1,
    color: '#F8FAFC',
    fontSize: 16,
    lineHeight: 22,
  },
  statusCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0F2A20',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#22C55E',
    padding: 14,
  },
  statusText: {
    flex: 1,
    color: '#DCFCE7',
    fontSize: 15,
    lineHeight: 20,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  actionButton: {
    flex: 1,
  },
  primaryButton: {
    minHeight: 52,
    backgroundColor: '#2563EB',
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryButton: {
    minHeight: 52,
    backgroundColor: '#1E293B',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#334155',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryButtonText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '700',
  },
});
