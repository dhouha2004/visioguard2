import { useTranslation } from '@/i18n/LanguageContext';
import type { TranslationOptions } from '@/i18n/translations';
import {
  hapticFeedback,
  hapticVibrateExact,
  speak,
  stopHapticVibration,
  stopSpeaking,
} from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { triggerEmergency } from '@/services/emergencyService';
import { getHighAccuracyLocation } from '@/services/locationService';
import { sendNavigationDangerAlert } from '@/services/navigationDangerAlerts';
import {
  getImmediateSpeechVoiceConfig,
  primeSpeechVoiceConfig,
} from '@/services/speechVoices';
import {
  analyzeEverything,
  analyzeEnvironmentCapture,
  type EnvironmentAnalysisMode,
  type EnvironmentRiskLevel,
  isVisionApiConfigured,
  type ObjectAnalysisLanguage,
  type ObjectAnalysisUserProfile,
  sanitizeEnvironmentAnalysisText,
  type VisionEnvironmentAnalysisResult,
  VisionApiError,
} from '@/services/visionApi';
import {
  getSanitizedAccessToken,
  useAuthStore,
} from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { useSettingsStore, type AppLanguage, type AppMode } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { resolveCameraPictureSize } from '@/utils/cameraPictureSize';
import { getLowVisionPalette, getLowVisionVisualScale, withAlpha } from '@/utils/lowVisionTheme';
import { resolveSpeechLocaleForText } from '@/utils/textLanguage';
import { FontAwesome5 } from '@expo/vector-icons';
import {
  CameraView,
  type CameraCapturedPicture,
  type CameraMountError,
  useCameraPermissions,
} from 'expo-camera';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

type ScannerState = 'camera' | 'empty' | 'error' | 'result';
type ScannerMode = 'expiry_check' | 'ocr' | 'object_analysis';
type CameraScannerProps = {
  captureOnAnyTapOverride?: boolean;
  forcedMode?: ScannerMode;
};
type CaptureAnalysisMode = 'selected_mode' | 'everything';
type CameraScannerParams = {
  captureOnAnyTap?: string | string[];
  imageUri?: string | string[];
  language?: string | string[];
  mode?: string | string[];
  userProfile?: string | string[];
};

type HandleCaptureOptions = {
  analysisMode?: CaptureAnalysisMode;
  backgroundLiveAnalysis?: boolean;
  expirySpeed?: 'balanced' | 'realtime';
  forceSpeech?: boolean;
  skipPreCaptureHaptic?: boolean;
  skipProcessingAnnouncement?: boolean;
  skipSpeechReset?: boolean;
};

const ACCENT = '#2E7DBB';
const SURFACE = '#0F1B26';
const SURFACE_BORDER = '#22313D';
const TEXT_PRIMARY = '#F8FAFC';
const TEXT_SECONDARY = '#A9BBC6';
const DEFAULT_CAPTURE_QUALITY = 0.78;
const OBJECT_ANALYSIS_CAPTURE_QUALITY = 0.42;
const OCR_CAPTURE_QUALITY = 0.48;
const EXPIRY_CAPTURE_QUALITY = 0.72;
const TAP_CAPTURE_ARM_DELAY_MS = 650;
const LIVE_SAFE_SPEECH_COOLDOWN_MS = 9000;
const LIVE_WARNING_SPEECH_COOLDOWN_MS = 6500;
const LIVE_DANGER_SPEECH_COOLDOWN_MS = 4500;
const LIVE_REPEAT_ALERT_COOLDOWN_MS = 12000;
const MIN_SPEECH_COMPLETION_TIMEOUT_MS = Platform.OS === 'web' ? 1200 : 12000;
const MAX_SPEECH_COMPLETION_TIMEOUT_MS = Platform.OS === 'web' ? 4000 : 60000;
const SPEECH_COMPLETION_TIMEOUT_PER_WORD_MS = Platform.OS === 'web' ? 220 : 420;
const CAPTURED_IMAGE_MIN_BYTES = 2048;
const CAPTURED_IMAGE_READY_POLL_MS = 120;
const CAPTURED_IMAGE_READY_RETRIES = 6;
const LIVE_EXPIRY_DANGER_VIBRATION_PATTERN = [0, 140, 90, 140, 90, 140, 90, 140];
const LIVE_EXPIRY_WARNING_VIBRATION_PATTERN = [0, 140, 90, 140];
const LIVE_MEDIUM_DANGER_VIBRATION_PATTERN = [0, 150, 100, 170];
const LIVE_HIGH_DANGER_VIBRATION_PATTERN = [0, 260, 110, 320, 110, 360, 110, 380];
const LIVE_ASSISTANT_ALERT_SAME_KEY_COOLDOWN_MS = 60000;
const LIVE_ASSISTANT_ALERT_ANY_KEY_COOLDOWN_MS = 20000;
const LIVE_EMERGENCY_REPEAT_COOLDOWN_MS = 90000;

type EnvironmentDangerSeverity = 'low' | 'medium' | 'high';

type EnvironmentDangerState = {
  alertType: string;
  dedupeKey: string;
  displayMessage: string;
  environmentDescription: string;
  dangerDetail: string;
  label: string;
  severity: EnvironmentDangerSeverity;
  spokenMessage: string;
  summary: string;
};

type EnvironmentDangerCopy = {
  assistantNotified: string;
  emergencyCallStarted: string;
  highLabel: string;
  highVoice: string;
  lowLabel: string;
  lowVoice: string;
  mediumLabel: string;
  mediumVoice: string;
};

const FIRE_DANGER_KEYWORDS = [
  'burning',
  'fire',
  'feu',
  'flame',
  'flames',
  'flamme',
  'fumee',
  'incendie',
  'smoke',
  'dukhan',
  'lahab',
  'nar',
  'حريق',
  'دخان',
  'لهب',
  'نار',
];
const MOVING_DANGER_KEYWORDS = [
  'approaching',
  'arrive',
  'arriving',
  'coming',
  'fast',
  'moving',
  'rapid',
  'approche',
  'arrivee',
  'avance',
  'en mouvement',
  'rapide',
  'approchant',
  'قادم',
  'سريع',
  'متحرك',
  'يتحرك',
  'يقترب',
];
const VEHICLE_DANGER_KEYWORDS = [
  'bicycle',
  'bike',
  'bus',
  'car',
  'motorcycle',
  'scooter',
  'truck',
  'van',
  'vehicle',
  'vehicule',
  'velo',
  'voiture',
  'camion',
  'moto',
  'سيارة',
  'شاحنة',
  'حافلة',
  'دراجة',
  'دراجة نارية',
  'سكوتر',
  'مركبة',
];
const DROP_OFF_DANGER_KEYWORDS = [
  'cliff',
  'ditch',
  'drop',
  'drop off',
  'dropoff',
  'fall',
  'gap',
  'hole',
  'ledge',
  'pit',
  'trench',
  'trou',
  'fosse',
  'vide',
  'chute',
  'ravin',
  'bord',
  'حفرة',
  'حافة',
  'سقوط',
  'فجوة',
  'هاوية',
  'منحدر',
];
const STAIRS_DANGER_KEYWORDS = [
  'escalator',
  'stair',
  'stairs',
  'step',
  'steps',
  'escalier',
  'marches',
  'marche',
  'درج',
  'سلالم',
  'سلم',
];
const DANGEROUS_OBJECT_KEYWORDS = [
  'blade',
  'broken glass',
  'electric',
  'electrical',
  'exposed wire',
  'glass',
  'knife',
  'sharp',
  'wire',
  'couteau',
  'fil',
  'fil expose',
  'lame',
  'tranchant',
  'verre',
  'verre brise',
  'verre casse',
  'electrique',
  'حاد',
  'زجاج',
  'زجاج مكسور',
  'سكين',
  'شفرة',
  'سلك',
  'سلك مكشوف',
  'كهرباء',
];
const OBSTACLE_DANGER_KEYWORDS = [
  'barrier',
  'blocked',
  'blocked path',
  'blocking',
  'cable',
  'collision',
  'cone',
  'curb',
  'doorway',
  'fence',
  'in the path',
  'in the way',
  'obstacle',
  'path blocked',
  'pole',
  'sidewalk',
  'wall',
  'barriere',
  'bloque',
  'bloque le passage',
  'bloquant',
  'bordure',
  'dans le chemin',
  'dans le passage',
  'dans la trajectoire',
  'mur',
  'obstacle',
  'poteau',
  'sur le chemin',
  'trottoir',
  'عائق',
  'حاجز',
  'جدار',
  'رصيف',
  'في الطريق',
  'في المسار',
  'في الممر',
  'يصطدم',
  'يسد الطريق',
  'عمود',
];
const SEVERE_OBSTACLE_KEYWORDS = [
  'big',
  'completely',
  'full',
  'huge',
  'large',
  'massive',
  'serious',
  'gros',
  'grand',
  'important',
  'massif',
  'entierement',
  'كبير',
  'ضخم',
  'تماما',
  'كامل',
];
const ORDINARY_OBJECT_KEYWORDS = [
  'bag',
  'bed',
  'book',
  'bottle',
  'chair',
  'child',
  'computer',
  'cup',
  'desk',
  'door',
  'human',
  'laptop',
  'man',
  'monitor',
  'person',
  'people',
  'phone',
  'plant',
  'seat',
  'sofa',
  'table',
  'television',
  'tv',
  'woman',
  'bouteille',
  'bureau',
  'canape',
  'chaise',
  'enfant',
  'femme',
  'gens',
  'homme',
  'ordinateur',
  'ordinateur portable',
  'personne',
  'plante',
  'portable',
  'sac',
  'telephone',
  'كرسي',
  'حاسوب',
  'حقيبة',
  'رجل',
  'زجاجة',
  'شخص',
  'طاولة',
  'طفل',
  'كمبيوتر',
  'لابتوب',
  'مكتب',
  'نبات',
  'نبتة',
  'هاتف',
  'امرأة',
  'اريكة',
];
const IMMEDIATE_PATH_KEYWORDS = [
  'a few steps',
  'ahead',
  'center',
  'centre',
  'close',
  'directly ahead',
  'few steps',
  'front',
  'immediate',
  'in front',
  'near',
  'walking path',
  'au centre',
  'a quelques pas',
  'devant',
  'en face',
  'immediat',
  'proche',
  'sur le chemin',
  'dans le passage',
  'dans la trajectoire',
  'امام',
  'الأمام',
  'الامام',
  'في الامام',
  'في الطريق',
  'في المسار',
  'قريب',
  'مباشرة',
  'بضع خطوات',
  'وسط',
];
const FORWARD_POSITION_KEYWORDS = [
  'ahead',
  'center',
  'centre',
  'directly ahead',
  'front',
  'in front',
  'au centre',
  'devant',
  'en face',
  'face a vous',
  'امام',
  'الأمام',
  'الامام',
  'في الامام',
  'مباشرة امام',
  'وسط',
];
const SIDE_POSITION_KEYWORDS = [
  'beside',
  'left',
  'near left',
  'near right',
  'right',
  'side',
  'a cote',
  'a droite',
  'a gauche',
  'a proximite',
  'sur la droite',
  'sur la gauche',
  'بجانب',
  'بالقرب',
  'على اليمين',
  'على اليسار',
  'يمين',
  'يسار',
];
const BLOCKING_PATH_KEYWORDS = [
  'block',
  'blocked',
  'blocked path',
  'blocking',
  'blocking path',
  'collision',
  'in the path',
  'in the way',
  'no clear path',
  'path blocked',
  'stop',
  'bloque',
  'bloque le passage',
  'bloquant',
  'dans le chemin',
  'dans le passage',
  'pas de chemin degage',
  'sur le chemin',
  'في الطريق',
  'في المسار',
  'توقف',
  'لا يوجد مسار واضح',
  'يسد الطريق',
  'يعترض الطريق',
];
const CLEAR_PATH_KEYWORDS = [
  'clear path',
  'left is clear',
  'open path',
  'path ahead is clear',
  'path on the left is clear',
  'path on the right is clear',
  'right is clear',
  'walkway clear',
  'chemin degage',
  'droite degagee',
  'gauche degagee',
  'passage degage',
  'voie libre',
  'le chemin a gauche est degage',
  'le chemin a droite est degage',
  'المسار خال',
  'المسار واضح',
  'الطريق خال',
  'الطريق واضح',
  'الجهة اليسرى واضحة',
  'الجهة اليمنى واضحة',
];

type BackendOcrResponse = {
  confidence?: number;
  filter_provider?: string;
  message?: string;
  ocr_model?: string | null;
  ocr_profile?: string;
  ocr_provider?: string;
  ok: boolean;
  result?: {
    blocks?: Array<{ confidence?: number; text?: string }>;
    full_text?: string;
  };
};

type BackendExpiryResponse = {
  confidence?: number;
  message?: string;
  meta?: {
    processing_ms?: number;
  };
  ok: boolean;
  result?: {
    all_dates?: string[];
    assistant_alert_required?: boolean;
    days_remaining?: number | null;
    current_date_iso?: string | null;
    detection_source?: string | null;
    expiry_date_iso?: string | null;
    is_expired?: boolean | null;
    remaining_time_text?: string | null;
    retry_hint?: string | null;
    risk_level?: 'SAFE' | 'WARNING' | 'EXPIRED' | 'UNKNOWN';
    status?: 'safe' | 'warning' | 'expired' | 'unknown';
    spoken_message?: string | null;
    vibration_mode?: 'none' | 'warning_pulse' | 'continuous';
    assistant_alert_sent?: boolean;
    assistant_alert_status?: string | null;
    assistant_alert_message?: string | null;
    paired_assistant_count?: number;
  };
};

type BackendExpiryResult = NonNullable<BackendExpiryResponse['result']>;

type ExpiryDetailRow = {
  key: string;
  label: string;
  value: string;
};

type ExpiryResultPresentation = {
  accentColor: string;
  badgeBackgroundColor: string;
  badgeBorderColor: string;
  cardBorderColor: string;
  icon: string;
  panelBackgroundColor: string;
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function getSpeechCompletionTimeoutMs(text: string): number {
  const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
  const estimatedTimeoutMs = wordCount * SPEECH_COMPLETION_TIMEOUT_PER_WORD_MS;
  return Math.max(
    MIN_SPEECH_COMPLETION_TIMEOUT_MS,
    Math.min(MAX_SPEECH_COMPLETION_TIMEOUT_MS, estimatedTimeoutMs)
  );
}

function getReadableOcrText(data: BackendOcrResponse): string {
  return data.result?.full_text?.trim() ?? '';
}

async function waitForCapturedImageToPersist(uri: string): Promise<boolean> {
  if (!uri.startsWith('file://')) {
    return true;
  }

  for (let attempt = 0; attempt < CAPTURED_IMAGE_READY_RETRIES; attempt += 1) {
    const file = new File(uri);
    if (file.exists && (file.size ?? 0) >= CAPTURED_IMAGE_MIN_BYTES) {
      return true;
    }

    if (attempt < CAPTURED_IMAGE_READY_RETRIES - 1) {
      await delay(CAPTURED_IMAGE_READY_POLL_MS);
    }
  }

  return false;
}

function getScannerMode(mode: string | string[] | undefined): ScannerMode {
  const resolvedMode = Array.isArray(mode) ? mode[0] : mode;
  if (resolvedMode === 'object_analysis') {
    return 'object_analysis';
  }

  if (resolvedMode === 'expiry_check') {
    return 'expiry_check';
  }

  return 'ocr';
}

function getSingleParamValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function getBooleanParamValue(value: string | string[] | undefined): boolean {
  const resolvedValue = getSingleParamValue(value)?.trim().toLowerCase();
  return resolvedValue === '1' || resolvedValue === 'true' || resolvedValue === 'yes';
}

function getBase64FromPhoto(photo: CameraCapturedPicture): string | null {
  if (photo.base64) {
    return photo.base64;
  }

  if (photo.uri.startsWith('data:')) {
    return photo.uri.split(',')[1] ?? null;
  }

  return null;
}

function getMimeType(photo: CameraCapturedPicture): string {
  if (photo.uri.startsWith('data:')) {
    const match = photo.uri.match(/^data:(.*?);base64,/i);
    if (match?.[1]) {
      return match[1];
    }
  }

  if (photo.uri.toLowerCase().endsWith('.png')) {
    return 'image/png';
  }

  return 'image/jpeg';
}

function normalizeObjectAnalysisProfile(
  value: string | undefined,
  fallbackMode: AppMode
): ObjectAnalysisUserProfile {
  if (value === 'blind' || value === 'low_vision') {
    return value;
  }

  return fallbackMode === 'low_vision' ? 'low_vision' : 'blind';
}

function normalizeObjectAnalysisLanguage(
  value: string | undefined,
  fallbackLanguage: AppLanguage
): ObjectAnalysisLanguage {
  if (value === 'ar' || value === 'en' || value === 'fr') {
    return value;
  }

  return fallbackLanguage === 'ar' || fallbackLanguage === 'en' ? fallbackLanguage : 'fr';
}

function cleanupCapturedFile(uri?: string): void {
  if (!uri || !uri.startsWith('file://')) {
    return;
  }

  try {
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Camera captures are stored in cache. Cleanup is best-effort.
  }
}

function getLongPressFullAnalysisHint(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return '\u0627\u0636\u063a\u0637 \u0645\u0637\u0648\u0644\u0627\u064b \u0644\u062a\u0634\u063a\u064a\u0644 \u062a\u062d\u0644\u064a\u0644 \u0634\u0627\u0645\u0644 \u0644\u0644\u0635\u0648\u0631\u0629.';
    case 'en':
      return 'Long press for full image analysis.';
    default:
      return "Appui long pour une analyse complete de l'image.";
  }
}

function getEnvironmentRiskRank(level: EnvironmentRiskLevel): number {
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

function getCleanEnvironmentOutputText(value: string): string {
  return sanitizeEnvironmentAnalysisText(value).trim();
}

function buildEnvironmentAnnouncement(result: VisionEnvironmentAnalysisResult): string {
  return (
    getCleanEnvironmentOutputText(result.summary) ||
    getCleanEnvironmentOutputText(result.spokenAlert)
  );
}

function buildEnvironmentDescriptionText(result: VisionEnvironmentAnalysisResult): string {
  const summary = getCleanEnvironmentOutputText(result.summary);
  const spokenAlert = getCleanEnvironmentOutputText(result.spokenAlert);
  const recommendedAction = getCleanEnvironmentOutputText(result.recommendedAction);
  const primary = summary || spokenAlert;

  if (!recommendedAction || result.riskLevel === 'none' || result.riskLevel === 'low') {
    return primary;
  }

  if (!primary) {
    return recommendedAction;
  }

  return normalizeDangerText(primary) === normalizeDangerText(recommendedAction)
    ? primary
    : joinDangerSentences([primary, recommendedAction]);
}

function normalizeDangerText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function includesDangerKeyword(text: string, keywords: readonly string[]): boolean {
  const paddedText = ` ${text.trim()} `;
  return keywords.some((keyword) => {
    const normalizedKeyword = normalizeDangerText(keyword);
    if (!normalizedKeyword) {
      return false;
    }
    return paddedText.includes(` ${normalizedKeyword} `);
  });
}

function joinDangerSentences(parts: Array<string | null | undefined>): string {
  return parts
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
    .join('. ')
    .replace(/\.\./g, '.')
    .trim();
}

function normalizeAlertTypeValue(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'environment'
  );
}

function isImmediatePath(position: string, distance: string, detail: string): boolean {
  const normalized = normalizeDangerText([position, distance, detail].filter(Boolean).join(' '));
  if (!normalized) {
    return false;
  }

  return includesDangerKeyword(normalized, IMMEDIATE_PATH_KEYWORDS);
}

function isSidePosition(position: string, detail: string): boolean {
  const normalized = normalizeDangerText([position, detail].filter(Boolean).join(' '));
  if (!normalized) {
    return false;
  }

  return (
    includesDangerKeyword(normalized, SIDE_POSITION_KEYWORDS) &&
    !includesDangerKeyword(normalized, FORWARD_POSITION_KEYWORDS)
  );
}

function hasBlockingPathEvidence(value: string): boolean {
  return includesDangerKeyword(normalizeDangerText(value), BLOCKING_PATH_KEYWORDS);
}

function hasClearPathEvidence(value: string): boolean {
  return includesDangerKeyword(normalizeDangerText(value), CLEAR_PATH_KEYWORDS);
}

function isNearPathRisk(position: string, distance: string, detail: string): boolean {
  return isImmediatePath(position, distance, detail) && !isSidePosition(position, detail);
}

function isOrdinaryObjectText(value: string): boolean {
  const normalized = normalizeDangerText(value);
  if (!normalized) {
    return false;
  }

  return (
    includesDangerKeyword(normalized, ORDINARY_OBJECT_KEYWORDS) &&
    !includesDangerKeyword(normalized, [
      ...FIRE_DANGER_KEYWORDS,
      ...MOVING_DANGER_KEYWORDS,
      ...VEHICLE_DANGER_KEYWORDS,
      ...DROP_OFF_DANGER_KEYWORDS,
      ...DANGEROUS_OBJECT_KEYWORDS,
    ])
  );
}

function getPrimaryEnvironmentDangerDetail(result: VisionEnvironmentAnalysisResult): string {
  const firstHazard = result.hazards[0];
  if (firstHazard) {
    return [
      getCleanEnvironmentOutputText(firstHazard.type),
      getCleanEnvironmentOutputText(firstHazard.position),
      getCleanEnvironmentOutputText(firstHazard.reason),
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  const firstObstacle = result.obstacles[0];
  if (firstObstacle) {
    return [
      getCleanEnvironmentOutputText(firstObstacle.name),
      getCleanEnvironmentOutputText(firstObstacle.position),
      getCleanEnvironmentOutputText(firstObstacle.distance),
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  return (
    buildEnvironmentDescriptionText(result) ||
    getCleanEnvironmentOutputText(result.spokenAlert) ||
    getCleanEnvironmentOutputText(result.summary)
  );
}

type EnvironmentDangerCandidate = {
  alertType: string;
  detail: string;
  severity: EnvironmentDangerSeverity;
};

function classifyHazardCandidate(
  detail: string,
  position: string,
  distance: string,
  severityRank: number,
  sceneEvidence: string
): EnvironmentDangerCandidate | null {
  if (!normalizeDangerText(detail)) {
    return null;
  }

  const combinedEvidence = normalizeDangerText(
    [detail, position, distance, sceneEvidence].filter(Boolean).join(' ')
  );
  const inPath = isNearPathRisk(position, distance, detail) || isNearPathRisk('', '', detail);
  const blockedPath = hasBlockingPathEvidence(`${detail} ${position} ${distance} ${sceneEvidence}`);
  const clearPath = hasClearPathEvidence(detail) || hasClearPathEvidence(sceneEvidence);
  const ordinaryObject = isOrdinaryObjectText(combinedEvidence);
  const severeObstacle = includesDangerKeyword(combinedEvidence, SEVERE_OBSTACLE_KEYWORDS);
  const movingVehicle =
    includesDangerKeyword(combinedEvidence, VEHICLE_DANGER_KEYWORDS) &&
    includesDangerKeyword(combinedEvidence, MOVING_DANGER_KEYWORDS);

  if (includesDangerKeyword(combinedEvidence, FIRE_DANGER_KEYWORDS)) {
    return { alertType: 'fire', detail, severity: 'high' };
  }

  if (movingVehicle) {
    return { alertType: 'vehicle', detail, severity: 'high' };
  }

  if (includesDangerKeyword(combinedEvidence, VEHICLE_DANGER_KEYWORDS)) {
    if (!inPath && !blockedPath) {
      return null;
    }
    return {
      alertType: 'vehicle',
      detail,
      severity: inPath && severityRank >= 3 ? 'high' : 'medium',
    };
  }

  if (includesDangerKeyword(combinedEvidence, DROP_OFF_DANGER_KEYWORDS)) {
    if (!inPath && !blockedPath) {
      return null;
    }
    return { alertType: 'drop_off', detail, severity: inPath || severityRank >= 3 ? 'high' : 'medium' };
  }

  if (includesDangerKeyword(combinedEvidence, DANGEROUS_OBJECT_KEYWORDS)) {
    if (!inPath && !blockedPath) {
      return null;
    }
    return { alertType: 'dangerous_object', detail, severity: inPath ? 'high' : 'medium' };
  }

  if (includesDangerKeyword(combinedEvidence, STAIRS_DANGER_KEYWORDS)) {
    if (!inPath && !blockedPath) {
      return null;
    }
    return { alertType: 'stairs', detail, severity: 'medium' };
  }

  if (ordinaryObject) {
    if (clearPath && !blockedPath) {
      return null;
    }
    if (!inPath || !blockedPath) {
      return null;
    }
    return { alertType: 'obstacle', detail, severity: 'medium' };
  }

  if (includesDangerKeyword(combinedEvidence, OBSTACLE_DANGER_KEYWORDS)) {
    if (clearPath && !blockedPath) {
      return null;
    }
    if (!blockedPath) {
      return null;
    }
    return {
      alertType: 'obstacle',
      detail,
      severity:
        inPath && !clearPath && (severityRank >= 3 || severeObstacle)
          ? 'high'
          : 'medium',
    };
  }

  if (severityRank >= 3 && blockedPath && !clearPath) {
    return { alertType: 'hazard', detail, severity: 'high' };
  }

  if (severityRank >= 2 && blockedPath && !clearPath && !ordinaryObject) {
    return { alertType: 'obstacle', detail, severity: 'medium' };
  }

  return null;
}

function buildDangerAlertPayloadMessage(
  nextDangerState: EnvironmentDangerState,
  detectedAtIso: string
): string {
  return joinDangerSentences([
    `Severity level: ${nextDangerState.severity === 'high' ? 'High' : 'Medium'}`,
    nextDangerState.environmentDescription
      ? `Environment description: ${nextDangerState.environmentDescription}`
      : null,
    nextDangerState.dangerDetail ? `Detected danger: ${nextDangerState.dangerDetail}` : null,
    `Detection time: ${detectedAtIso}`,
  ]);
}

async function playFiniteEnvironmentHaptics(
  pattern: number[],
  impactStyle: Haptics.ImpactFeedbackStyle
): Promise<void> {
  const settings = useSettingsStore.getState().settings;
  if (!settings.haptics_enabled) {
    return;
  }

  stopHapticVibration();

  if (Platform.OS === 'android') {
    try {
      Vibration.cancel();
      Vibration.vibrate(pattern, false);
    } catch {
      // Native vibration is best-effort.
    }
    return;
  }

  const pauseDurations = pattern.filter((_, index) => index > 0 && index % 2 === 0);
  const pulseCount = pattern.filter((_, index) => index > 0 && index % 2 === 1).length;

  for (let index = 0; index < pulseCount; index += 1) {
    try {
      await Haptics.impactAsync(impactStyle);
    } catch {
      // Haptics are best-effort.
    }
    if (index < pulseCount - 1) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(90, pauseDurations[index] ?? 90)));
    }
  }
}

function getEnvironmentDangerCopy(language: ObjectAnalysisLanguage): EnvironmentDangerCopy {
  switch (language) {
    case 'ar':
      return {
        assistantNotified: 'تم تنبيه المساعد المرتبط.',
        emergencyCallStarted: 'تم بدء اتصال الطوارئ بالمساعد.',
        highLabel: 'خطر مرتفع',
        highVoice: 'خطر! توقف فورا.',
        lowLabel: 'خطر منخفض',
        lowVoice: 'الطريق يبدو آمنا.',
        mediumLabel: 'خطر متوسط',
        mediumVoice: 'انتبه، يوجد عائق قريب.',
      };
    case 'fr':
      return {
        assistantNotified: "L'assistant lie a ete notifie.",
        emergencyCallStarted: "L'appel d'urgence avec l'assistant a demarre.",
        highLabel: 'Danger eleve',
        highVoice: 'Danger. Arretez-vous immediatement.',
        lowLabel: 'Chemin degage',
        lowVoice: 'Le chemin semble degage.',
        mediumLabel: 'Danger moyen',
        mediumVoice: 'Attention, obstacle proche.',
      };
    default:
      return {
        assistantNotified: 'Linked assistant notified.',
        emergencyCallStarted: 'Emergency call to the assistant started.',
        highLabel: 'High danger',
        highVoice: 'Danger! Stop immediately.',
        lowLabel: 'Path clear',
        lowVoice: 'The path looks clear.',
        mediumLabel: 'Medium danger',
        mediumVoice: 'Caution, obstacle nearby.',
      };
  }
}

function buildEnvironmentDangerState(
  result: VisionEnvironmentAnalysisResult,
  language: ObjectAnalysisLanguage
): EnvironmentDangerState {
  const copy = getEnvironmentDangerCopy(language);
  const environmentDescription = buildEnvironmentDescriptionText(result);
  const backendRiskRank = getEnvironmentRiskRank(result.riskLevel);
  const sceneEvidence = normalizeDangerText(
    [result.summary, result.spokenAlert, result.recommendedAction].filter(Boolean).join(' ')
  );

  const hazardCandidates: EnvironmentDangerCandidate[] = [
    ...result.hazards
      .map((hazard) =>
        classifyHazardCandidate(
          [hazard.type, hazard.position, hazard.reason].filter(Boolean).join(' '),
          hazard.position,
          '',
          Math.max(getEnvironmentRiskRank(hazard.severity), backendRiskRank),
          sceneEvidence
        )
      )
      .filter((candidate): candidate is EnvironmentDangerCandidate => Boolean(candidate)),
  ];

  const obstacleCandidates: EnvironmentDangerCandidate[] = [
    ...result.obstacles
      .map((obstacle) =>
        classifyHazardCandidate(
          [obstacle.name, obstacle.position, obstacle.distance].filter(Boolean).join(' '),
          obstacle.position,
          obstacle.distance,
          backendRiskRank,
          sceneEvidence
        )
      )
      .filter((candidate): candidate is EnvironmentDangerCandidate => Boolean(candidate)),
  ];
  const summaryCandidate =
    backendRiskRank >= 2 || hazardCandidates.length > 0 || obstacleCandidates.length > 0
      ? classifyHazardCandidate(
          environmentDescription || sceneEvidence,
          '',
          '',
          backendRiskRank,
          sceneEvidence
        )
      : null;

  const candidates: EnvironmentDangerCandidate[] = [
    ...hazardCandidates,
    ...obstacleCandidates,
    ...[summaryCandidate].filter(
      (candidate): candidate is EnvironmentDangerCandidate => Boolean(candidate)
    ),
  ];

  const primaryCandidate =
    candidates.find((candidate) => candidate.severity === 'high') ??
    candidates.find((candidate) => candidate.severity === 'medium') ??
    null;

  if (primaryCandidate?.severity === 'high') {
    const primaryDetail = primaryCandidate.detail || getPrimaryEnvironmentDangerDetail(result);
    const spokenMessage = joinDangerSentences([
      copy.highVoice,
      primaryDetail && normalizeDangerText(primaryDetail) !== normalizeDangerText(copy.highVoice)
        ? primaryDetail
        : null,
      environmentDescription &&
      normalizeDangerText(environmentDescription) !== normalizeDangerText(primaryDetail)
        ? environmentDescription
        : null,
    ]);
    return {
      alertType: normalizeAlertTypeValue(primaryCandidate.alertType),
      dangerDetail: primaryDetail,
      dedupeKey: normalizeDangerText(
        `high ${primaryCandidate.alertType} ${primaryDetail} ${environmentDescription}`
      ),
      displayMessage: joinDangerSentences([copy.highLabel, primaryDetail, environmentDescription]),
      environmentDescription,
      label: copy.highLabel,
      severity: 'high',
      spokenMessage: spokenMessage || copy.highVoice,
      summary: environmentDescription || primaryDetail || copy.highVoice,
    };
  }

  if (primaryCandidate?.severity === 'medium') {
    const primaryDetail = primaryCandidate.detail || getPrimaryEnvironmentDangerDetail(result);
    const spokenMessage = joinDangerSentences([
      copy.mediumVoice,
      primaryDetail && normalizeDangerText(primaryDetail) !== normalizeDangerText(copy.mediumVoice)
        ? primaryDetail
        : null,
      environmentDescription &&
      normalizeDangerText(environmentDescription) !== normalizeDangerText(primaryDetail)
        ? environmentDescription
        : null,
    ]);
    return {
      alertType: normalizeAlertTypeValue(primaryCandidate.alertType),
      dangerDetail: primaryDetail,
      dedupeKey: normalizeDangerText(
        `medium ${primaryCandidate.alertType} ${primaryDetail} ${environmentDescription}`
      ),
      displayMessage: joinDangerSentences([copy.mediumLabel, primaryDetail, environmentDescription]),
      environmentDescription,
      label: copy.mediumLabel,
      severity: 'medium',
      spokenMessage: spokenMessage || copy.mediumVoice,
      summary: environmentDescription || primaryDetail || copy.mediumVoice,
    };
  }

  const safeMessage = environmentDescription || buildEnvironmentAnnouncement(result) || copy.lowVoice;
  return {
    alertType: 'environment',
    dangerDetail: '',
    dedupeKey: normalizeDangerText(`low ${safeMessage}`),
    displayMessage: safeMessage,
    environmentDescription: safeMessage,
    label: copy.lowLabel,
    severity: 'low',
    spokenMessage: safeMessage,
    summary: safeMessage,
  };
}

function getDaysRemainingLabel(language: ObjectAnalysisLanguage, days: number): string {
  switch (language) {
    case 'ar':
      return `${days} أيام متبقية.`;
    case 'en':
      return `${days} days remaining.`;
    default:
      return `${days} jours restants.`;
  }
}

function buildExpirySummaryFromBackend(
  response: BackendExpiryResponse['result'],
  language: ObjectAnalysisLanguage,
  t: (key: string, options?: TranslationOptions) => string
): string {
  if (!response) {
    return t('expiry.noDate');
  }

  const spokenMessage = response.spoken_message?.trim();
  const assistantMessage = response.assistant_alert_message?.trim();
  if (spokenMessage) {
    return [spokenMessage, assistantMessage].filter(Boolean).join(' ').trim();
  }

  if (!response.expiry_date_iso) {
    return [t('expiry.noDate'), assistantMessage].filter(Boolean).join(' ').trim();
  }

  const bestGuess = t('expiry.bestGuess', { date: response.expiry_date_iso });
  let fallbackSummary = bestGuess;
  if (response.is_expired === true) {
    fallbackSummary = `${bestGuess}. ${t('expiry.expired')}.`;
  } else if (response.remaining_time_text?.trim()) {
    fallbackSummary = `${bestGuess}. ${response.remaining_time_text.trim()}.`;
  } else if (typeof response.days_remaining === 'number') {
    fallbackSummary = `${bestGuess}. ${getDaysRemainingLabel(language, response.days_remaining)}`;
  } else if (response.is_expired === false) {
    fallbackSummary = `${bestGuess}. ${t('expiry.valid')}.`;
  }

  return [fallbackSummary, assistantMessage].filter(Boolean).join(' ').trim();
}

type ExpirySummaryField =
  | 'assistant'
  | 'current_date'
  | 'expiry_date'
  | 'remaining'
  | 'status';

function getExpirySummaryFieldLabel(
  language: ObjectAnalysisLanguage,
  field: ExpirySummaryField
): string {
  switch (language) {
    case 'ar':
      switch (field) {
        case 'assistant':
          return 'تنبيه المساعد';
        case 'current_date':
          return 'تاريخ اليوم';
        case 'expiry_date':
          return 'تاريخ الصلاحية';
        case 'remaining':
          return 'الوقت المتبقي';
        default:
          return 'الحالة';
      }
    case 'fr':
      switch (field) {
        case 'assistant':
          return "Alerte de l'assistant";
        case 'current_date':
          return "Date d'aujourd'hui";
        case 'expiry_date':
          return "Date d'expiration";
        case 'remaining':
          return 'Temps restant';
        default:
          return 'Statut';
      }
    default:
      switch (field) {
        case 'assistant':
          return 'Assistant alert';
        case 'current_date':
          return 'Current date';
        case 'expiry_date':
          return 'Expiry date';
        case 'remaining':
          return 'Remaining time';
        default:
          return 'Status';
      }
  }
}

function getDetailedDaysRemainingLabel(
  language: ObjectAnalysisLanguage,
  days: number
): string {
  switch (language) {
    case 'ar':
      if (days < 0) {
        return `منتهي الصلاحية منذ ${Math.abs(days)} يوم.`;
      }
      if (days === 0) {
        return 'ينتهي اليوم.';
      }
      return `متبقي ${days} يوم قبل انتهاء الصلاحية.`;
    case 'en':
      if (days < 0) {
        return `Expired ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago.`;
      }
      if (days === 0) {
        return 'Expires today.';
      }
      return `${days} day${days === 1 ? '' : 's'} remaining before expiration.`;
    default:
      if (days < 0) {
        return `Expire depuis ${Math.abs(days)} jour${Math.abs(days) === 1 ? '' : 's'}.`;
      }
      if (days === 0) {
        return "Expire aujourd'hui.";
      }
      return `Il reste ${days} jour${days === 1 ? '' : 's'} avant l'expiration.`;
  }
}

function getExpiryStatusLabel(
  response: BackendExpiryResponse['result'],
  t: (key: string, options?: TranslationOptions) => string
): string {
  switch (response?.status) {
    case 'expired':
      return t('expiry.expired');
    case 'warning':
      return t('expiry.warning');
    case 'safe':
      return t('expiry.valid');
    default:
      return t('expiry.noDate');
  }
}

function getExpiryResultPresentation(
  response: BackendExpiryResponse['result']
): ExpiryResultPresentation {
  switch (response?.status) {
    case 'expired':
      return {
        accentColor: '#F87171',
        badgeBackgroundColor: 'rgba(248, 113, 113, 0.14)',
        badgeBorderColor: 'rgba(248, 113, 113, 0.4)',
        cardBorderColor: 'rgba(248, 113, 113, 0.35)',
        icon: 'exclamation-circle',
        panelBackgroundColor: 'rgba(127, 29, 29, 0.14)',
      };
    case 'warning':
      return {
        accentColor: '#FBBF24',
        badgeBackgroundColor: 'rgba(251, 191, 36, 0.14)',
        badgeBorderColor: 'rgba(251, 191, 36, 0.38)',
        cardBorderColor: 'rgba(251, 191, 36, 0.3)',
        icon: 'hourglass-half',
        panelBackgroundColor: 'rgba(120, 53, 15, 0.14)',
      };
    case 'safe':
      return {
        accentColor: '#34D399',
        badgeBackgroundColor: 'rgba(52, 211, 153, 0.14)',
        badgeBorderColor: 'rgba(52, 211, 153, 0.38)',
        cardBorderColor: 'rgba(52, 211, 153, 0.28)',
        icon: 'check-circle',
        panelBackgroundColor: 'rgba(6, 95, 70, 0.14)',
      };
    default:
      return {
        accentColor: '#8FD8FF',
        badgeBackgroundColor: 'rgba(143, 216, 255, 0.14)',
        badgeBorderColor: 'rgba(143, 216, 255, 0.34)',
        cardBorderColor: 'rgba(143, 216, 255, 0.24)',
        icon: 'calendar-alt',
        panelBackgroundColor: 'rgba(15, 27, 38, 0.94)',
      };
  }
}

function buildExpiryDetailRows(
  response: BackendExpiryResponse['result'],
  language: ObjectAnalysisLanguage,
  t: (key: string, options?: TranslationOptions) => string
): ExpiryDetailRow[] {
  if (!response) {
    return [];
  }

  const rows: ExpiryDetailRow[] = [];
  const expiryDateValue = response.expiry_date_iso?.trim();
  const remainingValue =
    response.remaining_time_text?.trim() ||
    (typeof response.days_remaining === 'number'
      ? getDetailedDaysRemainingLabel(language, response.days_remaining)
      : '');
  const currentDateValue = response.current_date_iso?.trim();
  const assistantValue = response.assistant_alert_message?.trim();

  rows.push({
    key: 'status',
    label: getExpirySummaryFieldLabel(language, 'status'),
    value: getExpiryStatusLabel(response, t),
  });

  if (expiryDateValue) {
    rows.push({
      key: 'expiry_date',
      label: getExpirySummaryFieldLabel(language, 'expiry_date'),
      value: expiryDateValue,
    });
  }

  if (remainingValue) {
    rows.push({
      key: 'remaining',
      label: getExpirySummaryFieldLabel(language, 'remaining'),
      value: remainingValue,
    });
  }

  if (currentDateValue) {
    rows.push({
      key: 'current_date',
      label: getExpirySummaryFieldLabel(language, 'current_date'),
      value: currentDateValue,
    });
  }

  if (assistantValue) {
    rows.push({
      key: 'assistant',
      label: getExpirySummaryFieldLabel(language, 'assistant'),
      value: assistantValue,
    });
  }

  return rows;
}

function buildExpirySpokenSummaryFromBackendV2(
  response: BackendExpiryResponse['result'],
  language: ObjectAnalysisLanguage,
  t: (key: string, options?: TranslationOptions) => string
): string {
  if (!response) {
    return t('expiry.noDate');
  }

  const spokenMessage = response.spoken_message?.trim();
  if (spokenMessage) {
    return spokenMessage;
  }

  if (!response.expiry_date_iso) {
    return t('expiry.noDate');
  }

  const bestGuess = t('expiry.bestGuess', { date: response.expiry_date_iso });
  let fallbackSummary = bestGuess;
  if (response.is_expired === true) {
    fallbackSummary = `${bestGuess}. ${t('expiry.expired')}.`;
  } else if (response.remaining_time_text?.trim()) {
    fallbackSummary = `${bestGuess}. ${response.remaining_time_text.trim()}.`;
  } else if (typeof response.days_remaining === 'number') {
    fallbackSummary = `${bestGuess}. ${getDetailedDaysRemainingLabel(language, response.days_remaining)}`;
  } else if (response.is_expired === false) {
    fallbackSummary = `${bestGuess}. ${t('expiry.valid')}.`;
  }

  return fallbackSummary.trim();
}

function buildExpiryDisplaySummaryFromBackend(
  response: BackendExpiryResponse['result'],
  language: ObjectAnalysisLanguage,
  t: (key: string, options?: TranslationOptions) => string
): string {
  if (!response) {
    return t('expiry.noDate');
  }

  const spokenMessage = response.spoken_message?.trim();
  const assistantMessage = response.assistant_alert_message?.trim();

  if (spokenMessage) {
    return [spokenMessage, assistantMessage].filter(Boolean).join(' ').trim();
  }

  if (!response.expiry_date_iso) {
    return [t('expiry.noDate'), assistantMessage].filter(Boolean).join(' ').trim();
  }

  const bestGuess = t('expiry.bestGuess', { date: response.expiry_date_iso });
  const remainingText =
    response.remaining_time_text?.trim() ||
    (typeof response.days_remaining === 'number'
      ? getDetailedDaysRemainingLabel(language, response.days_remaining)
      : '');
  const summary = response.is_expired === true
    ? t('expiry.expired')
    : remainingText || (response.is_expired === false ? t('expiry.valid') : getExpiryStatusLabel(response, t));
  const sections = [
    bestGuess,
    summary,
    assistantMessage || null,
  ];

  return sections.filter(Boolean).join(' ').trim() || t('expiry.noDate');
}

function getCurrentDateIsoString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isBackendConnectivityError(error: unknown): boolean {
  if (!(error instanceof Error) || !error.message) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes('unable to reach the backend') ||
    message.includes('network request failed') ||
    message.includes('failed to fetch') ||
    message.includes('fetch failed') ||
    message.includes('network error')
  );
}

function getExpiryBackendUnavailableMessage(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return 'تحليل تاريخ الصلاحية غير متاح حاليا. تحقق من الاتصال ثم حاول مرة أخرى.';
    case 'fr':
      return "L'analyse de la date d'expiration est indisponible pour le moment. Verifiez la connexion et reessayez.";
    default:
      return 'Expiry analysis is unavailable right now. Check the connection and try again.';
  }
}

function buildFrontendExpiryResult(
  spokenMessage: string,
  detectionSource: string
): BackendExpiryResult {
  return {
    all_dates: [],
    assistant_alert_message: null,
    assistant_alert_required: false,
    assistant_alert_sent: false,
    assistant_alert_status: 'not_requested',
    current_date_iso: getCurrentDateIsoString(),
    days_remaining: null,
    detection_source: detectionSource,
    expiry_date_iso: null,
    is_expired: null,
    paired_assistant_count: 0,
    remaining_time_text: null,
    retry_hint: null,
    risk_level: 'UNKNOWN',
    spoken_message: spokenMessage,
    status: 'unknown',
    vibration_mode: 'none',
  };
}

function getExpiryManualCaptureHint(
  language: ObjectAnalysisLanguage,
  allowTapAnywhereCapture: boolean
): string {
  switch (language) {
    case 'ar':
      return 'ثبت الكاميرا. سيتم التقاط تاريخ الصلاحية تلقائيا.';
    case 'fr':
      return allowTapAnywhereCapture
        ? "Pointez la camera vers la date d'expiration, puis touchez l'ecran pour capturer."
        : "Pointez la camera vers la date d'expiration, puis appuyez sur le bouton pour capturer.";
    default:
      return allowTapAnywhereCapture
        ? 'Point at the expiry date, then tap the screen to capture.'
        : 'Point at the expiry date, then press the capture button.';
  }
}

function getExpiryAutoCaptureHint(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return 'وجه الكاميرا نحو تاريخ الصلاحية أو عبارة EXP. سيجري التطبيق فحصا تلقائيا، ويمكنك الضغط على الشاشة لإعادة الفحص.';
    case 'fr':
      return "Pointez la camera vers la date d'expiration ou la mention EXP, puis capturez manuellement.";
    default:
      return 'Point the camera at the expiry label or EXP text, then capture manually.';
  }
}

function getExpiryManualCaptureHintV2(
  language: ObjectAnalysisLanguage,
  allowTapAnywhereCapture: boolean
): string {
  switch (language) {
    case 'ar':
      return allowTapAnywhereCapture
        ? 'ÙˆØ¬Ù‡ Ø§Ù„ÙƒØ§Ù…ÙŠØ±Ø§ Ù†Ø­Ùˆ ØªØ§Ø±ÙŠØ® Ø§Ù„ØµÙ„Ø§Ø­ÙŠØ© Ø£Ùˆ Ø¹Ø¨Ø§Ø±Ø© EXPØŒ Ø«Ù… Ø§Ø¶ØºØ· Ø¹Ù„Ù‰ Ø§Ù„Ø´Ø§Ø´Ø© Ù„Ù„Ø§Ù„ØªÙ‚Ø§Ø· ÙŠØ¯ÙˆÙŠØ§.'
        : 'ÙˆØ¬Ù‡ Ø§Ù„ÙƒØ§Ù…ÙŠØ±Ø§ Ù†Ø­Ùˆ ØªØ§Ø±ÙŠØ® Ø§Ù„ØµÙ„Ø§Ø­ÙŠØ© Ø£Ùˆ Ø¹Ø¨Ø§Ø±Ø© EXPØŒ Ø«Ù… Ø§Ø¶ØºØ· Ø²Ø± Ø§Ù„Ø§Ù„ØªÙ‚Ø§Ø· Ù„Ø¨Ø¯Ø¡ Ø§Ù„ØªØ­Ù„ÙŠÙ„.';
    case 'fr':
      return allowTapAnywhereCapture
        ? "Pointez la camera vers la date d'expiration ou la mention EXP, puis touchez l'ecran pour capturer manuellement."
        : "Pointez la camera vers la date d'expiration ou la mention EXP, puis appuyez sur le bouton pour capturer manuellement.";
    default:
      return allowTapAnywhereCapture
        ? 'Point the camera at the expiry date or EXP text, then tap the screen to capture manually.'
        : 'Point the camera at the expiry date or EXP text, then press the capture button to capture manually.';
  }
}

function getOcrManualCaptureHintV2(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return '\u0648\u062c\u0647 \u0627\u0644\u0643\u0627\u0645\u064a\u0631\u0627 \u0646\u062d\u0648 \u0627\u0644\u0646\u0635\u060c \u062b\u0645 \u0627\u0636\u063a\u0637 \u0632\u0631 \u0627\u0644\u062a\u0642\u0627\u0637 \u0644\u0628\u062f\u0621 \u0627\u0644\u0642\u0631\u0627\u0621\u0629.';
    case 'fr':
      return "Pointez la camera vers le texte, puis appuyez sur le bouton pour capturer et lire.";
    default:
      return 'Point the camera at the text, then press the capture button to capture and read.';
  }
}

function getObjectAnalysisManualHintV2(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return 'ÙˆØ¬Ù‡ Ø§Ù„ÙƒØ§Ù…ÙŠØ±Ø§ Ù†Ø­Ùˆ Ø§Ù„Ø·Ø±ÙŠÙ‚ Ø£Ùˆ Ø§Ù„Ù…Ø´Ù‡Ø¯ Ø£Ù…Ø§Ù…ÙƒØŒ Ø«Ù… Ø§Ù„ØªÙ‚Ø· ØµÙˆØ±Ø© ÙŠØ¯ÙˆÙŠØ§ Ù„ØªØ­Ù„ÙŠÙ„ Ø§Ù„Ø¹ÙˆØ§Ø¦Ù‚ ÙˆØ§Ù„Ù…Ø®Ø§Ø·Ø±.';
    case 'fr':
      return "Pointez la camera vers l'avant ou vers la scene a analyser, puis capturez manuellement pour decrire les objets et les dangers.";
    default:
      return 'Point the camera ahead or at the scene you want to analyze, then capture manually to describe objects and dangers.';
  }
}

export default function CameraScanner({
  captureOnAnyTapOverride,
  forcedMode,
}: CameraScannerProps = {}) {
  const { t } = useTranslation();
  const params = useLocalSearchParams<CameraScannerParams>();
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const settingsLanguage = useSettingsStore((state) => state.settings.language);
  const settingsMode = useSettingsStore((state) => state.settings.mode);
  const fontScale = useSettingsStore((state) => state.settings.font_scale);
  const highContrast = useSettingsStore((state) => state.settings.high_contrast);
  const colorTheme = useSettingsStore((state) => state.settings.color_theme);
  const analysisLanguage = normalizeObjectAnalysisLanguage(
    getSingleParamValue(params.language),
    settingsLanguage
  );
  const analysisUserProfile = normalizeObjectAnalysisProfile(
    getSingleParamValue(params.userProfile),
    settingsMode
  );
  const scannerMode = forcedMode ?? getScannerMode(params.mode);
  const isOcrMode = scannerMode === 'ocr';
  const isObjectAnalysisMode = scannerMode === 'object_analysis';
  const isExpiryCheckMode = scannerMode === 'expiry_check';
  const isLowVisionMode = analysisUserProfile === 'low_vision';
  const isLowVisionObjectAnalysisResult = isObjectAnalysisMode && isLowVisionMode;
  const lowVisionPalette = useMemo(
    () => getLowVisionPalette(highContrast, colorTheme),
    [colorTheme, highContrast]
  );
  const lowVisionVisualScale = useMemo(
    () => getLowVisionVisualScale(fontScale),
    [fontScale]
  );
  const expiryResultScale = isLowVisionMode ? lowVisionVisualScale : fontScale;
  const allowTapAnywhereCapture =
    typeof captureOnAnyTapOverride === 'boolean'
      ? captureOnAnyTapOverride
      : getSingleParamValue(params.captureOnAnyTap) != null
        ? getBooleanParamValue(params.captureOnAnyTap)
        : isObjectAnalysisMode;
  const supportsDetailedLongPress = isVisionApiConfigured() && !isObjectAnalysisMode && !isExpiryCheckMode;
  const capturePictureProfile = useMemo(
    () =>
      isOcrMode || isExpiryCheckMode
        ? 'ocr'
        : isObjectAnalysisMode
          ? 'environment_realtime'
          : 'balanced',
    [isExpiryCheckMode, isObjectAnalysisMode, isOcrMode]
  );
  const environmentAnalysisMode: EnvironmentAnalysisMode = 'realtime';
  const screenTitle = isObjectAnalysisMode
    ? t('home.objectAnalysis')
    : isExpiryCheckMode
      ? t('expiry.title')
      : t('ocr.title');
  const lowVisionResultLabel = isObjectAnalysisMode ? t('scene.descriptionLabel') : screenTitle;
  const processingLabel = t('camera.analyzing');
  const idleGuidanceLabel = allowTapAnywhereCapture
    ? t('camera.tapAnywhereToCapture')
    : t('camera.goodFrame');
  const idleGuidanceSubtext = isObjectAnalysisMode
    ? allowTapAnywhereCapture
      ? t('camera.captureAnywhereHint')
      : getObjectAnalysisManualHintV2(analysisLanguage)
    : isExpiryCheckMode
      ? getExpiryManualCaptureHintV2(analysisLanguage, allowTapAnywhereCapture)
      : allowTapAnywhereCapture
        ? supportsDetailedLongPress
          ? `${t('camera.captureAnywhereHint')} ${getLongPressFullAnalysisHint(analysisLanguage)}`
          : t('camera.captureAnywhereHint')
        : getOcrManualCaptureHintV2(analysisLanguage);
  const captureAccessibilityLabel = isObjectAnalysisMode
    ? allowTapAnywhereCapture
      ? t('camera.doubleTapToCapture')
      : t('camera.capture')
    : isExpiryCheckMode
      ? allowTapAnywhereCapture
        ? t('camera.doubleTapToCapture')
        : t('camera.capture')
    : allowTapAnywhereCapture
      ? t('camera.doubleTapToCapture')
      : t('camera.capture');
  const emptyResultMessage = isObjectAnalysisMode
    ? t('scene.noObjects')
    : isExpiryCheckMode
      ? t('expiry.noDate')
      : t('ocr.noText');
  const ocrRecapturePrompt = t('ocr.recapturePrompt');
  const [permission, requestPermission] = useCameraPermissions();
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [isTapCaptureArmed, setIsTapCaptureArmed] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [scannerState, setScannerState] = useState<ScannerState>('camera');
  const [detectedText, setDetectedText] = useState('');
  const [detectedTextLanguageHint, setDetectedTextLanguageHint] = useState<string | null>(null);
  const [expiryResultDetails, setExpiryResultDetails] = useState<BackendExpiryResult | null>(null);
  const [dangerState, setDangerState] = useState<EnvironmentDangerState | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [cameraPictureSize, setCameraPictureSize] = useState<string | null>(null);
  const cameraRef = useRef<CameraView>(null);
  const captureGestureLockRef = useRef(false);
  const isProcessingRef = useRef(false);
  const requestAbortRef = useRef<AbortController | null>(null);
  const speechRequestIdRef = useRef(0);
  const lastLiveSpeechRef = useRef<{ at: number; message: string }>({ at: 0, message: '' });
  const lastRiskLevelRef = useRef<EnvironmentRiskLevel>('none');
  const lastDangerSeverityRef = useRef<EnvironmentDangerSeverity>('low');
  const lastAssistantAlertRef = useRef<{ at: number; key: string } | null>(null);
  const lastEmergencyEscalationRef = useRef<{ at: number; key: string } | null>(null);
  const supportsUnifiedAnalysis = isVisionApiConfigured();
  const sanitizedAccessToken = getSanitizedAccessToken(accessToken);
  const hasAuthenticatedIdentity =
    authHydrated && isAuthenticated && Boolean(sanitizedAccessToken);
  const isShowingExpiryResult =
    isExpiryCheckMode && scannerState === 'result' && Boolean(expiryResultDetails);
  const expirySummaryText = useMemo(
    () =>
      expiryResultDetails
        ? buildExpirySummaryFromBackend(expiryResultDetails, analysisLanguage, t).trim()
        : '',
    [analysisLanguage, expiryResultDetails, t]
  );
  const expiryDetailRows = useMemo(
    () => buildExpiryDetailRows(expiryResultDetails ?? undefined, analysisLanguage, t),
    [analysisLanguage, expiryResultDetails, t]
  );
  const expiryResultPresentation = useMemo(
    () => getExpiryResultPresentation(expiryResultDetails ?? undefined),
    [expiryResultDetails]
  );
  const expiryResultLatestUpdate = expiryResultDetails?.current_date_iso?.trim() || null;
  const expiryResultDate = expiryResultDetails?.expiry_date_iso?.trim() || null;
  const expiryPrimaryTextColor = isLowVisionMode ? lowVisionPalette.textPrimary : TEXT_PRIMARY;
  const expirySecondaryTextColor = isLowVisionMode ? lowVisionPalette.textSecondary : TEXT_SECONDARY;
  const expiryRowBackgroundColor = isLowVisionMode
    ? lowVisionPalette.surface
    : 'rgba(255, 255, 255, 0.03)';
  const expiryRowBorderColor = isLowVisionMode
    ? withAlpha(lowVisionPalette.borderStrong, '55')
    : 'rgba(255, 255, 255, 0.08)';
  const expiryCardBackgroundColor = isLowVisionMode
    ? lowVisionPalette.surfaceRaised
    : expiryResultPresentation.panelBackgroundColor;
  const expiryCardBorderColor = isLowVisionMode
    ? lowVisionPalette.borderStrong
    : expiryResultPresentation.cardBorderColor;
  useEffect(() => {
    if (!permission) {
      return;
    }

    if (!permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
  }, [permission, requestPermission]);

  useEffect(() => {
    if (permission?.granted && scannerState === 'camera') {
      void speak(idleGuidanceLabel, analysisLanguage);
    }
  }, [analysisLanguage, idleGuidanceLabel, permission?.granted, scannerState]);

  useEffect(() => {
    if (!allowTapAnywhereCapture || !isCameraReady || scannerState !== 'camera') {
      setIsTapCaptureArmed(false);
      return;
    }

    setIsTapCaptureArmed(false);
    const timeoutId = setTimeout(() => {
      setIsTapCaptureArmed(true);
    }, TAP_CAPTURE_ARM_DELAY_MS);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [allowTapAnywhereCapture, isCameraReady, scannerState]);

  useEffect(() => {
    return () => {
      captureGestureLockRef.current = false;
      isProcessingRef.current = false;
      requestAbortRef.current?.abort();
      speechRequestIdRef.current += 1;
      stopHapticVibration();
      stopSpeaking();
    };
  }, []);

  const resetScanner = useCallback(() => {
    setDetectedText('');
    setDetectedTextLanguageHint(null);
    setExpiryResultDetails(null);
    setDangerState(null);
    setFeedbackMessage(null);
    captureGestureLockRef.current = false;
    isProcessingRef.current = false;
    lastLiveSpeechRef.current = { at: 0, message: '' };
    lastRiskLevelRef.current = 'none';
    lastDangerSeverityRef.current = 'low';
    lastAssistantAlertRef.current = null;
    lastEmergencyEscalationRef.current = null;
    stopHapticVibration();
    setIsProcessing(false);
    setScannerState('camera');
  }, []);

  const speakDetectedText = useCallback(
    async (text: string, languageHint?: string | null) => {
      if (!text.trim()) {
        return;
      }

      const requestId = speechRequestIdRef.current + 1;
      speechRequestIdRef.current = requestId;
      stopSpeaking();
      const speechLanguage = resolveSpeechLocaleForText(
        text,
        languageHint || analysisLanguage,
        settingsLanguage
      );
      const baseSpeechConfig = getImmediateSpeechVoiceConfig(analysisLanguage, settingsLanguage);
      void primeSpeechVoiceConfig(analysisLanguage, settingsLanguage);

      if (requestId !== speechRequestIdRef.current) {
        return;
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeoutId);
          resolve();
        };
        const timeoutId = setTimeout(finish, getSpeechCompletionTimeoutMs(text));

        try {
          Speech.speak(text, {
            language: speechLanguage || baseSpeechConfig.locale,
            pitch: 1.05,
            rate: Platform.OS === 'android' ? 0.92 : 0.88,
            volume: 1,
            onDone: finish,
            onError: finish,
            onStopped: finish,
          });
        } catch {
          finish();
        }
      });
    },
    [analysisLanguage, settingsLanguage]
  );

  const speakDetectedTextInBackground = useCallback(
    (text: string, languageHint?: string | null) => {
      void speakDetectedText(text, languageHint).catch(() => undefined);
    },
    [speakDetectedText]
  );

  const readDetectedText = useCallback(async () => {
    if (!detectedText.trim()) {
      return;
    }

    await hapticFeedback('light');
    await speakDetectedText(detectedText, detectedTextLanguageHint);
  }, [detectedText, detectedTextLanguageHint, speakDetectedText]);

  const announceEnvironmentResult = useCallback(
    async (
      nextDangerState: EnvironmentDangerState,
      options?: {
        force?: boolean;
        liveRefresh?: boolean;
      }
    ) => {
      const message = nextDangerState.spokenMessage.trim();
      if (!message) {
        return;
      }

      const now = Date.now();
      const lastSpeech = lastLiveSpeechRef.current;
      const riskRank =
        nextDangerState.severity === 'high'
          ? 3
          : nextDangerState.severity === 'medium'
            ? 2
            : 0;
      const cooldown =
        riskRank >= 3
          ? LIVE_DANGER_SPEECH_COOLDOWN_MS
          : riskRank === 2
            ? LIVE_WARNING_SPEECH_COOLDOWN_MS
            : LIVE_SAFE_SPEECH_COOLDOWN_MS;
      const isDuplicate = lastSpeech.message === message;
      const isLiveRefresh = options?.liveRefresh ?? false;

      if (!options?.force) {
        if (isDuplicate && now - lastSpeech.at < LIVE_REPEAT_ALERT_COOLDOWN_MS) {
          return;
        }

        if (isLiveRefresh && !isDuplicate && now - lastSpeech.at < cooldown) {
          return;
        }
      }

      lastLiveSpeechRef.current = { at: now, message };
      speakDetectedTextInBackground(message);
    },
    [speakDetectedTextInBackground]
  );

  const collectLiveDangerLocation = useCallback(async () => {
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
  }, []);

  const maybeNotifyAssistant = useCallback(
    async (
      nextDangerState: EnvironmentDangerState
    ): Promise<string | null> => {
      if (nextDangerState.severity !== 'medium' && nextDangerState.severity !== 'high') {
        return null;
      }

      const now = Date.now();
      const previousAlert = lastAssistantAlertRef.current;
      if (
        previousAlert?.key === nextDangerState.dedupeKey &&
        now - previousAlert.at < LIVE_ASSISTANT_ALERT_SAME_KEY_COOLDOWN_MS
      ) {
        return null;
      }

      if (
        previousAlert &&
        previousAlert.key !== nextDangerState.dedupeKey &&
        now - previousAlert.at < LIVE_ASSISTANT_ALERT_ANY_KEY_COOLDOWN_MS
      ) {
        return null;
      }

      lastAssistantAlertRef.current = {
        at: now,
        key: nextDangerState.dedupeKey,
      };

      try {
        const detectedAtIso = new Date().toISOString();
        const location = await collectLiveDangerLocation();
        const response = await sendNavigationDangerAlert({
          accuracy: location.accuracy,
          hazard_type: nextDangerState.alertType,
          latitude: location.latitude,
          longitude: location.longitude,
          message: buildDangerAlertPayloadMessage(nextDangerState, detectedAtIso),
          risk_level: nextDangerState.severity === 'high' ? 'HIGH' : 'MEDIUM',
          trigger_source: 'hazard',
        });

        return response.assistant_alert_sent
          ? getEnvironmentDangerCopy(analysisLanguage).assistantNotified
          : null;
      } catch {
        return null;
      }
    },
    [analysisLanguage, collectLiveDangerLocation]
  );

  const maybeTriggerDangerEmergency = useCallback(
    async (
      nextDangerState: EnvironmentDangerState
    ): Promise<string | null> => {
      if (nextDangerState.severity !== 'high') {
        return null;
      }

      const appState = useAppStore.getState();
      const activeSession = appState.activeSession;
      const hasActiveEmergencySession =
        appState.isEmergencyActive ||
        (activeSession?.session_type === 'emergency' &&
          !['ended', 'cancelled'].includes(activeSession.status));
      if (hasActiveEmergencySession) {
        return null;
      }

      const now = Date.now();
      const previousEmergency = lastEmergencyEscalationRef.current;
      if (
        previousEmergency?.key === nextDangerState.dedupeKey &&
        now - previousEmergency.at < LIVE_EMERGENCY_REPEAT_COOLDOWN_MS
      ) {
        return null;
      }

      lastEmergencyEscalationRef.current = {
        at: now,
        key: nextDangerState.dedupeKey,
      };

      try {
        const detectedAtIso = new Date().toISOString();
        const response = await triggerEmergency({
          alertType: 'hazard',
          message: buildDangerAlertPayloadMessage(nextDangerState, detectedAtIso),
          navigate: true,
          riskLevel: 'HIGH',
          triggerSource: 'hazard',
        });

        return response?.paired_assistant_count
          ? getEnvironmentDangerCopy(analysisLanguage).emergencyCallStarted
          : null;
      } catch {
        return null;
      }
    },
    [analysisLanguage]
  );

  const applyEnvironmentHaptics = useCallback(
    async (
      nextDangerState: EnvironmentDangerState,
      options?: {
        liveRefresh?: boolean;
      }
    ) => {
      const previousSeverity = lastDangerSeverityRef.current;
      lastDangerSeverityRef.current = nextDangerState.severity;

      if (nextDangerState.severity === 'high') {
        if (previousSeverity !== 'high') {
          await playFiniteEnvironmentHaptics(
            LIVE_HIGH_DANGER_VIBRATION_PATTERN,
            Haptics.ImpactFeedbackStyle.Heavy
          );
        }
        return;
      }

      stopHapticVibration();

      if (nextDangerState.severity === 'medium') {
        if (!options?.liveRefresh || previousSeverity !== 'medium') {
          await playFiniteEnvironmentHaptics(
            LIVE_MEDIUM_DANGER_VIBRATION_PATTERN,
            Haptics.ImpactFeedbackStyle.Medium
          );
        }
        return;
      }

      if (Platform.OS !== 'web') {
        Vibration.cancel();
      }
    },
    []
  );

  const applyExpiryHaptics = useCallback(
    async (expiryResult: BackendExpiryResponse['result'] | undefined) => {
      const expiryStatus = expiryResult?.status ?? 'unknown';
      const vibrationMode = expiryResult?.vibration_mode ?? 'none';

      if (vibrationMode === 'continuous' || expiryStatus === 'expired') {
        await hapticVibrateExact(LIVE_EXPIRY_DANGER_VIBRATION_PATTERN, 'heavy');
        return;
      }

      stopHapticVibration();

      if (vibrationMode === 'warning_pulse' || expiryStatus === 'warning') {
        await hapticVibrateExact(LIVE_EXPIRY_WARNING_VIBRATION_PATTERN, 'medium');
        return;
      }
    },
    []
  );

  const handleCameraReady = useCallback(() => {
    setIsCameraReady(true);
    void resolveCameraPictureSize(cameraRef.current, capturePictureProfile).then((pictureSize) => {
      if (!pictureSize) {
        return;
      }

      setCameraPictureSize((current) => (current === pictureSize ? current : pictureSize));
    });
  }, [capturePictureProfile]);

  const handleCameraMountError = useCallback(
    (event: CameraMountError) => {
      const message = event.message || t('common.error');
      setIsCameraReady(false);
      setFeedbackMessage(message);
      setScannerState('error');
    },
    [t]
  );

  const handleOpenSettings = useCallback(async () => {
    await hapticFeedback('light');
    try {
      await Linking.openSettings();
    } catch {
      await speak(t('permissions.required'), analysisLanguage);
    }
  }, [analysisLanguage, t]);

  const handleCapture = useCallback(async (options: HandleCaptureOptions = {}) => {
    if (isProcessingRef.current) {
      return;
    }

    if (!cameraRef.current) {
      return;
    }

    if (!isCameraReady) {
      return;
    }

    const camera = cameraRef.current;
    if (!camera) {
      return;
    }

    let photo: CameraCapturedPicture | undefined;
    let processingAnnouncementTimeout: ReturnType<typeof setTimeout> | null = null;

    try {
      const captureAnalysisMode = options.analysisMode ?? 'selected_mode';
      const isUnifiedAnalysisCapture =
        captureAnalysisMode === 'everything' && supportsUnifiedAnalysis;
      const isOcrCapture = !isUnifiedAnalysisCapture && !isObjectAnalysisMode && !isExpiryCheckMode;
      const isLiveObjectAnalysisCapture = isObjectAnalysisMode && !isUnifiedAnalysisCapture;
      const shouldCaptureBase64 = isUnifiedAnalysisCapture;
      const expirySpeed = options.expirySpeed ?? (isExpiryCheckMode ? 'realtime' : 'balanced');
      if (!options.skipSpeechReset) {
        stopSpeaking();
      }
      if (!isLiveObjectAnalysisCapture || !options.backgroundLiveAnalysis) {
        setFeedbackMessage(null);
        if (!isLiveObjectAnalysisCapture) {
          setDangerState(null);
        }
      }
      if (!isLiveObjectAnalysisCapture) {
        setDetectedText('');
        setDetectedTextLanguageHint(null);
        setExpiryResultDetails(null);
      }
      isProcessingRef.current = true;
      setIsProcessing(true);
      if (!options.skipPreCaptureHaptic) {
        await hapticFeedback('medium');
      }

      photo = await camera.takePictureAsync({
        base64: shouldCaptureBase64,
        quality: isOcrCapture
          ? OCR_CAPTURE_QUALITY
          : isLiveObjectAnalysisCapture
            ? OBJECT_ANALYSIS_CAPTURE_QUALITY
            : isExpiryCheckMode
              ? EXPIRY_CAPTURE_QUALITY
            : DEFAULT_CAPTURE_QUALITY,
        // OCR prefers Expo's processed output so the uploaded image keeps the expected
        // orientation for the backend pipeline.
        skipProcessing: !isUnifiedAnalysisCapture && !isOcrCapture && !isExpiryCheckMode,
      });

      if (!options.skipProcessingAnnouncement && !isOcrCapture && !isExpiryCheckMode) {
        processingAnnouncementTimeout = setTimeout(() => {
          void speak(processingLabel, analysisLanguage).catch(() => undefined);
        }, 0);
      }

      requestAbortRef.current?.abort();
      const controller = new AbortController();
      requestAbortRef.current = controller;
      let resultText = '';
      let spokenResultText = '';
      let expiryResult: BackendExpiryResponse['result'] | undefined;
      let nextExpiryResultDetails: BackendExpiryResult | null = null;
      let resultLanguageHint: string | null = isOcrMode ? 'auto' : analysisLanguage;
      let shouldApplySuccessHaptic = true;
      let shouldSpeakResultAtEnd = true;

      if (isUnifiedAnalysisCapture) {
        const base64 = getBase64FromPhoto(photo);
        if (!base64) {
          throw new Error('Captured image could not be encoded.');
        }

        const mimeType = getMimeType(photo);
        const result = await analyzeEverything(base64, {
          language: analysisLanguage,
          mimeType,
          signal: controller.signal,
          userProfile: analysisUserProfile,
        });
        resultText = result.summary;
      } else if (isObjectAnalysisMode) {
        const result = await analyzeEnvironmentCapture({
          analysisMode: environmentAnalysisMode,
          fileUri: photo.uri,
          language: analysisLanguage,
          mimeType: getMimeType(photo),
          signal: controller.signal,
          userProfile: analysisUserProfile,
        });

        const nextDangerState = buildEnvironmentDangerState(result, analysisLanguage);
        const environmentDescriptionText =
          buildEnvironmentDescriptionText(result) ||
          result.summary.trim() ||
          result.spokenAlert.trim();
        setDangerState(nextDangerState);
        setFeedbackMessage(nextDangerState.displayMessage);
        resultText = environmentDescriptionText;

        lastRiskLevelRef.current = result.riskLevel;
        shouldApplySuccessHaptic = false;
        shouldSpeakResultAtEnd = false;
        const hapticsPromise = applyEnvironmentHaptics(nextDangerState, {
          liveRefresh: options.backgroundLiveAnalysis,
        });
        await announceEnvironmentResult(nextDangerState, {
          force: options.forceSpeech,
          liveRefresh: options.backgroundLiveAnalysis,
        });
        const [assistantStatus, emergencyStatus] = await Promise.all([
          maybeNotifyAssistant(nextDangerState),
          maybeTriggerDangerEmergency(nextDangerState),
        ]);
        await hapticsPromise;
        if (assistantStatus || emergencyStatus) {
          setFeedbackMessage(
            joinDangerSentences([
              nextDangerState.displayMessage,
              assistantStatus,
              emergencyStatus,
            ])
          );
        }
        if (!isLowVisionMode) {
          return;
        }
      } else if (isExpiryCheckMode) {
        const isCapturedImageReady = await waitForCapturedImageToPersist(photo.uri);
        if (!isCapturedImageReady) {
          const recaptureMessage = getExpiryManualCaptureHintV2(
            analysisLanguage,
            allowTapAnywhereCapture
          );
          setFeedbackMessage(recaptureMessage);
          setScannerState('empty');
          await hapticFeedback('warning');
          speakDetectedTextInBackground(recaptureMessage);
          return;
        }

        try {
          const data = await api.uploadFile<BackendExpiryResponse>('/ai/expiry', photo.uri, 'file', {
            language: analysisLanguage,
            speed: expirySpeed,
          });
          if (!data.ok) {
            throw new Error(data.message || t('common.error'));
          }
          expiryResult = data.result;
        } catch (expiryError) {
          if (!isBackendConnectivityError(expiryError)) {
            throw expiryError;
          }

          expiryResult =
            buildFrontendExpiryResult(
              getExpiryBackendUnavailableMessage(analysisLanguage),
              'backend-unavailable'
            );
        }
        nextExpiryResultDetails = expiryResult ?? null;
        resultText = buildExpiryDisplaySummaryFromBackend(expiryResult, analysisLanguage, t).trim();
        spokenResultText = buildExpirySpokenSummaryFromBackendV2(
          expiryResult,
          analysisLanguage,
          t
        ).trim();
      } else {
        const isCapturedImageReady = await waitForCapturedImageToPersist(photo.uri);
        if (!isCapturedImageReady) {
          setFeedbackMessage(ocrRecapturePrompt);
          setScannerState('empty');
          await hapticFeedback('warning');
          speakDetectedTextInBackground(ocrRecapturePrompt);
          return;
        }

        const data = await api.uploadFile<BackendOcrResponse>('/ai/ocr', photo.uri, 'file', {
          // Matching the OCR profile to the active app language keeps the fast path small.
          language: analysisLanguage,
          speed: 'realtime',
        });
        if (!data.ok) {
          throw new Error(data.message || t('common.error'));
        }

        let recognizedText = getReadableOcrText(data);

        if (!recognizedText) {
          setFeedbackMessage(ocrRecapturePrompt);
          setScannerState('empty');
          await hapticFeedback('warning');
          speakDetectedTextInBackground(ocrRecapturePrompt);
          return;
        }

        resultText = recognizedText;
        resultLanguageHint = 'auto';
      }

      if (!resultText.trim()) {
        if (isObjectAnalysisMode) {
          setFeedbackMessage(emptyResultMessage);
          await hapticFeedback('warning');
          const fallbackDangerState = buildEnvironmentDangerState(
            {
              hazards: [],
              model: 'fallback',
              objects: [],
              obstacles: [],
              provider: 'gemini',
              recommendedAction: '',
              riskLevel: 'none',
              spokenAlert: emptyResultMessage,
              summary: emptyResultMessage,
            },
            analysisLanguage
          );
          setDangerState(fallbackDangerState);
          if (isLowVisionMode) {
            setDetectedText(
              buildEnvironmentDescriptionText({
                hazards: [],
                model: 'fallback',
                objects: [],
                obstacles: [],
                provider: 'gemini',
                recommendedAction: '',
                riskLevel: 'none',
                spokenAlert: emptyResultMessage,
                summary: emptyResultMessage,
              }) || fallbackDangerState.spokenMessage.trim() || emptyResultMessage
            );
            setScannerState('camera');
          }
          await announceEnvironmentResult(fallbackDangerState, {
            force: options.forceSpeech,
            liveRefresh: options.backgroundLiveAnalysis,
          });
          return;
        }

        if (isExpiryCheckMode) {
          const fallbackMessage =
            spokenResultText ||
            buildExpirySummaryFromBackend(expiryResult, analysisLanguage, t).trim() ||
            emptyResultMessage;
          setFeedbackMessage(fallbackMessage);
          setScannerState('empty');
          await hapticFeedback('warning');
          speakDetectedTextInBackground(fallbackMessage);
          return;
        }

        setFeedbackMessage(ocrRecapturePrompt);
        setScannerState('empty');
        await hapticFeedback('warning');
        speakDetectedTextInBackground(ocrRecapturePrompt);
        return;
      }

      setDetectedTextLanguageHint(resultLanguageHint);
      setDetectedText(resultText);
      if (isExpiryCheckMode) {
        setExpiryResultDetails(nextExpiryResultDetails);
      }
      setScannerState(isLowVisionObjectAnalysisResult ? 'camera' : 'result');
      if (isExpiryCheckMode) {
        await applyExpiryHaptics(expiryResult);
        await speakDetectedText(spokenResultText || resultText, resultLanguageHint);
        return;
      }
      if (shouldApplySuccessHaptic) {
        await hapticFeedback('success');
      }
      if (shouldSpeakResultAtEnd) {
        await speakDetectedText(resultText, resultLanguageHint);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }

      const message =
        error instanceof VisionApiError && error.code === 'missing_api_key'
            ? t('ocr.apiKeyMissing')
            : error instanceof VisionApiError && error.code === 'invalid_api_key'
            ? t('ocr.apiKeyInvalid')
            : error instanceof VisionApiError && error.code === 'quota_exceeded'
              ? t('camera.tooManyRequests')
            : error instanceof VisionApiError && error.code === 'invalid_response'
              ? error.message
            : error instanceof Error && error.message
              ? error.message
              : t('common.error');

      setFeedbackMessage(message);
      if (isObjectAnalysisMode) {
        stopHapticVibration();
        await hapticFeedback('error');
        speakDetectedTextInBackground(message);
        return;
      }

      setScannerState('error');
      await hapticFeedback('error');
      speakDetectedTextInBackground(message);
    } finally {
      if (processingAnnouncementTimeout) {
        clearTimeout(processingAnnouncementTimeout);
      }
      isProcessingRef.current = false;
      setIsProcessing(false);
      requestAbortRef.current = null;
      cleanupCapturedFile(photo?.uri);
    }
  }, [
    announceEnvironmentResult,
    applyEnvironmentHaptics,
    applyExpiryHaptics,
    emptyResultMessage,
    environmentAnalysisMode,
    isCameraReady,
    isExpiryCheckMode,
    isLowVisionMode,
    isObjectAnalysisMode,
    analysisLanguage,
    analysisUserProfile,
    maybeNotifyAssistant,
    maybeTriggerDangerEmergency,
    ocrRecapturePrompt,
    processingLabel,
    speakDetectedText,
    speakDetectedTextInBackground,
    supportsUnifiedAnalysis,
    t,
  ]);

  const handleAnyTapCapture = useCallback(async () => {
    if (
      !allowTapAnywhereCapture ||
      !isTapCaptureArmed ||
      captureGestureLockRef.current ||
      isProcessingRef.current ||
      !isCameraReady
    ) {
      return;
    }

    captureGestureLockRef.current = true;

    try {
      stopSpeaking();

      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {
        // Direct haptic confirmation is best-effort.
      }

      void speak(t('camera.capturing'), analysisLanguage);
      await handleCapture({
        forceSpeech: isObjectAnalysisMode,
        skipPreCaptureHaptic: true,
        skipProcessingAnnouncement: true,
        skipSpeechReset: true,
      });
    } finally {
      captureGestureLockRef.current = false;
    }
  }, [
    allowTapAnywhereCapture,
    analysisLanguage,
    handleCapture,
    isCameraReady,
    isObjectAnalysisMode,
    isTapCaptureArmed,
    t,
  ]);

  const handlePrimaryCapture = useCallback(async () => {
    if (captureGestureLockRef.current || isProcessingRef.current || !isCameraReady) {
      return;
    }

    captureGestureLockRef.current = true;

    try {
      await handleCapture({
        forceSpeech: isObjectAnalysisMode,
        expirySpeed: isExpiryCheckMode ? 'realtime' : undefined,
      });
    } finally {
      captureGestureLockRef.current = false;
    }
  }, [handleCapture, isCameraReady, isExpiryCheckMode, isObjectAnalysisMode]);

  const handleUnifiedAnalysisCapture = useCallback(async () => {
    if (captureGestureLockRef.current || isProcessingRef.current || !isCameraReady) {
      return;
    }

    captureGestureLockRef.current = true;

    try {
      stopSpeaking();

      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {
        // Direct haptic confirmation is best-effort.
      }

      void speak(t('camera.capturing'), analysisLanguage);
      await handleCapture({
        analysisMode: 'everything',
        skipPreCaptureHaptic: true,
        skipProcessingAnnouncement: true,
        skipSpeechReset: true,
      });
    } finally {
      captureGestureLockRef.current = false;
    }
  }, [analysisLanguage, handleCapture, isCameraReady, t]);

  const liveGuidanceText =
    isProcessing
      ? processingLabel
      : isObjectAnalysisMode && dangerState
        ? dangerState.label
      : idleGuidanceLabel;
  const liveGuidanceSubtext =
    isProcessing
      ? screenTitle
      : isObjectAnalysisMode && dangerState
        ? dangerState.summary
      : idleGuidanceSubtext;

  if (authHydrated && !hasAuthenticatedIdentity) {
    return <Redirect href="/preauth/login" />;
  }

  if (hasAuthenticatedIdentity && !sessionVerified) {
    return (
      <SafeAreaView style={styles.centeredContainer}>
        <View style={styles.infoCard}>
          <ActivityIndicator size="large" color={ACCENT} />
          <Text style={[styles.infoTitle, { fontSize: 22 * fontScale }]}>
            {t('common.loading')}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!permission) {
    return (
      <SafeAreaView style={styles.centeredContainer}>
        <View style={styles.infoCard}>
          <ActivityIndicator size="large" color={ACCENT} />
          <Text style={[styles.infoTitle, { fontSize: 22 * fontScale }]}>
            {t('common.loading')}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!permission.granted) {
    const showOpenSettings = !permission.canAskAgain;

    return (
      <SafeAreaView style={styles.centeredContainer}>
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.headerButton}
            onPress={() => router.back()}
            accessibilityLabel={t('common.back')}
            accessibilityRole="button"
          >
            <FontAwesome5 name="arrow-left" size={18} color={TEXT_PRIMARY} />
          </TouchableOpacity>
        </View>

        <View style={styles.infoCard}>
          <View style={[styles.iconShell, styles.warningShell]}>
            <FontAwesome5 name="camera" size={28} color={ACCENT} />
          </View>
          <Text style={[styles.infoTitle, { fontSize: 22 * fontScale }]}>
            {t('permissions.required')}
          </Text>
          <Text
            style={[
              styles.infoBody,
              {
                fontSize: 15 * fontScale,
                lineHeight: 22 * fontScale,
              },
            ]}
          >
            {t('permissions.cameraReason')}
          </Text>

          <TouchableOpacity
            style={styles.primaryAction}
            onPress={showOpenSettings ? handleOpenSettings : requestPermission}
            accessibilityRole="button"
            accessibilityLabel={
              showOpenSettings ? t('permissions.openSettings') : t('permissions.grant')
            }
          >
            <Text style={[styles.primaryActionText, { fontSize: 16 * fontScale }]}>
              {showOpenSettings ? t('permissions.openSettings') : t('permissions.grant')}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryAction}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <Text style={[styles.secondaryActionText, { fontSize: 16 * fontScale }]}>
              {t('common.back')}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (scannerState === 'result') {
    return (
      <SafeAreaView style={styles.centeredContainer}>
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.headerButton}
            onPress={() => router.back()}
            accessibilityLabel={t('common.back')}
            accessibilityRole="button"
          >
            <FontAwesome5 name="arrow-left" size={18} color={TEXT_PRIMARY} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { fontSize: 18 * fontScale }]}>
            {screenTitle}
          </Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView
          style={styles.resultScroll}
          contentContainerStyle={styles.resultContent}
          showsVerticalScrollIndicator={false}
        >
          {isShowingExpiryResult ? (
            <View
              style={[
                styles.expiryResultCard,
                {
                  backgroundColor: expiryCardBackgroundColor,
                  borderColor: expiryCardBorderColor,
                },
              ]}
            >
              <View style={styles.expiryResultHeader}>
                <View
                  style={[
                    styles.expiryStatusBadge,
                    {
                      backgroundColor: expiryResultPresentation.badgeBackgroundColor,
                      borderColor: expiryResultPresentation.badgeBorderColor,
                    },
                  ]}
                >
                  <FontAwesome5
                    name={expiryResultPresentation.icon as any}
                    size={16}
                    color={expiryResultPresentation.accentColor}
                  />
                  <Text
                    style={[
                      styles.expiryStatusBadgeText,
                      {
                        color: expiryResultPresentation.accentColor,
                        fontSize: 14 * expiryResultScale,
                      },
                    ]}
                  >
                    {getExpiryStatusLabel(expiryResultDetails ?? undefined, t)}
                  </Text>
                </View>

                {expiryResultLatestUpdate ? (
                  <View style={styles.expiryLatestUpdateWrap}>
                    <Text
                      style={[
                        styles.expiryLatestUpdateLabel,
                        {
                          color: expirySecondaryTextColor,
                          fontSize: 12 * expiryResultScale,
                        },
                      ]}
                    >
                      {t('expiry.latestUpdate')}
                    </Text>
                    <Text
                      style={[
                        styles.expiryLatestUpdateValue,
                        {
                          color: expiryPrimaryTextColor,
                          fontSize: 14 * expiryResultScale,
                        },
                      ]}
                    >
                      {expiryResultLatestUpdate}
                    </Text>
                  </View>
                ) : null}
              </View>

              <Text
                style={[
                  styles.expiryPrimaryValue,
                  {
                    color: expiryPrimaryTextColor,
                    fontSize: 28 * expiryResultScale,
                    lineHeight: 34 * expiryResultScale,
                  },
                ]}
              >
                {expiryResultDate ?? t('expiry.noDate')}
              </Text>

              <Text
                style={[
                  styles.expirySummaryText,
                  {
                    color: expirySecondaryTextColor,
                    fontSize: 16 * expiryResultScale,
                    lineHeight: 24 * expiryResultScale,
                  },
                ]}
              >
                {expirySummaryText || detectedText}
              </Text>

              {expiryDetailRows.length ? (
                <View style={styles.expiryDetailList}>
                  {expiryDetailRows.map((row) => (
                    <View
                      key={row.key}
                      style={[
                        styles.expiryDetailRow,
                        {
                          backgroundColor: expiryRowBackgroundColor,
                          borderColor: expiryRowBorderColor,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.expiryDetailLabel,
                          {
                            color: expirySecondaryTextColor,
                            fontSize: 13 * expiryResultScale,
                          },
                        ]}
                      >
                        {row.label}
                      </Text>
                      <Text
                        style={[
                          styles.expiryDetailValue,
                          {
                            color: expiryPrimaryTextColor,
                            fontSize: 15 * expiryResultScale,
                            lineHeight: 22 * expiryResultScale,
                          },
                        ]}
                      >
                        {row.value}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          ) : isLowVisionMode ? (
            <View
              style={[
                styles.lowVisionResultCard,
                {
                  backgroundColor: lowVisionPalette.surfaceRaised,
                  borderColor: lowVisionPalette.borderStrong,
                  shadowColor: lowVisionPalette.borderStrong,
                },
              ]}
            >
              <View
                style={[
                  styles.lowVisionDescriptionBadge,
                  {
                    backgroundColor: withAlpha(lowVisionPalette.primary, '1A'),
                    borderColor: withAlpha(lowVisionPalette.borderStrong, '70'),
                  },
                ]}
              >
                <Text
                  style={[
                    styles.lowVisionDescriptionLabel,
                    {
                      color: lowVisionPalette.textSecondary,
                      fontSize: 18 * lowVisionVisualScale,
                    },
                  ]}
                >
                  {lowVisionResultLabel}
                </Text>
              </View>

              <ScrollView
                style={styles.lowVisionDescriptionScrollArea}
                contentContainerStyle={styles.lowVisionDescriptionScrollContent}
                showsVerticalScrollIndicator
                nestedScrollEnabled
              >
                <Text
                  selectable
                  accessibilityRole="text"
                  accessibilityLabel={`${lowVisionResultLabel} ${detectedText}`}
                  style={[
                    styles.lowVisionDescriptionText,
                    {
                      color: lowVisionPalette.textPrimary,
                      fontSize: 24 * lowVisionVisualScale,
                      lineHeight: 34 * lowVisionVisualScale,
                    },
                  ]}
                >
                  {detectedText}
                </Text>
              </ScrollView>
            </View>
          ) : (
            <View style={styles.resultCard}>
              <Text
                selectable
                style={[
                  styles.resultText,
                  {
                    fontSize: 18 * fontScale,
                    lineHeight: 28 * fontScale,
                  },
                ]}
              >
                {detectedText}
              </Text>
            </View>
          )}

          <TouchableOpacity
            style={styles.primaryAction}
            onPress={readDetectedText}
            accessibilityRole="button"
            accessibilityLabel={t('ocr.readAloud')}
          >
            <FontAwesome5 name="volume-up" size={18} color="#FFFFFF" />
            <Text style={[styles.primaryActionText, { fontSize: 16 * fontScale }]}>
              {t('ocr.readAloud')}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryAction}
            onPress={resetScanner}
            accessibilityRole="button"
            accessibilityLabel={t('common.retry')}
          >
            <Text style={[styles.secondaryActionText, { fontSize: 16 * fontScale }]}>
              {t('common.retry')}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (scannerState === 'empty' || scannerState === 'error') {
    const isEmptyState = scannerState === 'empty';

    return (
      <SafeAreaView style={styles.centeredContainer}>
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.headerButton}
            onPress={() => router.back()}
            accessibilityLabel={t('common.back')}
            accessibilityRole="button"
          >
            <FontAwesome5 name="arrow-left" size={18} color={TEXT_PRIMARY} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { fontSize: 18 * fontScale }]}>
            {screenTitle}
          </Text>
          <View style={styles.headerSpacer} />
        </View>

        <View style={styles.infoCard}>
          <View
            style={[
              styles.iconShell,
              isEmptyState ? styles.warningShell : styles.errorShell,
            ]}
          >
            <FontAwesome5
              name={isEmptyState ? 'file-alt' : 'exclamation-triangle'}
              size={26}
              color={isEmptyState ? '#D9EAFF' : '#EF4444'}
            />
          </View>
          <Text style={[styles.infoTitle, { fontSize: 22 * fontScale }]}>
            {feedbackMessage ?? t('common.error')}
          </Text>

          <TouchableOpacity
            style={styles.primaryAction}
            onPress={resetScanner}
            accessibilityRole="button"
            accessibilityLabel={t('common.retry')}
          >
            <Text style={[styles.primaryActionText, { fontSize: 16 * fontScale }]}>
              {t('common.retry')}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.cameraScreen}>
      <View style={styles.cameraViewport}>
        <CameraView
          ref={cameraRef}
          style={styles.camera}
          facing="back"
          onCameraReady={handleCameraReady}
          onMountError={handleCameraMountError}
          pictureSize={cameraPictureSize ?? undefined}
        />
        <SafeAreaView pointerEvents="box-none" style={styles.cameraOverlay}>
          {allowTapAnywhereCapture ? (
            <Pressable
              style={styles.fullScreenCaptureArea}
              disabled={!isTapCaptureArmed || isProcessing || !isCameraReady}
              onPress={() => void handleAnyTapCapture()}
              onLongPress={
                supportsDetailedLongPress ? () => void handleUnifiedAnalysisCapture() : undefined
              }
              delayLongPress={supportsDetailedLongPress ? 350 : undefined}
              accessibilityRole="button"
              accessibilityLabel={captureAccessibilityLabel}
              accessibilityHint={
                supportsDetailedLongPress ? idleGuidanceSubtext : t('camera.captureAnywhereHint')
              }
              accessibilityState={{
                busy: isProcessing,
                disabled: !isTapCaptureArmed || isProcessing || !isCameraReady,
              }}
            />
          ) : null}

          <View style={styles.topBar}>
            <TouchableOpacity
              style={styles.headerButton}
              onPress={() => router.back()}
              accessibilityLabel={t('common.back')}
              accessibilityRole="button"
            >
              <FontAwesome5 name="arrow-left" size={18} color={TEXT_PRIMARY} />
            </TouchableOpacity>
            <View style={styles.titleBadge}>
              <Text style={[styles.titleBadgeText, { fontSize: 14 * fontScale }]}>
                {screenTitle}
              </Text>
            </View>
            <View style={styles.headerSpacer} />
          </View>

          <View pointerEvents="none" style={styles.focusArea}>
            <View style={styles.focusFrame} />
          </View>

          <View
            pointerEvents={allowTapAnywhereCapture ? 'none' : 'auto'}
            style={[
              styles.bottomSheet,
              isExpiryCheckMode && styles.bottomSheetCompact,
            ]}
          >
            <Text
              style={[
                styles.guidanceText,
                {
                  fontSize: 18 * fontScale,
                  lineHeight: 26 * fontScale,
                },
              ]}
            >
              {liveGuidanceText}
            </Text>
            <Text
              style={[
                styles.guidanceSubtext,
                {
                  fontSize: 14 * fontScale,
                  lineHeight: 21 * fontScale,
                },
              ]}
            >
              {liveGuidanceSubtext}
            </Text>

            {isLowVisionObjectAnalysisResult && detectedText ? (
              <View
                style={[
                  styles.lowVisionInlineResultCard,
                  {
                    backgroundColor: lowVisionPalette.surfaceRaised,
                    borderColor: lowVisionPalette.borderStrong,
                    shadowColor: lowVisionPalette.borderStrong,
                  },
                ]}
              >
                <View
                  style={[
                    styles.lowVisionDescriptionBadge,
                    {
                      backgroundColor: withAlpha(lowVisionPalette.primary, '1A'),
                      borderColor: withAlpha(lowVisionPalette.borderStrong, '70'),
                    },
                  ]}
                >
                  <Text
                    style={[
                        styles.lowVisionDescriptionLabel,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 18 * lowVisionVisualScale,
                        },
                      ]}
                    >
                      {lowVisionResultLabel}
                    </Text>
                  </View>

                  <ScrollView
                    style={styles.lowVisionDescriptionScrollArea}
                    contentContainerStyle={styles.lowVisionDescriptionScrollContent}
                    showsVerticalScrollIndicator
                    nestedScrollEnabled
                  >
                    <Text
                      selectable
                      accessibilityRole="text"
                      accessibilityLabel={`${lowVisionResultLabel} ${detectedText}`}
                      style={[
                        styles.lowVisionDescriptionText,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 22 * lowVisionVisualScale,
                          lineHeight: 32 * lowVisionVisualScale,
                        },
                      ]}
                    >
                      {detectedText}
                    </Text>
                  </ScrollView>
              </View>
            ) : null}

            {isObjectAnalysisMode && feedbackMessage ? (
              <View
                style={[
                  styles.liveFeedbackCard,
                  dangerState?.severity === 'high'
                    ? styles.liveFeedbackCardHigh
                    : dangerState?.severity === 'medium'
                      ? styles.liveFeedbackCardMedium
                      : styles.liveFeedbackCardLow,
                ]}
              >
                <Text
                  style={[
                    styles.liveFeedbackText,
                    isLowVisionMode
                      ? {
                          fontSize: 15 * lowVisionVisualScale,
                          lineHeight: 22 * lowVisionVisualScale,
                        }
                      : {
                          fontSize: 13 * fontScale,
                          lineHeight: 19 * fontScale,
                        },
                  ]}
                >
                  {feedbackMessage}
                </Text>
              </View>
            ) : null}

            {allowTapAnywhereCapture ? (
              <View style={styles.captureAssistiveIndicator}>
                <FontAwesome5 name="hand-pointer" size={18} color={ACCENT} />
                <Text
                  style={[
                    styles.captureAssistiveText,
                    {
                      fontSize: 15 * fontScale,
                      lineHeight: 22 * fontScale,
                    },
                  ]}
                >
                  {t('camera.tapAnywhereToCapture')}
                </Text>
              </View>
            ) : (
              <TouchableOpacity
                style={[
                  styles.captureAction,
                  isExpiryCheckMode && styles.captureActionCompact,
                  (isProcessing || !isCameraReady) && styles.captureActionDisabled,
                ]}
                onPress={() => void handlePrimaryCapture()}
                onLongPress={
                  supportsDetailedLongPress ? () => void handleUnifiedAnalysisCapture() : undefined
                }
                delayLongPress={supportsDetailedLongPress ? 350 : undefined}
                disabled={isProcessing || !isCameraReady}
                accessibilityRole="button"
                accessibilityLabel={captureAccessibilityLabel}
                accessibilityHint={
                  supportsDetailedLongPress
                    ? getLongPressFullAnalysisHint(analysisLanguage)
                    : t('camera.capture')
                }
              >
                {isProcessing ? (
                  <View style={styles.captureBusyState}>
                    <ActivityIndicator size="large" color="#FFFFFF" />
                  </View>
                ) : (
                  <View style={styles.captureRing}>
                    <View
                      style={[
                        styles.captureCore,
                        isExpiryCheckMode && styles.captureCoreTransparent,
                      ]}
                    />
                  </View>
                )}
                <Text style={[styles.captureLabel, { fontSize: 16 * fontScale }]}>
                  {isProcessing ? processingLabel : t('camera.capture')}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </SafeAreaView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bottomSheet: {
    backgroundColor: 'rgba(6, 16, 23, 0.9)',
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 28,
    gap: 10,
  },
  bottomSheetCompact: {
    paddingTop: 14,
    paddingBottom: 18,
    gap: 8,
  },
  camera: {
    ...StyleSheet.absoluteFillObject,
  },
  cameraOverlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 18,
    zIndex: 1,
  },
  cameraScreen: {
    flex: 1,
    backgroundColor: '#000000',
  },
  cameraViewport: {
    flex: 1,
  },
  captureAction: {
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
  },
  captureActionCompact: {
    gap: 8,
    marginTop: 2,
  },
  captureAssistiveIndicator: {
    alignItems: 'center',
    borderColor: 'rgba(168, 226, 255, 0.38)',
    borderRadius: 18,
    borderStyle: 'dashed',
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'center',
    marginTop: 12,
    minHeight: 56,
    paddingHorizontal: 18,
  },
  captureAssistiveText: {
    color: TEXT_PRIMARY,
    fontWeight: '700',
    textAlign: 'center',
  },
  captureActionDisabled: {
    opacity: 0.72,
  },
  captureBusyState: {
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderColor: '#FFFFFF',
    borderRadius: 40,
    borderWidth: 4,
    height: 80,
    justifyContent: 'center',
    width: 80,
  },
  captureCore: {
    backgroundColor: ACCENT,
    borderRadius: 30,
    height: 60,
    width: 60,
  },
  captureCoreTransparent: {
    backgroundColor: 'transparent',
  },
  captureLabel: {
    color: TEXT_PRIMARY,
    fontWeight: '800',
  },
  captureRing: {
    alignItems: 'center',
    borderColor: '#FFFFFF',
    borderRadius: 40,
    borderWidth: 4,
    height: 80,
    justifyContent: 'center',
    width: 80,
  },
  centeredContainer: {
    backgroundColor: '#071119',
    flex: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
  },
  errorShell: {
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
  },
  focusArea: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
  },
  focusFrame: {
    borderColor: ACCENT,
    borderRadius: 26,
    borderWidth: 3,
    height: '48%',
    maxHeight: 420,
    maxWidth: 320,
    width: '82%',
  },
  fullScreenCaptureArea: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1,
  },
  guidanceSubtext: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  guidanceText: {
    color: TEXT_PRIMARY,
    fontWeight: '800',
    textAlign: 'center',
  },
  headerButton: {
    alignItems: 'center',
    backgroundColor: SURFACE,
    borderColor: SURFACE_BORDER,
    borderRadius: 22,
    borderWidth: 1,
    height: STANDARD_ICON_BUTTON_SIZE,
    justifyContent: 'center',
    width: STANDARD_ICON_BUTTON_SIZE,
  },
  headerSpacer: {
    height: STANDARD_ICON_BUTTON_SIZE,
    width: STANDARD_ICON_BUTTON_SIZE,
  },
  headerTitle: {
    color: TEXT_PRIMARY,
    fontWeight: '800',
  },
  expiryDetailLabel: {
    fontWeight: '700',
  },
  expiryDetailList: {
    gap: 10,
    marginTop: 6,
  },
  expiryDetailRow: {
    borderRadius: 16,
    borderWidth: 1,
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  expiryDetailValue: {
    fontWeight: '700',
  },
  expiryLatestUpdateLabel: {
    fontWeight: '700',
    textAlign: 'right',
    textTransform: 'uppercase',
  },
  expiryLatestUpdateValue: {
    fontWeight: '700',
    textAlign: 'right',
  },
  expiryLatestUpdateWrap: {
    alignItems: 'flex-end',
    gap: 2,
    minWidth: 96,
  },
  expiryPrimaryValue: {
    fontWeight: '800',
    marginTop: 14,
  },
  expiryResultCard: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
  },
  expiryResultHeader: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  expiryStatusBadge: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  expiryStatusBadgeText: {
    fontWeight: '800',
  },
  expirySummaryText: {
    marginTop: 10,
  },
  iconShell: {
    alignItems: 'center',
    borderRadius: 28,
    height: 56,
    justifyContent: 'center',
    marginBottom: 6,
    width: 56,
  },
  infoBody: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  infoCard: {
    alignItems: 'center',
    backgroundColor: SURFACE,
    borderColor: SURFACE_BORDER,
    borderRadius: 28,
    borderWidth: 1,
    flex: 1,
    gap: 14,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 30,
  },
  infoTitle: {
    color: TEXT_PRIMARY,
    fontWeight: '800',
    textAlign: 'center',
  },
  liveFeedbackCard: {
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
    borderColor: 'rgba(239, 68, 68, 0.3)',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  liveFeedbackText: {
    color: '#FCA5A5',
    textAlign: 'center',
  },
  liveFeedbackCardHigh: {
    backgroundColor: 'rgba(220, 38, 38, 0.18)',
    borderColor: 'rgba(248, 113, 113, 0.45)',
  },
  liveFeedbackCardLow: {
    backgroundColor: 'rgba(8, 145, 178, 0.16)',
    borderColor: 'rgba(125, 211, 252, 0.34)',
  },
  liveFeedbackCardMedium: {
    backgroundColor: 'rgba(168, 226, 255, 0.16)',
    borderColor: 'rgba(217, 234, 255, 0.4)',
  },
  lowVisionDescriptionBadge: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    borderWidth: 1,
    marginBottom: 18,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  lowVisionDescriptionLabel: {
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  lowVisionDescriptionText: {
    fontWeight: '800',
  },
  lowVisionDescriptionScrollArea: {
    maxHeight: 240,
    width: '100%',
  },
  lowVisionDescriptionScrollContent: {
    paddingBottom: 6,
  },
  lowVisionResultCard: {
    borderRadius: 28,
    borderWidth: 2,
    paddingHorizontal: 24,
    paddingVertical: 24,
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 10,
  },
  lowVisionInlineResultCard: {
    borderRadius: 24,
    borderWidth: 2,
    marginTop: 6,
    paddingHorizontal: 20,
    paddingVertical: 20,
    shadowOffset: {
      width: 0,
      height: 8,
    },
    shadowOpacity: 0.16,
    shadowRadius: 18,
    elevation: 8,
  },
  primaryAction: {
    alignItems: 'center',
    backgroundColor: ACCENT,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'center',
    marginTop: 8,
    minHeight: STANDARD_BUTTON_HEIGHT,
    paddingHorizontal: 24,
    width: '100%',
  },
  primaryActionText: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  resultCard: {
    backgroundColor: SURFACE,
    borderColor: SURFACE_BORDER,
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
  },
  resultContent: {
    gap: 14,
    paddingBottom: 24,
  },
  resultScroll: {
    flex: 1,
  },
  resultText: {
    color: TEXT_PRIMARY,
  },
  secondaryAction: {
    alignItems: 'center',
    backgroundColor: SURFACE,
    borderColor: SURFACE_BORDER,
    borderRadius: 18,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: STANDARD_BUTTON_HEIGHT,
    paddingHorizontal: 24,
    width: '100%',
  },
  secondaryActionText: {
    color: TEXT_PRIMARY,
    fontWeight: '700',
  },
  titleBadge: {
    alignItems: 'center',
    backgroundColor: 'rgba(15, 27, 38, 0.9)',
    borderColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: 16,
  },
  titleBadgeText: {
    color: TEXT_PRIMARY,
    fontWeight: '800',
  },
  topBar: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 16,
    zIndex: 3,
  },
  warningShell: {
    backgroundColor: 'rgba(143, 216, 255, 0.14)',
  },
});
