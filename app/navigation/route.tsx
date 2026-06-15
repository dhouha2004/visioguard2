import { useDestinationVoiceInput } from '@/hooks/useDestinationVoiceInput';
import { usePageAudioStopHandler } from '@/services/pageAudio';
import { RouteVectorCard } from '@/components/navigation/RouteVectorCard';
import {
  hapticFeedback,
  hapticVibrateExact,
  stopHapticVibration,
} from '@/services/accessibility';
import { api } from '@/services/apiClient';
import { triggerEmergency } from '@/services/emergencyService';
import { activateKeepAwakeSafely, deactivateKeepAwakeSafely } from '@/services/keepAwake';
import { sendNavigationDangerAlert } from '@/services/navigationDangerAlerts';
import {
  fetchNavigationRoute,
  getNavigationCopy,
  getNextActionableStepIndex,
  getTurnInstruction,
  haversineDistanceMeters,
  pointToPolylineDistanceMeters,
  type NavigationPoint,
  type NavigationRoute,
} from '@/services/navigationService';
import {
  speakNavigationCue as playNavigationCue,
  stopNavigationCue,
} from '@/services/navigationSpeech';
import {
  buildNavigationVisionGuidance,
  getNavigationVisionCopy,
  getNavigationVisionRiskRank,
  type NavigationDangerSeverity,
  type NavigationVisionGuidance,
} from '@/services/navigationVisionGuidance';
import { analyzeEnvironmentCapture } from '@/services/visionApi';
import {
  getHighAccuracyLocation,
  getLocationErrorMessage,
  watchHighAccuracyPosition,
} from '@/services/locationService';
import { useAppStore } from '@/stores/appStore';
import { useSettingsStore, type AppLanguage } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { resolveCameraPictureSize } from '@/utils/cameraPictureSize';
import {
  getLowVisionPalette,
  getLowVisionVisualScale,
  withAlpha,
} from '@/utils/lowVisionTheme';
import { useIsFocused } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { File } from 'expo-file-system';
import {
  CameraView,
  type CameraCapturedPicture,
  useCameraPermissions,
} from 'expo-camera';
import * as Location from 'expo-location';
import React, {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const TURN_GEOFENCE_METERS = 8;
const CONTINUE_STRAIGHT_MIN_METERS = 25;
const CONTINUE_CUE_INTERVAL_MS = 15000;
const CONTINUE_CUE_MOVEMENT_METERS = 20;
const PREPARE_TURN_CUE_DISTANCE_METERS = 18;
const LOCATION_UPDATE_INTERVAL_MS = 2000;
const AUTO_VISION_ANALYSIS_INITIAL_DELAY_MS = 1200;
const AUTO_VISION_ANALYSIS_INTERVAL_MS = 4500;
const FOCUS_GUIDANCE_REPEAT_COOLDOWN_MS = 2500;
const OFF_ROUTE_DISTANCE_METERS = 45;
const UPCOMING_TURN_CUE_DISTANCE_METERS = 35;
const WEAK_GPS_ACCURACY_METERS = 35;
const VISION_DANGER_REPEAT_COOLDOWN_MS = 3800;
const VISION_WARNING_REPEAT_COOLDOWN_MS = 6200;
const VISION_CLEAR_REPEAT_COOLDOWN_MS = 11000;
const RECENT_DANGER_BLOCK_WINDOW_MS = 3200;
const ASSISTANT_ALERT_SAME_KEY_COOLDOWN_MS = 60000;
const ASSISTANT_ALERT_ANY_KEY_COOLDOWN_MS = 20000;
const EMERGENCY_ESCALATION_REPEAT_COOLDOWN_MS = 90000;
const MEDIUM_DANGER_VIBRATION_PATTERN = [0, 180, 90, 190];
const HIGH_DANGER_VIBRATION_PATTERN = [0, 260, 110, 280, 110, 320, 110, 340];
const KEEP_AWAKE_TAG = 'navigation-ai-guidance';
const STOP_NAVIGATION_COMMANDS = new Set([
  'stop',
  'stop navigation',
  'cancel',
  'cancel navigation',
  'arrete',
  'arreter',
  'arrete la navigation',
  'arreter la navigation',
  'arret',
]);
const REPEAT_GUIDANCE_COMMANDS = new Set([
  'repeat',
  'repeat guidance',
  'repeat instruction',
  'repete',
  'repeter',
  'repete le guidage',
  'repeter le guidage',
  'repete linstruction',
  'repeter linstruction',
]);
const GUIDANCE_SETUP_COMMANDS = new Set([
  'voice guidance',
  'turn by turn guidance',
  'step by step guidance',
  'step by step navigation',
  'guidage vocal',
  'guidage vocale',
  'guidage vocal a chaque pas',
  'guidage vocale a chaque pas',
  'guidage pas a pas',
  'navigation pas a pas',
  'activer le guidage vocal',
  'activer le guidage vocale',
  'activer le guidage vocal a chaque pas',
  'activer le guidage vocale a chaque pas',
  'demarrer le guidage vocal',
  'demarrer le guidage vocale',
]);
const NON_ACTIONABLE_STEP_TYPES = new Set(['continue', 'depart', 'new name', 'notification']);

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

function joinNavigationSentences(parts: (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join('. ')
    .replace(/\.\./g, '.')
    .trim();
}

function trimTrailingPunctuation(value: string): string {
  return value.trim().replace(/[.!?]+$/g, '');
}

function lowercaseLeadingLetter(value: string): string {
  if (!value) {
    return value;
  }

  return `${value[0].toLowerCase()}${value.slice(1)}`;
}

function roundDistanceForSpeech(distanceMeters: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    return 0;
  }

  if (distanceMeters < 15) {
    return Math.max(5, Math.round(distanceMeters));
  }

  if (distanceMeters < 60) {
    return Math.round(distanceMeters / 5) * 5;
  }

  if (distanceMeters < 120) {
    return Math.round(distanceMeters / 10) * 10;
  }

  if (distanceMeters < 300) {
    return Math.round(distanceMeters / 25) * 25;
  }

  return Math.round(distanceMeters / 50) * 50;
}

function formatDistanceForSpeech(distanceMeters: number, language: string): string {
  const roundedDistance = roundDistanceForSpeech(distanceMeters);
  if (language === 'fr') {
    return `${roundedDistance} metres`;
  }

  if (language === 'ar') {
    return `${roundedDistance} meters`;
  }

  return `${roundedDistance} meters`;
}

type NavigationStepProgress = {
  finalApproach: boolean;
  order: number;
  total: number;
};

function getNavigationStepProgress(
  route: NavigationRoute | null | undefined,
  currentStepIndex: number
): NavigationStepProgress | null {
  if (!route?.steps.length) {
    return null;
  }

  const currentStep = route.steps[currentStepIndex] ?? null;
  const actionableIndices = route.steps.reduce<number[]>((indices, step, index) => {
    if (step.maneuver_type === 'arrive') {
      return indices;
    }

    if (NON_ACTIONABLE_STEP_TYPES.has(step.maneuver_type.toLowerCase())) {
      return indices;
    }

    indices.push(index);
    return indices;
  }, []);

  if (!actionableIndices.length) {
    if (currentStep?.maneuver_type === 'arrive') {
      return { finalApproach: true, order: 1, total: 1 };
    }

    return null;
  }

  if (currentStep?.maneuver_type === 'arrive') {
    return {
      finalApproach: true,
      order: actionableIndices.length,
      total: actionableIndices.length,
    };
  }

  const order = actionableIndices.indexOf(currentStepIndex) + 1;
  if (order <= 0) {
    return null;
  }

  return {
    finalApproach: false,
    order,
    total: actionableIndices.length,
  };
}

function buildStepProgressLabel(
  route: NavigationRoute | null | undefined,
  currentStepIndex: number,
  language: AppLanguage
): string | null {
  const progress = getNavigationStepProgress(route, currentStepIndex);
  if (!progress) {
    return null;
  }

  if (progress.finalApproach) {
    return language === 'fr' ? 'Derniere etape' : 'Final step';
  }

  if (language === 'fr') {
    return `Etape ${progress.order} sur ${progress.total}`;
  }

  return `Step ${progress.order} of ${progress.total}`;
}

function buildDestinationApproachInstruction(
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const baseInstruction =
    language === 'fr'
      ? 'Continuez tout droit jusqu a votre destination'
      : 'Continue straight to your destination';

  if (distanceToStepMeters === null || !Number.isFinite(distanceToStepMeters)) {
    return `${baseInstruction}.`;
  }

  const distanceText = formatDistanceForSpeech(distanceToStepMeters, language);
  if (language === 'fr') {
    return `${baseInstruction} sur ${distanceText}.`;
  }

  return `${baseInstruction} for ${distanceText}.`;
}

function buildContinueStraightInstruction(
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const copy = getNavigationCopy(language);
  const baseInstruction = trimTrailingPunctuation(copy.straight);
  if (distanceToStepMeters === null || !Number.isFinite(distanceToStepMeters)) {
    return `${baseInstruction}.`;
  }

  const distanceText = formatDistanceForSpeech(distanceToStepMeters, language);
  if (language === 'fr') {
    return `${baseInstruction} sur ${distanceText}.`;
  }

  if (language === 'ar') {
    return `${baseInstruction} for ${distanceText}.`;
  }

  return `${baseInstruction} for ${distanceText}.`;
}

function buildUpcomingTurnInstruction(
  step: NavigationRoute['steps'][number] | null | undefined,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  if (!step) {
    return buildContinueStraightInstruction(distanceToStepMeters, language);
  }

  if (step.maneuver_type === 'arrive') {
    return buildDestinationApproachInstruction(distanceToStepMeters, language);
  }

  const baseInstruction = trimTrailingPunctuation(getTurnInstruction(step, language, 'upcoming'));
  if (distanceToStepMeters === null || !Number.isFinite(distanceToStepMeters)) {
    return `${baseInstruction}.`;
  }

  const distanceText = formatDistanceForSpeech(distanceToStepMeters, language);
  if (language === 'fr') {
    return `${baseInstruction} dans ${distanceText}.`;
  }

  if (language === 'ar') {
    return `${baseInstruction} in ${distanceText}.`;
  }

  return `${baseInstruction} in ${distanceText}.`;
}

function buildBlindStepByStepInstruction(
  route: NavigationRoute | null | undefined,
  currentStepIndex: number,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const currentStep = route?.steps[currentStepIndex] ?? null;
  const routeSegmentInstruction = (() => {
    if (!currentStep) {
      return buildContinueStraightInstruction(distanceToStepMeters, language);
    }

    if (currentStep.maneuver_type === 'arrive') {
      return buildDestinationApproachInstruction(distanceToStepMeters, language);
    }

    const straightSegmentInstruction = trimTrailingPunctuation(
      buildContinueStraightInstruction(distanceToStepMeters, language)
    );
    const turnInstruction = trimTrailingPunctuation(
      getTurnInstruction(currentStep, language, 'upcoming')
    );
    const spokenTurnInstruction =
      language === 'ar' ? turnInstruction : lowercaseLeadingLetter(turnInstruction);

    if (language === 'fr') {
      return `${straightSegmentInstruction}, puis ${spokenTurnInstruction}.`;
    }

    return `${straightSegmentInstruction}, then ${spokenTurnInstruction}.`;
  })();

  return joinNavigationSentences([
    buildStepProgressLabel(route, currentStepIndex, language),
    routeSegmentInstruction,
  ]);
}

function buildBlindImmediateInstruction(
  route: NavigationRoute | null | undefined,
  currentStepIndex: number,
  language: AppLanguage
): string {
  return joinNavigationSentences([
    buildStepProgressLabel(route, currentStepIndex, language),
    getTurnInstruction(route?.steps[currentStepIndex] ?? null, language, 'now'),
  ]);
}

function buildPrepareTurnInstruction(
  route: NavigationRoute | null | undefined,
  currentStepIndex: number,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const prepLabel = language === 'fr' ? 'Preparez-vous' : 'Get ready';
  return joinNavigationSentences([
    buildStepProgressLabel(route, currentStepIndex, language),
    prepLabel,
    buildUpcomingTurnInstruction(route?.steps[currentStepIndex] ?? null, distanceToStepMeters, language),
  ]);
}

function buildRouteReadyInstruction(
  nextStep: NavigationRoute['steps'][number] | null | undefined,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const readyText =
    language === 'fr' ? 'Itineraire pret' : language === 'ar' ? 'Route ready' : 'Route ready';
  return joinNavigationSentences([
    readyText,
    buildUpcomingTurnInstruction(nextStep, distanceToStepMeters, language),
  ]);
}

function buildFollowUpRouteInstruction(
  nextStep: NavigationRoute['steps'][number] | null | undefined,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const connector = language === 'fr' ? 'Puis' : language === 'ar' ? 'ثم' : 'Then';
  const instruction = trimTrailingPunctuation(
    buildUpcomingTurnInstruction(nextStep, distanceToStepMeters, language)
  );
  const spokenInstruction =
    language === 'ar' ? instruction : lowercaseLeadingLetter(instruction);

  return `${connector} ${spokenInstruction}.`;
}

function buildRouteReadyStepByStepInstruction(
  route: NavigationRoute,
  currentStepIndex: number,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const readyText =
    language === 'fr' ? 'Itineraire pret' : language === 'ar' ? 'Route ready' : 'Route ready';
  return joinNavigationSentences([
    readyText,
    buildBlindStepByStepInstruction(route, currentStepIndex, distanceToStepMeters, language),
  ]);
}

function buildFollowUpStepByStepInstruction(
  route: NavigationRoute | null | undefined,
  currentStepIndex: number,
  distanceToStepMeters: number | null,
  language: AppLanguage
): string {
  const connector = language === 'fr' ? 'Puis' : language === 'ar' ? 'Ø«Ù…' : 'Then';
  const instruction = trimTrailingPunctuation(
    buildBlindStepByStepInstruction(route, currentStepIndex, distanceToStepMeters, language)
  );
  const spokenInstruction =
    language === 'ar' ? instruction : lowercaseLeadingLetter(instruction);

  return `${connector} ${spokenInstruction}.`;
}

type BlindNavigationUiCopy = {
  activeRouteTitle: string;
  permissionsTitle: string;
  repeatSetupLabel: string;
  setupTitle: string;
  voiceControlBody: string;
  voiceControlTitle: string;
};

function getBlindNavigationUiCopy(language: AppLanguage): BlindNavigationUiCopy {
  switch (language) {
    case 'ar':
      return {
        activeRouteTitle: 'المسار النشط',
        permissionsTitle: 'الأذونات المطلوبة',
        repeatSetupLabel: 'إعادة التعليمات',
        setupTitle: 'ملاحة صوتية دون استخدام اليدين',
        voiceControlBody:
          'اضغط مطولا على الميكروفون لقول الوجهة. بعد بدء الملاحة، استخدم الميكروفون مرة أخرى لقول إعادة أو إيقاف.',
        voiceControlTitle: 'التحكم الصوتي',
      };
    case 'en':
      return {
        activeRouteTitle: 'Active route',
        permissionsTitle: 'Required access',
        repeatSetupLabel: 'Repeat instructions',
        setupTitle: 'Hands-free navigation',
        voiceControlBody:
          'Hold the microphone to say your destination. Once guidance starts, use the microphone again to say repeat or stop.',
        voiceControlTitle: 'Voice control',
      };
    default:
      return {
        activeRouteTitle: 'Itineraire actif',
        permissionsTitle: 'Acces requis',
        repeatSetupLabel: 'Repeter les consignes',
        setupTitle: 'Navigation mains libres',
        voiceControlBody:
          'Maintenez le microphone pour dire votre destination. Une fois le guidage lance, reutilisez le microphone pour dire repeter ou arreter.',
        voiceControlTitle: 'Commande vocale',
      };
  }
}

function getBlindAccessReadyLabel(language: AppLanguage): string {
  switch (language) {
    case 'ar':
      return 'Ø§Ù„ÙˆØµÙˆÙ„ Ù…Ø¬Ù‡Ø²';
    case 'en':
      return 'Access ready';
    default:
      return 'Acces pret';
  }
}

type NavigationFeedTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

type NavigationFeedEntry = {
  body: string;
  dedupeKey: string;
  icon: ComponentProps<typeof FontAwesome5>['name'];
  id: string;
  level: NavigationFeedTone;
  timestamp: string;
  title: string;
};

type LowVisionNavigationUiCopy = {
  activityEmpty: string;
  activityTitle: string;
  assistantAlertTitle: string;
  dangerStatusLabel: string;
  distanceRemainingLabel: string;
  emergencyAlertTitle: string;
  environmentLabel: string;
  estimatedArrivalLabel: string;
  holdMicHint: string;
  routeGeneratedTitle: string;
  routeUpdatedTitle: string;
  reroutingTitle: string;
  safetyStatusLabel: string;
  startRouteLabel: string;
  updatesActiveLabel: string;
};

function getLowVisionNavigationUiCopy(language: AppLanguage): LowVisionNavigationUiCopy {
  switch (language) {
    case 'fr':
      return {
        activityEmpty:
          "Les consignes d'itineraire, l'analyse de l'environnement et les alertes de danger apparaitront ici.",
        activityTitle: 'Journal de navigation',
        assistantAlertTitle: 'Assistant alerte',
        dangerStatusLabel: 'Niveau de danger',
        distanceRemainingLabel: 'Distance restante',
        emergencyAlertTitle: 'Aide d urgence',
        environmentLabel: 'Environnement',
        estimatedArrivalLabel: 'Arrivee estimee',
        holdMicHint:
          'Maintenez le microphone ci-dessous pour dicter une destination ou dire repeter / arreter pendant le guidage.',
        routeGeneratedTitle: 'Itineraire genere',
        routeUpdatedTitle: 'Mise a jour du trajet',
        reroutingTitle: 'Recalcul du trajet',
        safetyStatusLabel: 'Guidage de securite',
        startRouteLabel: 'Demarrer maintenant',
        updatesActiveLabel: 'Actif',
      };
    case 'ar':
      return {
        activityEmpty:
          'Route updates, environment analysis, and danger alerts will appear here.',
        activityTitle: 'Navigation log',
        assistantAlertTitle: 'Assistant alerted',
        dangerStatusLabel: 'Danger level',
        distanceRemainingLabel: 'Distance remaining',
        emergencyAlertTitle: 'Emergency assistance',
        environmentLabel: 'Environment',
        estimatedArrivalLabel: 'Estimated arrival',
        holdMicHint:
          'Hold the microphone below to speak a destination or say repeat / stop during navigation.',
        routeGeneratedTitle: 'Route generated',
        routeUpdatedTitle: 'Route update',
        reroutingTitle: 'Rerouting',
        safetyStatusLabel: 'Safety guidance',
        startRouteLabel: 'Start now',
        updatesActiveLabel: 'Live',
      };
    case 'en':
    default:
      return {
        activityEmpty:
          'Route instructions, environment analysis, and danger alerts will appear here once navigation starts.',
        activityTitle: 'Live updates',
        assistantAlertTitle: 'Assistant alerted',
        dangerStatusLabel: 'Danger level',
        distanceRemainingLabel: 'Distance remaining',
        emergencyAlertTitle: 'Emergency assistance',
        environmentLabel: 'Environment',
        estimatedArrivalLabel: 'Estimated arrival',
        holdMicHint:
          'Hold the microphone below to speak a destination or say repeat / stop during navigation.',
        routeGeneratedTitle: 'Route generated',
        routeUpdatedTitle: 'Route update',
        reroutingTitle: 'Rerouting',
        safetyStatusLabel: 'Safety guidance',
        startRouteLabel: 'Start now',
        updatesActiveLabel: 'Live',
      };
  }
}

function getNavigationLocale(language: AppLanguage): string {
  switch (language) {
    case 'fr':
      return 'fr-FR';
    case 'ar':
      return 'ar-EG';
    default:
      return 'en-US';
  }
}

function formatDistanceForDisplay(distanceMeters: number | null): string {
  if (distanceMeters === null || !Number.isFinite(distanceMeters)) {
    return '--';
  }

  const normalizedDistance = Math.max(0, distanceMeters);
  if (normalizedDistance >= 1000) {
    const kilometers = normalizedDistance / 1000;
    const formatted = kilometers >= 10 ? kilometers.toFixed(0) : kilometers.toFixed(1);
    return `${formatted.replace(/\.0$/, '')} km`;
  }

  return `${Math.round(normalizedDistance)} m`;
}

function estimateRemainingDurationSeconds(
  route: NavigationRoute | null,
  currentStepIndex: number,
  distanceToStep: number | null,
  distanceToDestination: number | null
): number | null {
  if (!route) {
    return null;
  }

  let remainingSeconds = 0;
  for (let index = Math.max(0, currentStepIndex); index < route.steps.length; index += 1) {
    const step = route.steps[index];
    if (step.maneuver_type === 'arrive') {
      continue;
    }

    if (index === currentStepIndex && distanceToStep !== null && step.distance > 0) {
      const stepRatio = Math.max(0, Math.min(1, distanceToStep / step.distance));
      remainingSeconds += step.duration * stepRatio;
      continue;
    }

    remainingSeconds += step.duration;
  }

  if (
    remainingSeconds <= 0 &&
    route.total_duration > 0 &&
    route.total_distance > 0 &&
    distanceToDestination !== null &&
    Number.isFinite(distanceToDestination)
  ) {
    remainingSeconds =
      route.total_duration *
      Math.max(0, Math.min(1, distanceToDestination / route.total_distance));
  }

  if (!Number.isFinite(remainingSeconds)) {
    return null;
  }

  return Math.max(0, Math.round(remainingSeconds));
}

function formatEstimatedArrival(remainingSeconds: number | null, language: AppLanguage): string {
  if (remainingSeconds === null || !Number.isFinite(remainingSeconds)) {
    return '--';
  }

  return new Intl.DateTimeFormat(getNavigationLocale(language), {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(Date.now() + remainingSeconds * 1000));
}

function getNavigationStepIcon(
  step: NavigationRoute['steps'][number] | null | undefined
): ComponentProps<typeof FontAwesome5>['name'] {
  if (!step) {
    return 'route';
  }

  if (step.maneuver_type === 'arrive') {
    return 'map-marker-alt';
  }

  const normalized = `${step.modifier || ''} ${step.maneuver_type || ''}`.toLowerCase();
  if (normalized.includes('uturn') || normalized.includes('u-turn')) {
    return 'undo';
  }
  if (normalized.includes('left')) {
    return 'arrow-left';
  }
  if (normalized.includes('right')) {
    return 'arrow-right';
  }

  return 'arrow-up';
}

export default function NavigationScreen() {
  const isFocused = useIsFocused();
  const language = useSettingsStore((state) => state.settings.language);
  const mode = useSettingsStore((state) => state.settings.mode);
  const fontScale = useSettingsStore((state) => state.settings.font_scale);
  const highContrast = useSettingsStore((state) => state.settings.high_contrast);
  const colorTheme = useSettingsStore((state) => state.settings.color_theme);
  const isBlindMode = mode === 'blind';
  const turnGeofenceMeters = isBlindMode ? 12 : TURN_GEOFENCE_METERS;
  const continueStraightMinMeters = isBlindMode ? 10 : CONTINUE_STRAIGHT_MIN_METERS;
  const continueCueIntervalMs = isBlindMode ? 6500 : CONTINUE_CUE_INTERVAL_MS;
  const continueCueMovementMeters = isBlindMode ? 6 : CONTINUE_CUE_MOVEMENT_METERS;
  const locationUpdateIntervalMs = isBlindMode ? 1500 : LOCATION_UPDATE_INTERVAL_MS;
  const locationDistanceIntervalMeters = isBlindMode ? 2 : 3;
  const autoVisionAnalysisInitialDelayMs = isBlindMode
    ? 900
    : AUTO_VISION_ANALYSIS_INITIAL_DELAY_MS;
  const autoVisionAnalysisIntervalMs = isBlindMode ? 3000 : AUTO_VISION_ANALYSIS_INTERVAL_MS;
  const upcomingTurnCueDistanceMeters = isBlindMode ? 55 : UPCOMING_TURN_CUE_DISTANCE_METERS;
  const prepareTurnCueDistanceMeters = isBlindMode ? 20 : PREPARE_TURN_CUE_DISTANCE_METERS;
  const visionDangerRepeatCooldownMs = isBlindMode
    ? 2500
    : VISION_DANGER_REPEAT_COOLDOWN_MS;
  const visionWarningRepeatCooldownMs = isBlindMode
    ? 4500
    : VISION_WARNING_REPEAT_COOLDOWN_MS;
  const lowVisionPalette = getLowVisionPalette(highContrast, colorTheme);
  const lowVisionScale = getLowVisionVisualScale(fontScale);
  const copy = getNavigationCopy(language);
  const blindUiCopy = getBlindNavigationUiCopy(language);
  const lowVisionUiCopy = getLowVisionNavigationUiCopy(language);
  const visionCopy = getNavigationVisionCopy(language);
  const visionEnabled = true;
  const analysisUserProfile = isBlindMode ? 'blind' : 'low_vision';
  const voiceCopy =
    language === 'fr'
      ? {
          commandHint:
            'Maintenez le micro pour dire une destination ou une commande comme repeter ou arreter.',
          destinationHint:
            'Maintenez le micro pour dicter la destination. Relachez pour lancer la navigation.',
          listening: 'Ecoute...',
          microphonePermissionBody: 'L acces micro est necessaire pour dicter une destination.',
          noSpeechDetected: 'Veuillez repeter votre demande.',
          processingVoice: 'Analyse de la destination...',
          voiceInputFailed: 'Impossible de traiter la destination dictee pour le moment.',
          voiceInputLabel: 'Maintenir pour parler',
        }
      : language === 'ar'
        ? {
            commandHint: 'Press and hold to say a destination or a command like repeat or stop.',
            destinationHint: 'Press and hold to speak the destination. Release to start navigation.',
            listening: 'جارٍ الاستماع...',
            microphonePermissionBody: 'إذن الميكروفون مطلوب لالتقاط الوجهة المنطوقة.',
            noSpeechDetected: 'لم يتم التقاط أي كلام. حاول مرة أخرى.',
            processingVoice: 'جارٍ تحليل الوجهة...',
            voiceInputFailed: 'تعذر معالجة الوجهة المنطوقة الآن.',
            voiceInputLabel: 'تحدث بالوجهة',
          }
        : {
            commandHint:
              'Press and hold to say a destination or a command like repeat or stop.',
            destinationHint:
              'Press and hold to speak the destination. Release to start navigation automatically.',
            listening: 'Listening...',
            microphonePermissionBody:
              'Microphone access is required to capture a spoken destination.',
            noSpeechDetected: 'Please repeat your request.',
            processingVoice: 'Processing destination...',
            voiceInputFailed: 'Unable to process the spoken destination right now.',
            voiceInputLabel: 'Hold to speak',
          };
  const {
    cancelRecording: cancelDestinationRecording,
    clearError: clearVoiceInputError,
    error: voiceInputError,
    isProcessing: isProcessingVoiceDestination,
    isRecording: isDestinationRecording,
    startRecording: startDestinationRecording,
    stopRecording: stopDestinationRecording,
  } = useDestinationVoiceInput({
    messages: {
      microphonePermissionBody: voiceCopy.microphonePermissionBody,
      noSpeechDetected: voiceCopy.noSpeechDetected,
      voiceInputFailed: voiceCopy.voiceInputFailed,
    },
  });

  const [destination, setDestination] = useState('');
  const [route, setRoute] = useState<NavigationRoute | null>(null);
  const [currentLocation, setCurrentLocation] = useState<NavigationPoint | null>(null);
  const [distanceToDestination, setDistanceToDestination] = useState<number | null>(null);
  const [distanceToStep, setDistanceToStep] = useState<number | null>(null);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [gpsWarning, setGpsWarning] = useState<string | null>(null);
  const [cameraPictureSize, setCameraPictureSize] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [isArrived, setIsArrived] = useState(false);
  const [isLoadingRoute, setIsLoadingRoute] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [visionGuidance, setVisionGuidance] = useState<NavigationVisionGuidance | null>(null);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [isVisionAnalyzing, setIsVisionAnalyzing] = useState(false);
  const [navigationFeed, setNavigationFeed] = useState<NavigationFeedEntry[]>([]);

  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [locationPermission, requestLocationPermission] = Location.useForegroundPermissions();

  const cameraRef = useRef<CameraView>(null);
  const watchRef = useRef<Location.LocationSubscription | null>(null);
  const headingRef = useRef<Location.LocationSubscription | null>(null);
  const headingValueRef = useRef(0);
  const routeRef = useRef<NavigationRoute | null>(null);
  const destinationRef = useRef<NavigationPoint | null>(null);
  const autoVisionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runVisionAnalysisRef = useRef<() => Promise<void>>(async () => undefined);
  const currentLocationRef = useRef<NavigationPoint | null>(null);
  const distanceToStepRef = useRef<number | null>(null);
  const currentStepIndexRef = useRef(0);
  const lastStraightCueAtRef = useRef(0);
  const lastStraightCueLocationRef = useRef<NavigationPoint | null>(null);
  const lastUpcomingTurnCueStepRef = useRef(-1);
  const lastPrepareTurnCueStepRef = useRef(-1);
  const lastTurnCueStepRef = useRef(-1);
  const lastWeakGpsCueAtRef = useRef(0);
  const gpsAccuracyRef = useRef<number | null>(null);
  const arrivalAnnouncedRef = useRef(false);
  const recalcInFlightRef = useRef(false);
  const visionGuidanceRef = useRef<NavigationVisionGuidance | null>(null);
  const visionRequestAbortRef = useRef<AbortController | null>(null);
  const visionBusyRef = useRef(false);
  const lastVisionCueRef = useRef<{ at: number; key: string } | null>(null);
  const lastVisionDangerAtRef = useRef(0);
  const lastAssistantAlertRef = useRef<{ at: number; key: string } | null>(null);
  const lastEmergencyEscalationRef = useRef<{ at: number; key: string } | null>(null);
  const micHoldActiveRef = useRef(false);
  const pendingVoiceReleaseRef = useRef(false);
  const voiceReleaseInFlightRef = useRef(false);
  const lastSpokenRouteErrorRef = useRef<string | null>(null);
  const lastSpokenVoiceErrorRef = useRef<string | null>(null);
  const lastFocusGuidanceCueRef = useRef<{ at: number; key: string } | null>(null);
  const pageAudioEnabledRef = useRef(true);
  const wasFocusedRef = useRef(false);

  const nextStep = route?.steps[currentStepIndex] ?? null;
  const nextWaypoint = nextStep ? { lat: nextStep.lat, lng: nextStep.lng } : null;
  const destinationPoint = route ? { lat: route.dest_lat, lng: route.dest_lng } : null;
  const speakNavigationCue = useCallback(
    (
      text: string,
      languageHint?: string,
      options?: Parameters<typeof playNavigationCue>[2]
    ): Promise<boolean> => {
      if (!pageAudioEnabledRef.current) {
        return Promise.resolve(false);
      }

      return playNavigationCue(text, languageHint ?? language, options);
    },
    [language]
  );
  const appendNavigationFeed = useCallback(
    (entry: {
      body: string;
      dedupeKey?: string;
      icon: ComponentProps<typeof FontAwesome5>['name'];
      level: NavigationFeedTone;
      title: string;
    }) => {
      const title = entry.title.trim();
      const body = entry.body.trim();
      if (!title && !body) {
        return;
      }

      const dedupeKey = entry.dedupeKey ?? `${entry.level}:${title}:${body}`;
      const timestamp = new Intl.DateTimeFormat(getNavigationLocale(language), {
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date());

      startTransition(() => {
        setNavigationFeed((current) => {
          if (current.some((feedEntry) => feedEntry.dedupeKey === dedupeKey)) {
            return current;
          }

          return [
            {
              body: body || title,
              dedupeKey,
              icon: entry.icon,
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              level: entry.level,
              timestamp,
              title: title || body,
            },
            ...current,
          ].slice(0, 18);
        });
      });
    },
    [language]
  );
  const clearNavigationFeed = useCallback(() => {
    startTransition(() => {
      setNavigationFeed([]);
    });
  }, []);

  function clearAutoVisionTimer() {
    if (autoVisionTimerRef.current === null) {
      return;
    }

    clearTimeout(autoVisionTimerRef.current);
    autoVisionTimerRef.current = null;
  }

  useEffect(() => {
    return () => {
      watchRef.current?.remove();
      watchRef.current = null;
      headingRef.current?.remove();
      headingRef.current = null;
      visionRequestAbortRef.current?.abort();
      visionRequestAbortRef.current = null;
      visionBusyRef.current = false;
      currentStepIndexRef.current = 0;
      currentLocationRef.current = null;
      distanceToStepRef.current = null;
      lastStraightCueAtRef.current = 0;
      lastStraightCueLocationRef.current = null;
      lastUpcomingTurnCueStepRef.current = -1;
      lastPrepareTurnCueStepRef.current = -1;
      lastTurnCueStepRef.current = -1;
      lastWeakGpsCueAtRef.current = 0;
      gpsAccuracyRef.current = null;
      arrivalAnnouncedRef.current = false;
      recalcInFlightRef.current = false;
      visionGuidanceRef.current = null;
      lastVisionCueRef.current = null;
      lastVisionDangerAtRef.current = 0;
      lastAssistantAlertRef.current = null;
      lastEmergencyEscalationRef.current = null;
      micHoldActiveRef.current = false;
      pendingVoiceReleaseRef.current = false;
      voiceReleaseInFlightRef.current = false;
      lastFocusGuidanceCueRef.current = null;
      routeRef.current = null;
      destinationRef.current = null;
      clearAutoVisionTimer();
      stopHapticVibration();
      void deactivateKeepAwakeSafely(KEEP_AWAKE_TAG);
      void stopNavigationCue();
    };
  }, []);

  useEffect(() => {
    pageAudioEnabledRef.current = isFocused;

    if (isFocused) {
      return;
    }

    micHoldActiveRef.current = false;
    pendingVoiceReleaseRef.current = false;
    voiceReleaseInFlightRef.current = false;
    clearAutoVisionTimer();
    stopHapticVibration();
    void cancelDestinationRecording().catch(() => undefined);
    void stopNavigationCue().catch(() => undefined);
  }, [cancelDestinationRecording, isFocused]);

  useEffect(() => {
    // Screen announcements temporarily stop page audio; re-arm guidance if navigation stayed focused.
    if (isFocused && !pageAudioEnabledRef.current) {
      pageAudioEnabledRef.current = true;
    }
  });

  usePageAudioStopHandler(() => {
    pageAudioEnabledRef.current = false;
    micHoldActiveRef.current = false;
    pendingVoiceReleaseRef.current = false;
    voiceReleaseInFlightRef.current = false;
    clearAutoVisionTimer();
    stopHapticVibration();
    void cancelDestinationRecording().catch(() => undefined);
    void stopNavigationCue().catch(() => undefined);
  });

  useEffect(() => {
    if (cameraPermission?.granted && cameraError) {
      setCameraError(null);
    }
  }, [cameraError, cameraPermission?.granted]);

  useEffect(() => {
    if (!routeError) {
      lastSpokenRouteErrorRef.current = null;
      return;
    }

    if (lastSpokenRouteErrorRef.current === routeError) {
      return;
    }

    lastSpokenRouteErrorRef.current = routeError;
    void speakNavigationCue(routeError, undefined, { interrupt: true, priority: 'high' });
  }, [routeError, speakNavigationCue]);

  useEffect(() => {
    if (!routeError) {
      return;
    }

    appendNavigationFeed({
      body: routeError,
      dedupeKey: `route-error:${routeError}`,
      icon: 'exclamation-triangle',
      level: 'danger',
      title: copy.routeUnavailable,
    });
  }, [appendNavigationFeed, copy.routeUnavailable, routeError]);

  useEffect(() => {
    if (!voiceInputError) {
      lastSpokenVoiceErrorRef.current = null;
      return;
    }

    if (lastSpokenVoiceErrorRef.current === voiceInputError) {
      return;
    }

    lastSpokenVoiceErrorRef.current = voiceInputError;
    void speakNavigationCue(voiceInputError, undefined, { interrupt: true, priority: 'high' });
  }, [speakNavigationCue, voiceInputError]);

  useEffect(() => {
    if (!gpsWarning) {
      return;
    }

    appendNavigationFeed({
      body: gpsWarning,
      dedupeKey: `gps-warning:${gpsWarning}`,
      icon: 'satellite-dish',
      level: 'warning',
      title: 'GPS',
    });
  }, [appendNavigationFeed, gpsWarning]);

  useEffect(() => {
    if (!route && !isLoadingRoute) {
      void deactivateKeepAwakeSafely(KEEP_AWAKE_TAG);
      return;
    }

    void activateKeepAwakeSafely(KEEP_AWAKE_TAG);

    return () => {
      void deactivateKeepAwakeSafely(KEEP_AWAKE_TAG);
    };
  }, [isLoadingRoute, route]);

  useEffect(() => {
    visionGuidanceRef.current = visionGuidance;
  }, [visionGuidance]);

  function clearTracking() {
    watchRef.current?.remove();
    watchRef.current = null;
    headingRef.current?.remove();
    headingRef.current = null;
  }

  function resetVisionRuntime(clearState: boolean) {
    visionRequestAbortRef.current?.abort();
    visionRequestAbortRef.current = null;
    visionBusyRef.current = false;
    visionGuidanceRef.current = null;
    clearAutoVisionTimer();
    lastVisionCueRef.current = null;
    lastVisionDangerAtRef.current = 0;
    lastAssistantAlertRef.current = null;
    lastEmergencyEscalationRef.current = null;
    stopHapticVibration();

    if (!clearState) {
      return;
    }

    startTransition(() => {
      setVisionGuidance(null);
      setVisionError(null);
      setIsVisionAnalyzing(false);
    });
  }

  function resetRuntimeFlags() {
    currentStepIndexRef.current = 0;
    currentLocationRef.current = null;
    distanceToStepRef.current = null;
    lastStraightCueAtRef.current = 0;
    lastStraightCueLocationRef.current = null;
    lastUpcomingTurnCueStepRef.current = -1;
    lastPrepareTurnCueStepRef.current = -1;
    lastTurnCueStepRef.current = -1;
    lastWeakGpsCueAtRef.current = 0;
    gpsAccuracyRef.current = null;
    arrivalAnnouncedRef.current = false;
    recalcInFlightRef.current = false;
  }

  function resetNavigation(clearRoute: boolean) {
    clearTracking();
    resetRuntimeFlags();
    resetVisionRuntime(true);
    micHoldActiveRef.current = false;
    pendingVoiceReleaseRef.current = false;
    voiceReleaseInFlightRef.current = false;
    routeRef.current = clearRoute ? null : routeRef.current;
    destinationRef.current = clearRoute ? null : destinationRef.current;
    void stopNavigationCue();

    if (!clearRoute) {
      return;
    }

    startTransition(() => {
      setRoute(null);
      setCurrentLocation(null);
      setCurrentStepIndex(0);
      setDistanceToDestination(null);
      setDistanceToStep(null);
      setGpsAccuracy(null);
      setGpsWarning(null);
      setRouteError(null);
      setIsArrived(false);
      setIsLoadingRoute(false);
      setIsRecalculating(false);
    });
  }

  function hasRecentDangerCue() {
    return Date.now() - lastVisionDangerAtRef.current <= RECENT_DANGER_BLOCK_WINDOW_MS;
  }

  async function playSeverityHaptics(severity: NavigationDangerSeverity) {
    switch (severity) {
      case 'high':
        stopHapticVibration();
        await hapticVibrateExact(HIGH_DANGER_VIBRATION_PATTERN, 'heavy');
        return;
      case 'medium':
        stopHapticVibration();
        await hapticVibrateExact(MEDIUM_DANGER_VIBRATION_PATTERN, 'medium');
        return;
      case 'low':
        stopHapticVibration();
        return;
      default:
        stopHapticVibration();
    }
  }

  function normalizeDangerMessagePart(value: string | null | undefined): string | null {
    const normalized = value?.trim().replace(/\s+/g, ' ').replace(/\.+$/g, '') ?? '';
    return normalized ? normalized : null;
  }

  function clampDangerMessage(value: string, maxLength = 500): string {
    if (value.length <= maxLength) {
      return value;
    }

    return `${value.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
  }

  function buildDangerAlertMessage(
    guidance: NavigationVisionGuidance,
    detectedAtIso: string,
    locationPoint: NavigationPoint | null
  ): string {
    const parts: string[] = [];

    for (const candidate of [
      `Severity level: ${guidance.severity === 'high' ? 'High' : 'Medium'}`,
      guidance.dangerDescription
        ? `Danger description: ${guidance.dangerDescription}`
        : guidance.headline,
      guidance.environmentDescription
        ? `Environment description: ${guidance.environmentDescription}`
        : guidance.detailText,
      locationPoint
        ? `Real-time GPS location: ${locationPoint.lat.toFixed(6)}, ${locationPoint.lng.toFixed(6)}`
        : null,
      `Timestamp: ${detectedAtIso}`,
    ]) {
      const normalized = normalizeDangerMessagePart(candidate);
      if (!normalized) {
        continue;
      }

      const isDuplicate = parts.some(
        (existing) => existing.toLowerCase() === normalized.toLowerCase()
      );
      if (!isDuplicate) {
        parts.push(normalized);
      }
    }

    return clampDangerMessage(parts.join('. ') || 'Danger detected');
  }

  async function maybeSendAssistantDangerAlert(guidance: NavigationVisionGuidance) {
    if (!guidance.assistantAlertNeeded) {
      return;
    }

    const locationPoint = currentLocationRef.current;
    if (!locationPoint) {
      return;
    }

    const now = Date.now();
    const previousAlert = lastAssistantAlertRef.current;
    if (
      previousAlert?.key === guidance.dedupeKey &&
      now - previousAlert.at < ASSISTANT_ALERT_SAME_KEY_COOLDOWN_MS
    ) {
      return;
    }

    if (
      previousAlert &&
      previousAlert.key !== guidance.dedupeKey &&
      now - previousAlert.at < ASSISTANT_ALERT_ANY_KEY_COOLDOWN_MS
    ) {
      return;
    }

    const nextAlertMarker = {
      at: now,
      key: guidance.dedupeKey,
    };
    lastAssistantAlertRef.current = nextAlertMarker;

    try {
      const detectedAtIso = new Date().toISOString();
      const response = await sendNavigationDangerAlert({
        accuracy: gpsAccuracyRef.current,
        hazard_type: guidance.alertType,
        latitude: locationPoint.lat,
        longitude: locationPoint.lng,
        message: buildDangerAlertMessage(guidance, detectedAtIso, locationPoint),
        risk_level: guidance.severity === 'high' ? 'HIGH' : 'MEDIUM',
        trigger_source: 'navigation_ai',
      });

      if (response.assistant_alert_sent || response.created) {
        appendNavigationFeed({
          body: joinNavigationSentences([
            guidance.headline,
            guidance.environmentDescription,
            `GPS shared: ${locationPoint.lat.toFixed(5)}, ${locationPoint.lng.toFixed(5)}`,
          ]),
          dedupeKey: `assistant-alert:${guidance.dedupeKey}`,
          icon: 'bell',
          level: guidance.severity === 'high' ? 'danger' : 'warning',
          title: lowVisionUiCopy.assistantAlertTitle,
        });
      }
    } catch {
      if (lastAssistantAlertRef.current === nextAlertMarker) {
        lastAssistantAlertRef.current = previousAlert;
      }
      // Danger alerts are best-effort. Local voice and vibration remain primary safety signals.
    }
  }

  async function maybeTriggerEmergencyEscalation(guidance: NavigationVisionGuidance) {
    if (guidance.severity !== 'high') {
      return;
    }

    const appState = useAppStore.getState();
    const activeSession = appState.activeSession;
    const hasActiveEmergencySession =
      appState.isEmergencyActive ||
      (activeSession?.session_type === 'emergency' &&
        !['ended', 'cancelled'].includes(activeSession.status));
    if (hasActiveEmergencySession) {
      return;
    }

    const now = Date.now();
    const previousEmergency = lastEmergencyEscalationRef.current;
    if (
      previousEmergency?.key === guidance.dedupeKey &&
      now - previousEmergency.at < EMERGENCY_ESCALATION_REPEAT_COOLDOWN_MS
    ) {
      return;
    }

    const nextEmergencyMarker = {
      at: now,
      key: guidance.dedupeKey,
    };
    lastEmergencyEscalationRef.current = nextEmergencyMarker;

    try {
      const detectedAtIso = new Date().toISOString();
      const locationPoint = currentLocationRef.current;
      await triggerEmergency({
        alertType: 'hazard',
        announce: false,
        locationOverride: locationPoint
          ? {
              accuracy: gpsAccuracyRef.current,
              latitude: locationPoint.lat,
              longitude: locationPoint.lng,
            }
          : undefined,
        message: buildDangerAlertMessage(
          guidance,
          detectedAtIso,
          locationPoint
        ),
        navigate: true,
        riskLevel: 'HIGH',
        triggerSource: 'hazard',
      });

      appendNavigationFeed({
        body: joinNavigationSentences([
          guidance.headline,
          guidance.environmentDescription,
          'Emergency outreach started with the linked assistant.',
        ]),
        dedupeKey: `emergency:${guidance.dedupeKey}`,
        icon: 'phone-alt',
        level: 'danger',
        title: lowVisionUiCopy.emergencyAlertTitle,
      });
    } catch {
      if (lastEmergencyEscalationRef.current === nextEmergencyMarker) {
        lastEmergencyEscalationRef.current = previousEmergency;
      }
      // Emergency escalation is best-effort. Core guidance must remain responsive.
    }
  }

  function normalizeVoiceCommand(value: string): string {
    return value
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function repeatCurrentGuidance() {
    const cue = isArrived
      ? copy.arrived
      : visionGuidance?.spokenText
        ? visionGuidance.spokenText
        : route && isBlindMode
          ? distanceToStep !== null && distanceToStep <= turnGeofenceMeters
            ? buildBlindImmediateInstruction(route, currentStepIndex, language)
            : buildBlindStepByStepInstruction(route, currentStepIndex, distanceToStep, language)
          : distanceToStep !== null && distanceToStep <= turnGeofenceMeters
            ? getTurnInstruction(nextStep, language, 'now')
            : buildUpcomingTurnInstruction(nextStep, distanceToStep, language);
    void speakNavigationCue(cue, language, { interrupt: true, priority: 'high' });
  }

  async function handleVoiceTranscript(transcript: string | null) {
    const spoken = transcript?.trim() ?? '';
    if (!spoken) {
      await speakNavigationCue(voiceCopy.noSpeechDetected, language, {
        interrupt: true,
        priority: 'high',
      });
      return;
    }

    const normalized = normalizeVoiceCommand(spoken);
    if (STOP_NAVIGATION_COMMANDS.has(normalized)) {
      if (route) {
        resetNavigation(true);
        await speakNavigationCue(copy.stop, language, { interrupt: true, priority: 'critical' });
      } else {
        await speakNavigationCue(permissionBody ?? copy.setupHint, language, {
          interrupt: true,
          priority: 'high',
        });
      }
      return;
    }

    if (REPEAT_GUIDANCE_COMMANDS.has(normalized)) {
      if (route) {
        repeatCurrentGuidance();
      } else {
        await speakNavigationCue(permissionBody ?? copy.setupHint, language, {
          interrupt: true,
          priority: 'high',
        });
      }
      return;
    }

    if (GUIDANCE_SETUP_COMMANDS.has(normalized)) {
      if (route) {
        repeatCurrentGuidance();
      } else {
        await speakNavigationCue(
          permissionBody ?? (isBlindMode ? blindUiCopy.voiceControlBody : voiceCopy.destinationHint),
          language,
          {
            interrupt: true,
            priority: 'high',
          }
        );
      }
      return;
    }

    setDestination(spoken);
    await startNavigation(spoken);
  }

  async function finishHeldVoiceCapture() {
    if (voiceReleaseInFlightRef.current) {
      return;
    }

    voiceReleaseInFlightRef.current = true;
    pendingVoiceReleaseRef.current = false;

    try {
      const transcript = await stopDestinationRecording();
      await handleVoiceTranscript(transcript);
    } catch {
      // Voice capture errors are announced by the voice-input hook effect.
    } finally {
      voiceReleaseInFlightRef.current = false;
    }
  }

  async function handleMicrophonePressIn() {
    if (isProcessingVoiceDestination || isLoadingRoute || isDestinationRecording) {
      return;
    }

    micHoldActiveRef.current = true;
    pendingVoiceReleaseRef.current = false;
    setRouteError(null);
    clearVoiceInputError();

    try {
      await stopNavigationCue();
      await startDestinationRecording();

      if (!micHoldActiveRef.current || pendingVoiceReleaseRef.current) {
        await finishHeldVoiceCapture();
      }
    } catch {
      micHoldActiveRef.current = false;
      pendingVoiceReleaseRef.current = false;
    }
  }

  async function handleMicrophonePressOut() {
    micHoldActiveRef.current = false;

    if (isDestinationRecording) {
      await finishHeldVoiceCapture();
      return;
    }

    pendingVoiceReleaseRef.current = true;
  }

  function resolveRouteError(error: unknown) {
    const fallback = copy.routeUnavailable;
    if (!(error instanceof Error) || !error.message) {
      return fallback;
    }

    const message = error.message.toLowerCase();
    if (message.includes('destination not found')) {
      return copy.destinationNotFound;
    }
    if (message.includes('no route')) {
      return copy.noRouteFound;
    }
    if (
      message.includes('timed out') ||
      message.includes('unable to reach the backend') ||
      message.includes('network request failed')
    ) {
      return copy.routeUnavailable;
    }
    return error.message;
  }

  const handleCameraReady = useCallback(() => {
    setCameraError(null);
    void resolveCameraPictureSize(cameraRef.current, 'navigation_realtime').then((pictureSize) => {
      if (!pictureSize) {
        return;
      }

      setCameraPictureSize((current) => (current === pictureSize ? current : pictureSize));
    });
  }, []);

  async function ensureRequiredPermissions() {
    let locationGranted = locationPermission?.granted ?? false;

    if (!locationGranted) {
      const response = await requestLocationPermission();
      locationGranted = response.granted;
    }

    if (!locationGranted) {
      throw new Error(copy.locationPermissionBody);
    }

    let cameraGranted = cameraPermission?.granted ?? false;
    if (!cameraGranted) {
      if (cameraPermission?.canAskAgain === false) {
        throw new Error(copy.cameraPermissionBody);
      }

      const response = await requestCameraPermission();
      cameraGranted = response.granted;
    }

    if (!cameraGranted) {
      throw new Error(copy.cameraPermissionBody);
    }

    setCameraError(null);
  }

  const handleRequestLocationAccess = useCallback(async () => {
    clearVoiceInputError();
    setRouteError(null);

    try {
      const response = await requestLocationPermission();
      if (!response.granted) {
        setRouteError(copy.locationPermissionBody);
      }
    } catch {
      setRouteError(copy.locationPermissionBody);
    }
  }, [clearVoiceInputError, copy.locationPermissionBody, requestLocationPermission]);

  const handleRequestCameraAccess = useCallback(async () => {
    clearVoiceInputError();
    setRouteError(null);

    try {
      if (cameraPermission?.canAskAgain === false) {
        setRouteError(copy.cameraPermissionBody);
        return;
      }

      const response = await requestCameraPermission();
      if (!response.granted) {
        setRouteError(copy.cameraPermissionBody);
        return;
      }

      setCameraError(null);
    } catch {
      setRouteError(copy.cameraPermissionBody);
    }
  }, [
    cameraPermission?.canAskAgain,
    clearVoiceInputError,
    copy.cameraPermissionBody,
    requestCameraPermission,
  ]);

  function updateUiForPosition(
    locationPoint: NavigationPoint,
    values: {
      distanceStep: number | null;
      distanceDestination: number | null;
      accuracy: number | null;
      warning: string | null;
    }
  ) {
    const { distanceStep, distanceDestination, accuracy, warning } = values;
    currentLocationRef.current = locationPoint;
    distanceToStepRef.current = distanceStep;
    gpsAccuracyRef.current = accuracy;
    startTransition(() => {
      setCurrentLocation(locationPoint);
      setDistanceToStep(distanceStep);
      setDistanceToDestination(distanceDestination);
      setGpsAccuracy(accuracy);
      setGpsWarning(warning);
    });
  }

  async function recalculateRoute(from: NavigationPoint) {
    const activeRoute = routeRef.current;
    if (!activeRoute) {
      recalcInFlightRef.current = false;
      return;
    }

    startTransition(() => {
      setIsRecalculating(true);
      setRouteError(null);
    });

    appendNavigationFeed({
      body: copy.recalculating,
      dedupeKey: `reroute:${Math.round(from.lat * 10000)}:${Math.round(from.lng * 10000)}:${currentStepIndexRef.current}`,
      icon: 'sync-alt',
      level: 'warning',
      title: lowVisionUiCopy.reroutingTitle,
    });

    try {
      const refreshedRoute = await fetchNavigationRoute({
        origin_lat: from.lat,
        origin_lng: from.lng,
        dest_lat: activeRoute.dest_lat,
        dest_lng: activeRoute.dest_lng,
        destination: activeRoute.destination_label ?? destination.trim(),
        language,
        travel_mode: 'walking',
      });

      if (!refreshedRoute.steps.length) {
        throw new Error(copy.noRouteFound);
      }

      const nextIndex = getNextActionableStepIndex(refreshedRoute.steps, 0);
      const refreshedDistanceToStep = haversineDistanceMeters(from, {
        lat: refreshedRoute.steps[nextIndex].lat,
        lng: refreshedRoute.steps[nextIndex].lng,
      });
      routeRef.current = refreshedRoute;
      destinationRef.current = { lat: refreshedRoute.dest_lat, lng: refreshedRoute.dest_lng };
      currentStepIndexRef.current = nextIndex;
      lastUpcomingTurnCueStepRef.current = -1;
      lastPrepareTurnCueStepRef.current = -1;
      lastTurnCueStepRef.current = -1;
      lastStraightCueAtRef.current = 0;
      lastStraightCueLocationRef.current = null;
      currentLocationRef.current = from;
      distanceToStepRef.current = refreshedDistanceToStep;

      startTransition(() => {
        setRoute(refreshedRoute);
        setCurrentStepIndex(nextIndex);
        setDistanceToStep(refreshedDistanceToStep);
        setDistanceToDestination(
          haversineDistanceMeters(from, {
            lat: refreshedRoute.dest_lat,
            lng: refreshedRoute.dest_lng,
          })
        );
        setIsRecalculating(false);
      });

      void speakNavigationCue(
        isBlindMode
          ? buildBlindStepByStepInstruction(
              refreshedRoute,
              nextIndex,
              refreshedDistanceToStep,
              language
            )
          : buildUpcomingTurnInstruction(
              refreshedRoute.steps[nextIndex] ?? null,
              refreshedDistanceToStep,
              language
            ),
        language,
        {
          interrupt: !hasRecentDangerCue(),
          priority: hasRecentDangerCue() ? 'normal' : 'high',
        }
      );
    } catch (error) {
      startTransition(() => {
        setIsRecalculating(false);
        setRouteError(resolveRouteError(error));
      });
    } finally {
      recalcInFlightRef.current = false;
    }
  }

  function finishNavigation() {
    if (arrivalAnnouncedRef.current) {
      return;
    }

    appendNavigationFeed({
      body: copy.arrived,
      dedupeKey: `arrival:${routeRef.current?.dest_lat ?? 'x'}:${routeRef.current?.dest_lng ?? 'y'}`,
      icon: 'map-marker-alt',
      level: 'success',
      title: copy.screenTitle,
    });

    arrivalAnnouncedRef.current = true;
    clearTracking();
    stopHapticVibration();
    void hapticFeedback('success');
    void speakNavigationCue(copy.arrived, language, { interrupt: true, priority: 'critical' });

    startTransition(() => {
      setIsArrived(true);
      setDistanceToDestination(0);
      setDistanceToStep(0);
      setIsRecalculating(false);
    });
  }

  const runVisionAnalysis = useCallback(async () => {
    if (!routeRef.current || arrivalAnnouncedRef.current) {
      return;
    }

    if (!visionEnabled) {
      startTransition(() => {
        setVisionGuidance(null);
        setVisionError(visionCopy.aiVisionUnavailable);
        setIsVisionAnalyzing(false);
      });
      return;
    }

    if (!cameraPermission?.granted || cameraError || !cameraRef.current) {
      visionGuidanceRef.current = null;
      startTransition(() => {
        setVisionGuidance(null);
        setVisionError(cameraError ?? copy.cameraPermissionBody);
        setIsVisionAnalyzing(false);
      });
      return;
    }

    if (visionBusyRef.current) {
      return;
    }

    visionBusyRef.current = true;
    startTransition(() => {
      setIsVisionAnalyzing(true);
      setVisionError(null);
    });

    const controller = new AbortController();
    visionRequestAbortRef.current = controller;
    let photo: CameraCapturedPicture | undefined;

    try {
      photo = await cameraRef.current.takePictureAsync({
        quality: 0.34,
        shutterSound: false,
        skipProcessing: true,
      });

      if (controller.signal.aborted || !routeRef.current) {
        return;
      }

      const activeStep = routeRef.current.steps[currentStepIndexRef.current] ?? null;
      const previousGuidance = visionGuidanceRef.current;
      const routeInstruction =
        activeStep && activeStep.maneuver_type !== 'arrive'
          ? getTurnInstruction(
              activeStep,
              language,
              distanceToStepRef.current !== null &&
                distanceToStepRef.current <= turnGeofenceMeters
                ? 'now'
                : 'upcoming'
            )
          : null;
      const continueInstruction =
        activeStep?.maneuver_type === 'arrive'
          ? null
          : getTurnInstruction(null, language, 'upcoming');
      const result = await analyzeEnvironmentCapture({
        analysisMode: 'realtime',
        fileUri: photo.uri,
        language,
        mimeType: getMimeType(photo),
        signal: controller.signal,
        userProfile: analysisUserProfile,
      });

      if (controller.signal.aborted) {
        return;
      }

      const guidance = buildNavigationVisionGuidance(result, {
        language,
        routeContext: {
          continueInstruction,
          distanceToStepMeters: distanceToStepRef.current,
          nextStep: activeStep,
          recentlyDangerous:
            previousGuidance?.severity === 'high' || previousGuidance?.severity === 'medium',
          routeInstruction,
        },
      });

      visionGuidanceRef.current = guidance;
      startTransition(() => {
        setVisionGuidance(guidance);
        setVisionError(null);
      });

      const cue = guidance.spokenText.trim();
      if (!cue) {
        return;
      }

      const now = Date.now();
      const previousCue = lastVisionCueRef.current;
      const riskRank = getNavigationVisionRiskRank(guidance.riskLevel);
      const cooldown =
        riskRank >= 3
          ? visionDangerRepeatCooldownMs
          : riskRank >= 1
            ? visionWarningRepeatCooldownMs
            : VISION_CLEAR_REPEAT_COOLDOWN_MS;

      if (riskRank >= 2) {
        lastVisionDangerAtRef.current = now;
      }

      if (previousCue?.key === guidance.dedupeKey && now - previousCue.at < cooldown) {
        return;
      }

      lastVisionCueRef.current = {
        at: now,
        key: guidance.dedupeKey,
      };

      void playSeverityHaptics(guidance.severity);
      void maybeSendAssistantDangerAlert(guidance);
      void maybeTriggerEmergencyEscalation(guidance);

      await speakNavigationCue(cue, undefined, {
        interrupt: guidance.interrupt,
        pitch: guidance.interrupt ? 1.04 : 1,
        priority:
          guidance.severity === 'high'
            ? 'critical'
            : guidance.severity === 'medium'
              ? 'high'
              : 'normal',
        rate: guidance.severity === 'high' ? 1.02 : guidance.interrupt ? 0.98 : 0.94,
      });
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return;
      }

      const message =
        error instanceof Error && error.message
          ? error.message
          : visionCopy.aiVisionUnavailable;

      visionGuidanceRef.current = null;
      startTransition(() => {
        setVisionGuidance(null);
        setVisionError(message);
      });
    } finally {
      cleanupCapturedFile(photo?.uri);
      if (visionRequestAbortRef.current === controller) {
        visionRequestAbortRef.current = null;
      }
      visionBusyRef.current = false;
      startTransition(() => {
        setIsVisionAnalyzing(false);
      });
    }
  }, [
    analysisUserProfile,
    cameraError,
    cameraPermission?.granted,
    copy.cameraPermissionBody,
    language,
    maybeSendAssistantDangerAlert,
    maybeTriggerEmergencyEscalation,
    playSeverityHaptics,
    speakNavigationCue,
    turnGeofenceMeters,
    visionDangerRepeatCooldownMs,
    visionCopy.aiVisionUnavailable,
    visionEnabled,
    visionWarningRepeatCooldownMs,
  ]);

  useEffect(() => {
    runVisionAnalysisRef.current = runVisionAnalysis;
  }, [runVisionAnalysis]);

  useEffect(() => {
    if (!route || isArrived) {
      resetVisionRuntime(true);
      return;
    }

    if (!visionEnabled) {
      resetVisionRuntime(false);
      startTransition(() => {
        setVisionGuidance(null);
        setVisionError(visionCopy.aiVisionUnavailable);
        setIsVisionAnalyzing(false);
      });
      return;
    }

    if (!cameraPermission?.granted || cameraError) {
      resetVisionRuntime(false);
      startTransition(() => {
        setVisionGuidance(null);
        setVisionError(cameraError ?? copy.cameraPermissionBody);
        setIsVisionAnalyzing(false);
      });
    }
  }, [
    cameraError,
    cameraPermission?.granted,
    copy.cameraPermissionBody,
    isArrived,
    route,
    visionCopy.aiVisionUnavailable,
    visionEnabled,
  ]);

  useEffect(() => {
    clearAutoVisionTimer();

    if (
      !isFocused ||
      !route ||
      isArrived ||
      !visionEnabled ||
      !cameraPermission?.granted ||
      Boolean(cameraError)
    ) {
      return;
    }

    let cancelled = false;

    const scheduleNextAnalysis = (delayMs: number) => {
      autoVisionTimerRef.current = setTimeout(() => {
        void (async () => {
          if (cancelled) {
            return;
          }

          try {
            await runVisionAnalysisRef.current();
          } finally {
            if (!cancelled) {
              scheduleNextAnalysis(autoVisionAnalysisIntervalMs);
            }
          }
        })();
      }, delayMs);
    };

    scheduleNextAnalysis(autoVisionAnalysisInitialDelayMs);

    return () => {
      cancelled = true;
      clearAutoVisionTimer();
    };
  }, [
    autoVisionAnalysisInitialDelayMs,
    autoVisionAnalysisIntervalMs,
    cameraError,
    cameraPermission?.granted,
    isArrived,
    isFocused,
    route,
    visionEnabled,
  ]);

  function handlePositionUpdate(position: Location.LocationObject) {
    const activeRoute = routeRef.current;
    const routeDestination = destinationRef.current;
    const activeStep = activeRoute?.steps[currentStepIndexRef.current] ?? null;
    const locationPoint = {
      lat: position.coords.latitude,
      lng: position.coords.longitude,
    };
    const accuracy = typeof position.coords.accuracy === 'number' ? position.coords.accuracy : null;
    const warning = accuracy !== null && accuracy > WEAK_GPS_ACCURACY_METERS ? copy.gpsWeak : null;
    const distanceDestination = routeDestination
      ? haversineDistanceMeters(locationPoint, routeDestination)
      : null;
    const distanceStep = activeStep
      ? haversineDistanceMeters(locationPoint, { lat: activeStep.lat, lng: activeStep.lng })
      : null;

    updateUiForPosition(locationPoint, {
      distanceStep,
      distanceDestination,
      accuracy,
      warning,
    });

    if (warning && Date.now() - lastWeakGpsCueAtRef.current > 30000) {
      lastWeakGpsCueAtRef.current = Date.now();
      void speakNavigationCue(copy.gpsWeak, language, { priority: 'low' });
    }

    if (!activeRoute || !activeStep || distanceStep === null) {
      return;
    }

    void api
      .post('/navigation/location', {
        latitude: locationPoint.lat,
        longitude: locationPoint.lng,
        heading: headingValueRef.current,
        accuracy: position.coords.accuracy,
        step_lat: activeStep.lat,
        step_lng: activeStep.lng,
        language,
      })
      .catch(() => undefined);

    if (
      activeRoute.geometry.length >= 2 &&
      routeDestination &&
      !recalcInFlightRef.current &&
      pointToPolylineDistanceMeters(locationPoint, activeRoute.geometry) > OFF_ROUTE_DISTANCE_METERS
    ) {
      recalcInFlightRef.current = true;
      void speakNavigationCue(copy.recalculating, language, {
        interrupt: true,
        priority: 'high',
      });
      void recalculateRoute(locationPoint);
      return;
    }

    const activeVisionRisk = getNavigationVisionRiskRank(
      visionGuidanceRef.current?.riskLevel ?? 'none'
    );
    const dangerCueCoolingDown =
      activeVisionRisk >= 2 &&
      lastVisionCueRef.current &&
      Date.now() - lastVisionCueRef.current.at < visionWarningRepeatCooldownMs;

    if (activeStep.maneuver_type === 'arrive') {
      if (distanceStep <= turnGeofenceMeters) {
        finishNavigation();
        return;
      }

      if (dangerCueCoolingDown) {
        return;
      }

      const now = Date.now();
      const movedEnough =
        !lastStraightCueLocationRef.current ||
        haversineDistanceMeters(locationPoint, lastStraightCueLocationRef.current) >=
          continueCueMovementMeters;
      const timeReady = now - lastStraightCueAtRef.current >= continueCueIntervalMs;

      if (!movedEnough || !timeReady) {
        return;
      }

      lastStraightCueAtRef.current = now;
      lastStraightCueLocationRef.current = locationPoint;
      void speakNavigationCue(
        isBlindMode
          ? buildBlindStepByStepInstruction(
              activeRoute,
              currentStepIndexRef.current,
              distanceStep,
              language
            )
          : buildDestinationApproachInstruction(distanceStep, language),
        language,
        { priority: isBlindMode ? 'normal' : 'low' }
      );
      return;
    }

    if (
      distanceStep <= upcomingTurnCueDistanceMeters &&
      distanceStep > turnGeofenceMeters &&
      lastUpcomingTurnCueStepRef.current !== currentStepIndexRef.current
    ) {
      lastUpcomingTurnCueStepRef.current = currentStepIndexRef.current;
      void speakNavigationCue(
        isBlindMode
          ? buildBlindStepByStepInstruction(
              activeRoute,
              currentStepIndexRef.current,
              distanceStep,
              language
            )
          : buildUpcomingTurnInstruction(activeStep, distanceStep, language),
        language,
        {
          interrupt: distanceStep <= turnGeofenceMeters + 4 || !hasRecentDangerCue(),
          priority: 'high',
        }
      );
    }

    if (
      isBlindMode &&
      distanceStep <= prepareTurnCueDistanceMeters &&
      distanceStep > turnGeofenceMeters &&
      lastPrepareTurnCueStepRef.current !== currentStepIndexRef.current
    ) {
      lastPrepareTurnCueStepRef.current = currentStepIndexRef.current;
      void speakNavigationCue(
        buildPrepareTurnInstruction(activeRoute, currentStepIndexRef.current, distanceStep, language),
        language,
        {
          interrupt: !hasRecentDangerCue(),
          priority: 'high',
        }
      );
    }

    if (distanceStep <= turnGeofenceMeters && lastTurnCueStepRef.current !== currentStepIndexRef.current) {
      lastTurnCueStepRef.current = currentStepIndexRef.current;
      void hapticFeedback('medium');
      void speakNavigationCue(
        isBlindMode
          ? buildBlindImmediateInstruction(activeRoute, currentStepIndexRef.current, language)
          : getTurnInstruction(activeStep, language, 'now'),
        language,
        {
          interrupt: true,
          priority: 'critical',
        }
      );

      const nextIndex = getNextActionableStepIndex(activeRoute.steps, currentStepIndexRef.current + 1);
      const nextRouteStep = activeRoute.steps[nextIndex] ?? null;
      const nextDistanceToStep = nextRouteStep
        ? haversineDistanceMeters(locationPoint, {
            lat: nextRouteStep.lat,
            lng: nextRouteStep.lng,
          })
        : 0;
      currentStepIndexRef.current = nextIndex;
      distanceToStepRef.current = nextDistanceToStep;
      lastStraightCueAtRef.current = 0;
      lastStraightCueLocationRef.current = locationPoint;
      lastPrepareTurnCueStepRef.current = -1;
      lastUpcomingTurnCueStepRef.current =
        isBlindMode && !hasRecentDangerCue() ? nextIndex : -1;

      if (isBlindMode && !hasRecentDangerCue()) {
        void speakNavigationCue(
          buildFollowUpStepByStepInstruction(
            activeRoute,
            nextIndex,
            nextDistanceToStep,
            language
          ),
          language,
          { priority: 'high' }
        );
      }

      startTransition(() => {
        setCurrentStepIndex(nextIndex);
        setDistanceToStep(nextDistanceToStep);
      });
      return;
    }

    if (distanceStep <= continueStraightMinMeters) {
      return;
    }

    if (dangerCueCoolingDown) {
      return;
    }

    const now = Date.now();
    const movedEnough =
      !lastStraightCueLocationRef.current ||
      haversineDistanceMeters(locationPoint, lastStraightCueLocationRef.current) >=
        continueCueMovementMeters;
    const timeReady = now - lastStraightCueAtRef.current >= continueCueIntervalMs;

    if (!movedEnough || !timeReady) {
      return;
    }

    lastStraightCueAtRef.current = now;
    lastStraightCueLocationRef.current = locationPoint;
    void speakNavigationCue(
      isBlindMode
        ? buildBlindStepByStepInstruction(activeRoute, currentStepIndexRef.current, distanceStep, language)
        : buildContinueStraightInstruction(distanceStep, language),
      language,
      { priority: 'low' }
    );
  }

  async function startNavigation(destinationOverride?: string) {
    const requestedDestination = (destinationOverride ?? destination).trim();
    if (!requestedDestination) {
      setRouteError(copy.destinationNotFound);
      return;
    }

    clearNavigationFeed();
    resetNavigation(false);
    routeRef.current = null;
    destinationRef.current = null;
    startTransition(() => {
      setRoute(null);
      setCurrentLocation(null);
      setCurrentStepIndex(0);
      setDistanceToDestination(null);
      setDistanceToStep(null);
      setGpsAccuracy(null);
      setGpsWarning(null);
      setIsRecalculating(false);
      setVisionGuidance(null);
      setVisionError(null);
      setIsVisionAnalyzing(false);
    });
    setRouteError(null);
    setIsArrived(false);
    setIsLoadingRoute(true);
    void speakNavigationCue(copy.calculatingRoute, language, {
      interrupt: true,
      priority: 'high',
    });

    try {
      await ensureRequiredPermissions();
      const originFix = await getHighAccuracyLocation({
        allowCached: true,
        bestForNavigation: true,
        maxAgeMs: 12000,
        requiredAccuracyMeters: 45,
        timeoutMs: 15000,
      });
      const origin = { lat: originFix.latitude, lng: originFix.longitude };

      const fetchedRoute = await fetchNavigationRoute({
        origin_lat: origin.lat,
        origin_lng: origin.lng,
        destination: requestedDestination,
        language,
        travel_mode: 'walking',
      });

      if (!fetchedRoute.steps.length) {
        throw new Error(copy.noRouteFound);
      }

      const nextIndex = getNextActionableStepIndex(fetchedRoute.steps, 0);
      routeRef.current = fetchedRoute;
      destinationRef.current = { lat: fetchedRoute.dest_lat, lng: fetchedRoute.dest_lng };
      currentStepIndexRef.current = nextIndex;
      currentLocationRef.current = origin;
      distanceToStepRef.current = haversineDistanceMeters(origin, {
        lat: fetchedRoute.steps[nextIndex].lat,
        lng: fetchedRoute.steps[nextIndex].lng,
      });
      setVisionError(visionEnabled ? null : visionCopy.aiVisionUnavailable);

      startTransition(() => {
        setCurrentLocation(origin);
        setRoute(fetchedRoute);
        setCurrentStepIndex(nextIndex);
        setGpsAccuracy(originFix.accuracy ?? null);
        setGpsWarning(
          originFix.accuracy !== undefined && originFix.accuracy !== null &&
            originFix.accuracy > WEAK_GPS_ACCURACY_METERS
            ? copy.gpsWeak
            : null
        );
        setDistanceToDestination(
          haversineDistanceMeters(origin, {
            lat: fetchedRoute.dest_lat,
            lng: fetchedRoute.dest_lng,
          })
        );
        setDistanceToStep(
          haversineDistanceMeters(origin, {
            lat: fetchedRoute.steps[nextIndex].lat,
            lng: fetchedRoute.steps[nextIndex].lng,
          })
        );
      });
      gpsAccuracyRef.current = originFix.accuracy ?? null;

      appendNavigationFeed({
        body: joinNavigationSentences([
          fetchedRoute.destination_label?.trim() || requestedDestination,
          isBlindMode
            ? buildBlindStepByStepInstruction(
                fetchedRoute,
                nextIndex,
                distanceToStepRef.current,
                language
              )
            : buildUpcomingTurnInstruction(
                fetchedRoute.steps[nextIndex] ?? null,
                distanceToStepRef.current,
                language
              ),
          `${lowVisionUiCopy.distanceRemainingLabel}: ${formatDistanceForDisplay(
            fetchedRoute.total_distance
          )}`,
        ]),
        dedupeKey: `route-start:${fetchedRoute.dest_lat}:${fetchedRoute.dest_lng}:${Math.round(
          fetchedRoute.total_distance
        )}`,
        icon: 'route',
        level: 'success',
        title: lowVisionUiCopy.routeGeneratedTitle,
      });

      void hapticFeedback('success');
      void speakNavigationCue(
        isBlindMode
          ? buildRouteReadyStepByStepInstruction(
              fetchedRoute,
              nextIndex,
              distanceToStepRef.current,
              language
            )
          : buildRouteReadyInstruction(
              fetchedRoute.steps[nextIndex] ?? null,
              distanceToStepRef.current,
              language
            ),
        language,
        { interrupt: true, priority: 'high' }
      );

      headingRef.current = await Location.watchHeadingAsync((heading) => {
        const resolvedHeading =
          typeof heading.trueHeading === 'number' && heading.trueHeading >= 0
            ? heading.trueHeading
            : heading.magHeading;
        if (typeof resolvedHeading === 'number' && Number.isFinite(resolvedHeading)) {
          headingValueRef.current = resolvedHeading;
        }
      }).catch(() => null);

      watchRef.current = await watchHighAccuracyPosition(
        (position) => handlePositionUpdate(position),
        (error) => {
          const message = getLocationErrorMessage(error) || copy.gpsUnavailable;
          startTransition(() => {
            setRouteError(message);
          });
        },
        {
          bestForNavigation: true,
          distanceInterval: locationDistanceIntervalMeters,
          timeInterval: locationUpdateIntervalMs,
        }
      );
    } catch (error) {
      void hapticFeedback('error');
      startTransition(() => {
        setRouteError(resolveRouteError(error));
      });
    } finally {
      setIsLoadingRoute(false);
    }
  }

  const showCameraPreview = cameraPermission?.granted && !cameraError;
  const manualVisionCaptureDisabled =
    !route || !showCameraPreview || !visionEnabled || isArrived || isVisionAnalyzing;
  const visionRiskRank = getNavigationVisionRiskRank(visionGuidance?.riskLevel ?? 'none');
  const permissionBody = !cameraPermission?.granted
    ? copy.cameraPermissionBody
    : !locationPermission?.granted
      ? copy.locationPermissionBody
      : null;
  const upcomingTurnText = isArrived
    ? copy.arrived
    : buildUpcomingTurnInstruction(nextStep, distanceToStep, language);
  const spokenRouteGuidanceText = route
    ? isBlindMode
      ? distanceToStep !== null && distanceToStep <= turnGeofenceMeters
        ? buildBlindImmediateInstruction(route, currentStepIndex, language)
        : buildBlindStepByStepInstruction(route, currentStepIndex, distanceToStep, language)
      : distanceToStep !== null && distanceToStep <= turnGeofenceMeters
        ? getTurnInstruction(nextStep, language, 'now')
        : upcomingTurnText || copy.routeReady
    : null;
  const commandVoiceHint =
    'commandHint' in voiceCopy
      ? voiceCopy.commandHint
      : 'Press and hold to say a destination or a command like repeat or stop.';
  const destinationVoiceHint =
    'destinationHint' in voiceCopy
      ? voiceCopy.destinationHint
      : 'Press and hold to speak the destination. Release to start navigation automatically.';
  const micAccessibilityHint = route ? commandVoiceHint : destinationVoiceHint;
  const micDisabled = (isProcessingVoiceDestination || isLoadingRoute) && !isDestinationRecording;
  const screenReaderStatus = isDestinationRecording
    ? voiceCopy.listening
    : isProcessingVoiceDestination
      ? voiceCopy.processingVoice
      : isLoadingRoute
        ? copy.searchingRoute
        : isRecalculating
          ? copy.recalculating
          : routeError ??
            voiceInputError ??
            gpsWarning ??
            (route
              ? visionGuidance?.spokenText || spokenRouteGuidanceText || copy.routeReady
              : permissionBody ?? copy.setupHint);

  useEffect(() => {
    const gainedFocus = isFocused && !wasFocusedRef.current;
    wasFocusedRef.current = isFocused;

    if (
      !gainedFocus ||
      !pageAudioEnabledRef.current ||
      isLoadingRoute ||
      routeError ||
      voiceInputError
    ) {
      return;
    }

    const cue = isArrived
      ? copy.arrived
      : route
        ? visionGuidance?.spokenText?.trim() || spokenRouteGuidanceText || copy.routeReady
        : permissionBody ?? (isBlindMode ? blindUiCopy.voiceControlBody : copy.setupHint);

    const trimmedCue = cue?.trim();
    if (!trimmedCue) {
      return;
    }

    const cueKey = [
      route ? `route:${route.dest_lat}:${route.dest_lng}:${currentStepIndex}` : 'setup',
      trimmedCue.toLowerCase(),
    ].join(':');
    const now = Date.now();
    if (
      lastFocusGuidanceCueRef.current?.key === cueKey &&
      now - lastFocusGuidanceCueRef.current.at < FOCUS_GUIDANCE_REPEAT_COOLDOWN_MS
    ) {
      return;
    }

    lastFocusGuidanceCueRef.current = {
      at: now,
      key: cueKey,
    };

    void speakNavigationCue(trimmedCue, language, {
      interrupt: !route || isArrived,
      priority: route || isArrived ? 'high' : 'normal',
    });
  }, [
    blindUiCopy.voiceControlBody,
    copy.arrived,
    copy.routeReady,
    copy.setupHint,
    currentStepIndex,
    distanceToStep,
    isArrived,
    isBlindMode,
    isFocused,
    isLoadingRoute,
    language,
    nextStep,
    permissionBody,
    route,
    routeError,
    speakNavigationCue,
    spokenRouteGuidanceText,
    turnGeofenceMeters,
    visionGuidance?.spokenText,
    voiceInputError,
  ]);

  const lowVisionGuidanceSubtext = route
    ? visionGuidance?.detailText?.trim() ||
      route.destination_label?.trim() ||
      copy.routeReady
    : permissionBody ?? copy.setupHint;
  const remainingDurationSeconds = estimateRemainingDurationSeconds(
    route,
    currentStepIndex,
    distanceToStep,
    distanceToDestination
  );
  const estimatedArrivalText = formatEstimatedArrival(remainingDurationSeconds, language);
  const distanceRemainingText = formatDistanceForDisplay(distanceToDestination);
  const nextTurnDistanceText = formatDistanceForDisplay(distanceToStep);
  const lowVisionVisionChipText = visionError
    ? visionCopy.aiVisionUnavailable
    : isVisionAnalyzing
      ? visionCopy.aiEyesScanning
      : visionCopy.aiEyesActive;
  const lowVisionInputHint = route
    ? commandVoiceHint
    : isBlindMode
      ? blindUiCopy.voiceControlBody
      : lowVisionUiCopy.holdMicHint;
  const lowVisionDangerStatusText =
    visionGuidance?.severity === 'high'
      ? visionCopy.highDanger
      : visionGuidance?.severity === 'medium'
        ? visionCopy.mediumDanger
        : visionGuidance?.severity === 'low'
          ? lowVisionUiCopy.safetyStatusLabel
          : lowVisionVisionChipText;
  const lowVisionDangerStatusDetail =
    visionGuidance?.headline?.trim() || lowVisionGuidanceSubtext;
  const lowVisionEnvironmentSummary = route
    ? visionGuidance?.environmentDescription?.trim() ||
      visionGuidance?.detailText?.trim() ||
      route.destination_label?.trim() ||
      copy.routeReady
    : permissionBody ?? copy.setupHint;
  const lowVisionTurnIcon = getNavigationStepIcon(nextStep);
  const lowVisionDangerIcon =
    visionRiskRank >= 3
      ? 'exclamation-triangle'
      : visionRiskRank >= 1
        ? 'exclamation-circle'
        : 'check-circle';
  const lowVisionStartDisabled =
    !destination.trim() || isDestinationRecording || isProcessingVoiceDestination || isLoadingRoute;
  const shouldShowLowVisionUpdates = Boolean(route) || navigationFeed.length > 0;

  useEffect(() => {
    if (!route || !nextStep) {
      return;
    }

    appendNavigationFeed({
      body: joinNavigationSentences([
        (isBlindMode ? spokenRouteGuidanceText : upcomingTurnText) || copy.routeReady,
        distanceToStep !== null ? `${copy.nextTurnLabel}: ${nextTurnDistanceText}` : null,
      ]),
      dedupeKey: `step:${route.dest_lat}:${route.dest_lng}:${Math.round(route.total_distance)}:${currentStepIndex}`,
      icon: lowVisionTurnIcon,
      level: 'info',
      title: lowVisionUiCopy.routeUpdatedTitle,
    });
  }, [
    appendNavigationFeed,
    copy.nextTurnLabel,
    copy.routeReady,
    currentStepIndex,
    distanceToStep,
    isBlindMode,
    lowVisionTurnIcon,
    lowVisionUiCopy.routeUpdatedTitle,
    nextStep,
    nextTurnDistanceText,
    route,
    spokenRouteGuidanceText,
    upcomingTurnText,
  ]);

  useEffect(() => {
    if (!visionGuidance) {
      return;
    }

    appendNavigationFeed({
      body: joinNavigationSentences([
        visionGuidance.headline,
        visionGuidance.environmentDescription,
        visionGuidance.routeInstruction,
      ]),
      dedupeKey: `vision:${visionGuidance.dedupeKey}`,
      icon:
        visionGuidance.severity === 'high'
          ? 'exclamation-triangle'
          : visionGuidance.severity === 'medium'
            ? 'exclamation-circle'
            : visionGuidance.severity === 'low'
              ? 'eye'
              : 'check-circle',
      level:
        visionGuidance.severity === 'high'
          ? 'danger'
          : visionGuidance.severity === 'medium'
            ? 'warning'
            : visionGuidance.severity === 'low'
              ? 'info'
              : 'success',
      title:
        visionGuidance.severity === 'high'
          ? visionCopy.highDanger
          : visionGuidance.severity === 'medium'
            ? visionCopy.mediumDanger
            : visionGuidance.severity === 'low'
              ? lowVisionUiCopy.safetyStatusLabel
              : visionCopy.safeToContinue,
    });
  }, [
    appendNavigationFeed,
    lowVisionUiCopy.safetyStatusLabel,
    visionCopy.highDanger,
    visionCopy.mediumDanger,
    visionCopy.safeToContinue,
    visionGuidance,
  ]);

  function handleDestinationChange(value: string) {
    clearVoiceInputError();
    setRouteError(null);
    setDestination(value);
  }

  const lowVisionUpdatesPanel = shouldShowLowVisionUpdates ? (
    <View
      style={[
        styles.updatesCard,
        {
          backgroundColor: lowVisionPalette.surface,
          borderColor: lowVisionPalette.borderStrong,
        },
      ]}
    >
      <View style={styles.guidanceHeader}>
        <Text
          style={[
            styles.guidanceLabel,
            {
              color: lowVisionPalette.textSecondary,
              fontSize: 13 * lowVisionScale,
            },
          ]}
        >
          {lowVisionUiCopy.activityTitle}
        </Text>

        <View
          style={[
            styles.visionStatusChip,
            {
              backgroundColor: withAlpha(lowVisionPalette.background, 'E8'),
              borderColor: withAlpha(lowVisionPalette.borderStrong, '66'),
            },
          ]}
        >
          <FontAwesome5
            name="history"
            size={12}
            color={lowVisionPalette.textSecondary}
          />
          <Text
            numberOfLines={1}
            style={[
              styles.visionStatusChipText,
              {
                color: lowVisionPalette.textSecondary,
                fontSize: 11 * lowVisionScale,
              },
            ]}
          >
            {navigationFeed.length ? String(navigationFeed.length) : lowVisionUiCopy.updatesActiveLabel}
          </Text>
        </View>
      </View>

      <ScrollView
        style={styles.updatesScroll}
        contentContainerStyle={styles.updatesScrollContent}
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
      >
        {navigationFeed.length ? (
          navigationFeed.map((entry) => {
            const accentColor =
              entry.level === 'danger'
                ? lowVisionPalette.danger
                : entry.level === 'warning'
                  ? lowVisionPalette.warning
                  : entry.level === 'success'
                    ? lowVisionPalette.success
                    : entry.level === 'info'
                      ? lowVisionPalette.info
                      : lowVisionPalette.borderStrong;

            return (
              <View
                key={entry.id}
                style={[
                  styles.updateItem,
                  {
                    backgroundColor: withAlpha(accentColor, '16'),
                    borderColor: withAlpha(accentColor, '5A'),
                  },
                ]}
              >
                <View style={styles.updateItemHeader}>
                  <View
                    style={[
                      styles.updateItemIconWrap,
                      {
                        backgroundColor: withAlpha(accentColor, '1F'),
                        borderColor: withAlpha(accentColor, '55'),
                      },
                    ]}
                  >
                    <FontAwesome5 name={entry.icon} size={14} color={accentColor} />
                  </View>

                  <View style={styles.updateItemTextWrap}>
                    <View style={styles.updateItemTitleRow}>
                      <Text
                        style={[
                          styles.updateItemTitle,
                          {
                            color: lowVisionPalette.textPrimary,
                            fontSize: 15 * lowVisionScale,
                          },
                        ]}
                      >
                        {entry.title}
                      </Text>
                      <Text
                        style={[
                          styles.updateItemTime,
                          {
                            color: lowVisionPalette.textMuted,
                            fontSize: 11 * lowVisionScale,
                          },
                        ]}
                      >
                        {entry.timestamp}
                      </Text>
                    </View>

                    <Text
                      style={[
                        styles.updateItemBody,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 13 * lowVisionScale,
                          lineHeight: 19 * lowVisionScale,
                        },
                      ]}
                    >
                      {entry.body}
                    </Text>
                  </View>
                </View>
              </View>
            );
          })
        ) : (
          <Text
            style={[
              styles.updateEmptyText,
              {
                color: lowVisionPalette.textSecondary,
                fontSize: 14 * lowVisionScale,
                lineHeight: 21 * lowVisionScale,
              },
            ]}
          >
            {lowVisionUiCopy.activityEmpty}
          </Text>
        )}
      </ScrollView>
    </View>
  ) : null;

  return (
    <View style={styles.container}>
      {showCameraPreview ? (
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing="back"
          onCameraReady={handleCameraReady}
          onMountError={() => setCameraError(copy.cameraPermissionBody)}
          pictureSize={cameraPictureSize ?? undefined}
        />
      ) : (
        <View style={styles.cameraFallback} />
      )}
      <View
        pointerEvents="none"
        style={[
          styles.cameraBlindTint,
          {
            backgroundColor: lowVisionPalette.overlay,
          },
        ]}
      />

      <SafeAreaView style={styles.safeArea}>
        <ScrollView
          style={styles.contentScroll}
          contentContainerStyle={styles.contentScrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          <View style={styles.navigationStack}>
            <View
              style={[
                styles.topBarShell,
                styles.lowVisionTopBarShell,
                {
                  backgroundColor: lowVisionPalette.surface,
                  borderColor: lowVisionPalette.borderStrong,
                },
              ]}
            >
              <View style={styles.lowVisionInputHeader}>
                <View style={styles.headerTitleWrap}>
                  <Text
                    style={[
                      styles.headerEyebrow,
                      {
                        color: lowVisionPalette.textMuted,
                        fontSize: 12 * lowVisionScale,
                      },
                    ]}
                  >
                    {copy.screenTitle}
                  </Text>
                  <Text
                    style={[
                      styles.headerTitle,
                      {
                        color: lowVisionPalette.textPrimary,
                        fontSize: 22 * lowVisionScale,
                      },
                    ]}
                  >
                    {route
                      ? route.destination_label?.trim() || destination.trim() || copy.destinationPlaceholder
                      : isBlindMode
                        ? blindUiCopy.setupTitle
                        : copy.destinationLabel}
                  </Text>
                </View>

                {route?.provider ? (
                  <View
                    style={[
                      styles.providerChip,
                      {
                        backgroundColor: lowVisionPalette.card,
                        borderColor: lowVisionPalette.borderStrong,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.providerChipText,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 12 * lowVisionScale,
                        },
                      ]}
                    >
                      {route.provider.toUpperCase()}
                    </Text>
                  </View>
                ) : isBlindMode ? (
                  <View
                    style={[
                      styles.providerChip,
                      {
                        backgroundColor: lowVisionPalette.card,
                        borderColor: lowVisionPalette.borderStrong,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.providerChipText,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 12 * lowVisionScale,
                        },
                      ]}
                    >
                      {cameraPermission?.granted && locationPermission?.granted
                        ? getBlindAccessReadyLabel(language)
                        : blindUiCopy.permissionsTitle}
                    </Text>
                  </View>
                ) : null}
              </View>

              <TextInput
                style={[
                  styles.destinationInput,
                  {
                    backgroundColor: lowVisionPalette.surfaceRaised,
                    borderColor: lowVisionPalette.borderStrong,
                    color: lowVisionPalette.textPrimary,
                    fontSize: 18 * lowVisionScale,
                  },
                ]}
                value={destination}
                onChangeText={handleDestinationChange}
                onSubmitEditing={() => {
                  void startNavigation();
                }}
                placeholder={copy.destinationPlaceholder}
                placeholderTextColor={lowVisionPalette.textMuted}
                accessibilityLabel={copy.destinationLabel}
                autoCapitalize="words"
                autoCorrect={false}
                editable={!isDestinationRecording && !isProcessingVoiceDestination && !isLoadingRoute}
                returnKeyType="search"
              />

              <Text
                style={[
                  styles.lowVisionHelperText,
                  {
                    color: lowVisionPalette.textSecondary,
                    fontSize: 14 * lowVisionScale,
                    lineHeight: 21 * lowVisionScale,
                  },
                ]}
              >
                {lowVisionInputHint}
              </Text>

              {!route ? (
                <>
                  <View style={styles.actionRow}>
                    <TouchableOpacity
                      style={[
                        styles.primaryButton,
                        styles.primaryButtonFlexible,
                        lowVisionStartDisabled ? styles.buttonDisabled : null,
                        {
                          backgroundColor: lowVisionPalette.info,
                        },
                      ]}
                      onPress={() => {
                        void startNavigation();
                      }}
                      disabled={lowVisionStartDisabled}
                    >
                      <FontAwesome5 name="route" size={16} color="#FFFFFF" />
                      <Text
                        style={[
                          styles.primaryButtonText,
                          {
                            fontSize: 16 * lowVisionScale,
                          },
                        ]}
                      >
                        {lowVisionUiCopy.startRouteLabel}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {!cameraPermission?.granted || !locationPermission?.granted ? (
                    <View style={styles.actionRow}>
                      {!locationPermission?.granted ? (
                        <TouchableOpacity
                          style={[
                            styles.permissionButton,
                            {
                              backgroundColor: lowVisionPalette.card,
                              borderColor: lowVisionPalette.borderStrong,
                            },
                          ]}
                          onPress={handleRequestLocationAccess}
                        >
                          <FontAwesome5
                            name="location-arrow"
                            size={14}
                            color={lowVisionPalette.textPrimary}
                          />
                          <Text
                            style={[
                              styles.permissionButtonText,
                              {
                                color: lowVisionPalette.textPrimary,
                                fontSize: 14 * lowVisionScale,
                              },
                            ]}
                          >
                            {copy.locationLabel}
                          </Text>
                        </TouchableOpacity>
                      ) : null}

                      {!cameraPermission?.granted ? (
                        <TouchableOpacity
                          style={[
                            styles.permissionButton,
                            {
                              backgroundColor: lowVisionPalette.card,
                              borderColor: lowVisionPalette.borderStrong,
                            },
                          ]}
                          onPress={handleRequestCameraAccess}
                        >
                          <FontAwesome5
                            name="camera"
                            size={14}
                            color={lowVisionPalette.textPrimary}
                          />
                          <Text
                            style={[
                              styles.permissionButtonText,
                              {
                                color: lowVisionPalette.textPrimary,
                                fontSize: 14 * lowVisionScale,
                              },
                            ]}
                          >
                            {copy.cameraLabel}
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : null}
            </View>

            <View
              style={[
                styles.guidanceCard,
                visionRiskRank >= 3
                  ? styles.visionCardDanger
                  : visionRiskRank >= 1
                    ? styles.visionCardWarning
                    : null,
                {
                  backgroundColor: lowVisionPalette.surfaceRaised,
                  borderColor: lowVisionPalette.borderStrong,
                },
              ]}
            >
              <View style={styles.guidanceHeader}>
                <Text
                  style={[
                    styles.guidanceLabel,
                    {
                      color: lowVisionPalette.textSecondary,
                      fontSize: 13 * lowVisionScale,
                    },
                  ]}
                >
                  {lowVisionUiCopy.safetyStatusLabel}
                </Text>

                <View
                  style={[
                    styles.visionStatusChip,
                    {
                      backgroundColor: withAlpha(lowVisionPalette.background, 'E8'),
                      borderColor: withAlpha(lowVisionPalette.borderStrong, '66'),
                    },
                  ]}
                >
                  <FontAwesome5
                    name={isVisionAnalyzing ? 'camera' : 'route'}
                    size={12}
                    color={lowVisionPalette.textSecondary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.visionStatusChipText,
                      {
                        color: lowVisionPalette.textSecondary,
                        fontSize: 11 * lowVisionScale,
                      },
                    ]}
                  >
                    {lowVisionVisionChipText}
                  </Text>
                </View>
              </View>

              <Text
                style={[
                  styles.guidanceText,
                  {
                    color: lowVisionPalette.textPrimary,
                    fontSize: 24 * lowVisionScale,
                    lineHeight: 32 * lowVisionScale,
                  },
                ]}
              >
                {screenReaderStatus}
              </Text>

              <Text
                style={[
                  styles.guidanceSubtext,
                  {
                    color: lowVisionPalette.textSecondary,
                    fontSize: 15 * lowVisionScale,
                    lineHeight: 22 * lowVisionScale,
                  },
                ]}
              >
                {lowVisionGuidanceSubtext}
              </Text>
            </View>

            {route ? (
              <>
                <View
                  style={[
                    styles.turnCard,
                    {
                      backgroundColor: lowVisionPalette.surfaceRaised,
                      borderColor: lowVisionPalette.borderStrong,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.turnIconWrap,
                      {
                        backgroundColor: withAlpha(lowVisionPalette.info, '18'),
                        borderColor: withAlpha(lowVisionPalette.borderStrong, '55'),
                      },
                    ]}
                  >
                    <FontAwesome5 name={lowVisionTurnIcon} size={24} color={lowVisionPalette.info} />
                  </View>

                  <View style={styles.turnBodyWrap}>
                    <Text
                      style={[
                        styles.turnLabel,
                        {
                          color: lowVisionPalette.textMuted,
                          fontSize: 12 * lowVisionScale,
                        },
                      ]}
                    >
                      {copy.nextTurnLabel}
                    </Text>
                    <Text
                      style={[
                        styles.turnText,
                        styles.turnTextExpanded,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 21 * lowVisionScale,
                          lineHeight: 28 * lowVisionScale,
                        },
                      ]}
                    >
                      {upcomingTurnText || copy.routeReady}
                    </Text>
                  </View>

                  <View style={styles.turnMetrics}>
                    <Text
                      style={[
                        styles.turnDistance,
                        {
                          color: lowVisionPalette.info,
                          fontSize: 24 * lowVisionScale,
                        },
                      ]}
                    >
                      {nextTurnDistanceText}
                    </Text>
                    <Text
                      style={[
                        styles.turnMetricLabel,
                        {
                          color: lowVisionPalette.textMuted,
                          fontSize: 11 * lowVisionScale,
                        },
                      ]}
                    >
                      {copy.nextTurnLabel}
                    </Text>
                  </View>
                </View>

                <View style={styles.actionRow}>
                  <View
                    style={[
                      styles.metricTile,
                      styles.metricTileFlexible,
                      {
                        backgroundColor: lowVisionPalette.card,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.metricValue,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 24 * lowVisionScale,
                        },
                      ]}
                    >
                      {distanceRemainingText}
                    </Text>
                    <Text
                      style={[
                        styles.metricLabel,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 12 * lowVisionScale,
                        },
                      ]}
                    >
                      {lowVisionUiCopy.distanceRemainingLabel}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.metricTile,
                      styles.metricTileFlexible,
                      {
                        backgroundColor: lowVisionPalette.card,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.metricValue,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 24 * lowVisionScale,
                        },
                      ]}
                    >
                      {estimatedArrivalText}
                    </Text>
                    <Text
                      style={[
                        styles.metricLabel,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 12 * lowVisionScale,
                        },
                      ]}
                    >
                      {lowVisionUiCopy.estimatedArrivalLabel}
                    </Text>
                  </View>
                </View>

                <View style={styles.actionRow}>
                  <View
                    style={[
                      styles.metricTile,
                      styles.metricTileFlexible,
                      {
                        backgroundColor: lowVisionPalette.card,
                      },
                    ]}
                  >
                    <View style={styles.metricHeaderRow}>
                      <FontAwesome5
                        name={lowVisionDangerIcon}
                        size={14}
                        color={visionRiskRank >= 1 ? lowVisionPalette.danger : lowVisionPalette.success}
                      />
                      <Text
                        style={[
                          styles.metricLabel,
                          {
                            color: lowVisionPalette.textSecondary,
                            fontSize: 12 * lowVisionScale,
                            marginTop: 0,
                          },
                        ]}
                      >
                        {lowVisionUiCopy.dangerStatusLabel}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.metricStatusValue,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 18 * lowVisionScale,
                          lineHeight: 24 * lowVisionScale,
                        },
                      ]}
                    >
                      {lowVisionDangerStatusText}
                    </Text>
                    <Text
                      style={[
                        styles.metricSupportText,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 12 * lowVisionScale,
                          lineHeight: 18 * lowVisionScale,
                        },
                      ]}
                    >
                      {lowVisionDangerStatusDetail}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.metricTile,
                      styles.metricTileFlexible,
                      {
                        backgroundColor: lowVisionPalette.card,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.metricValue,
                        {
                          color: lowVisionPalette.textPrimary,
                          fontSize: 24 * lowVisionScale,
                        },
                      ]}
                    >
                      {gpsAccuracy !== null ? `+/-${Math.max(1, Math.round(gpsAccuracy))} m` : '--'}
                    </Text>
                    <Text
                      style={[
                        styles.metricLabel,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 12 * lowVisionScale,
                        },
                      ]}
                    >
                      GPS
                    </Text>
                  </View>
                </View>

                <View
                  style={[
                    styles.statusDetailCard,
                    {
                      backgroundColor: lowVisionPalette.surfaceRaised,
                      borderColor: lowVisionPalette.borderStrong,
                    },
                  ]}
                >
                  <View style={styles.guidanceHeader}>
                    <Text
                      style={[
                        styles.guidanceLabel,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 13 * lowVisionScale,
                        },
                      ]}
                    >
                      {lowVisionUiCopy.environmentLabel}
                    </Text>

                    <View
                      style={[
                        styles.visionStatusChip,
                        {
                          backgroundColor: withAlpha(lowVisionPalette.background, 'E8'),
                          borderColor: withAlpha(lowVisionPalette.borderStrong, '66'),
                        },
                      ]}
                    >
                      <FontAwesome5
                        name="camera"
                        size={12}
                        color={lowVisionPalette.textSecondary}
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.visionStatusChipText,
                          {
                            color: lowVisionPalette.textSecondary,
                            fontSize: 11 * lowVisionScale,
                          },
                        ]}
                      >
                        {lowVisionDangerStatusText}
                      </Text>
                    </View>
                  </View>

                  <Text
                    style={[
                      styles.environmentText,
                      {
                        color: lowVisionPalette.textPrimary,
                        fontSize: 17 * lowVisionScale,
                        lineHeight: 24 * lowVisionScale,
                      },
                    ]}
                  >
                    {lowVisionEnvironmentSummary}
                  </Text>
                </View>

                <RouteVectorCard
                  currentLocation={currentLocation}
                  destination={destinationPoint ?? nextWaypoint ?? { lat: 0, lng: 0 }}
                  geometry={route?.geometry ?? []}
                  nextWaypoint={nextWaypoint}
                  subtitle={route?.destination_label || copy.destinationPlaceholder}
                  title={copy.livePreview}
                />
              </>
            ) : null}

            {lowVisionUpdatesPanel}

            {route ? (
              <View
                style={[
                  styles.bottomDock,
                  {
                    backgroundColor: lowVisionPalette.surface,
                    borderColor: lowVisionPalette.borderStrong,
                  },
                ]}
              >
                <TouchableOpacity
                  style={[
                    styles.primaryButton,
                    manualVisionCaptureDisabled ? styles.buttonDisabled : null,
                    {
                      backgroundColor: lowVisionPalette.info,
                    },
                  ]}
                  onPress={() => {
                    void runVisionAnalysis();
                  }}
                  disabled={manualVisionCaptureDisabled}
                  accessibilityRole="button"
                  accessibilityLabel={visionCopy.cameraAnalysisLabel}
                  accessibilityHint={visionCopy.aiEyesActive}
                >
                  {isVisionAnalyzing ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <FontAwesome5 name="camera" size={14} color="#FFFFFF" />
                  )}
                  <Text
                    style={[
                      styles.primaryButtonText,
                      {
                        fontSize: 14 * lowVisionScale,
                      },
                    ]}
                  >
                    {isVisionAnalyzing ? visionCopy.aiEyesScanning : visionCopy.cameraAnalysisLabel}
                  </Text>
                </TouchableOpacity>

                <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={[
                      styles.secondaryButton,
                      {
                        backgroundColor: lowVisionPalette.card,
                        borderColor: withAlpha(lowVisionPalette.borderStrong, '5A'),
                      },
                    ]}
                    onPress={() => {
                      const cue = isArrived
                        ? copy.arrived
                        : visionGuidance?.spokenText
                          ? visionGuidance.spokenText
                          : distanceToStep !== null && distanceToStep <= turnGeofenceMeters
                            ? getTurnInstruction(nextStep, language, 'now')
                            : upcomingTurnText;
                      void speakNavigationCue(cue, language, {
                        interrupt: true,
                        priority: 'high',
                      });
                    }}
                  >
                    <FontAwesome5
                      name="volume-up"
                      size={14}
                      color={lowVisionPalette.textSecondary}
                    />
                    <Text
                      style={[
                        styles.secondaryButtonText,
                        {
                          color: lowVisionPalette.textSecondary,
                          fontSize: 14 * lowVisionScale,
                        },
                      ]}
                    >
                      {copy.repeat}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.stopButton}
                    onPress={() => {
                      resetNavigation(true);
                    }}
                  >
                    <FontAwesome5 name="times" size={14} color="#FFFFFF" />
                    <Text
                      style={[
                        styles.stopButtonText,
                        {
                          fontSize: 14 * lowVisionScale,
                        },
                      ]}
                    >
                      {copy.stop}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}

            {routeError ? (
              <View style={styles.errorBanner}>
                <FontAwesome5 name="exclamation-triangle" size={12} color="#FCA5A5" />
                <Text
                  style={[
                    styles.errorBannerText,
                    {
                      fontSize: 14 * lowVisionScale,
                      lineHeight: 20 * lowVisionScale,
                    },
                  ]}
                >
                  {routeError}
                </Text>
              </View>
            ) : null}

            {!routeError && gpsWarning ? (
              <View style={styles.warningBanner}>
                <FontAwesome5 name="satellite-dish" size={12} color="#FDE68A" />
                <Text
                  style={[
                    styles.warningText,
                    {
                      fontSize: 14 * lowVisionScale,
                      lineHeight: 20 * lowVisionScale,
                    },
                  ]}
                >
                  {gpsWarning}
                </Text>
              </View>
            ) : null}
          </View>

          <View
            style={[
              styles.micZone,
              styles.micZoneLowVision,
            ]}
          >

          <Pressable
            style={({ pressed }) => [
              styles.voiceOrb,
              route ? styles.voiceOrbRouteActive : null,
              visionRiskRank >= 3
                ? styles.voiceOrbDanger
                : visionRiskRank >= 1
                  ? styles.voiceOrbWarning
                  : null,
              isDestinationRecording ? styles.voiceOrbListening : null,
              isProcessingVoiceDestination || isLoadingRoute ? styles.voiceOrbBusy : null,
              pressed && !isDestinationRecording && !micDisabled ? styles.voiceOrbPressed : null,
              micDisabled ? styles.voiceOrbDisabled : null,
            ]}
            onPressIn={() => {
              void handleMicrophonePressIn();
            }}
            onPressOut={() => {
              void handleMicrophonePressOut();
            }}
            disabled={micDisabled}
            accessibilityRole="button"
            accessibilityLabel={voiceCopy.voiceInputLabel}
            accessibilityHint={micAccessibilityHint}
          >
            <View style={styles.voiceOrbCore}>
              {isProcessingVoiceDestination || isLoadingRoute ? (
                <ActivityIndicator color="#FFFFFF" size="large" />
              ) : (
                <FontAwesome5 name="microphone" size={44} color="#FFFFFF" />
              )}
            </View>
          </Pressable>
          {/* Hidden legacy visual navigation layout kept out of the blind-first UI.
            <View style={styles.navigationStack}>
              <View style={styles.turnCard}>
                <View>
                  <Text style={styles.turnLabel}>{copy.nextTurnLabel}</Text>
                  <Text style={[styles.turnText, { fontSize: 22 * fontScale }]}>{upcomingTurnText}</Text>
                </View>
                <View style={styles.turnMetrics}>
                  <Text style={styles.turnDistance}>
                    {distanceToStep !== null ? `${Math.max(0, Math.round(distanceToStep ?? 0))} m` : '--'}
                  </Text>
                  <Text style={styles.turnMetricLabel}>{copy.nextTurnLabel}</Text>
                </View>
              </View>

              <RouteVectorCard
                currentLocation={currentLocation}
                destination={destinationPoint ?? nextWaypoint ?? { lat: 0, lng: 0 }}
                geometry={route?.geometry ?? []}
                nextWaypoint={nextWaypoint}
                subtitle={route?.destination_label || copy.destinationPlaceholder}
                title={copy.livePreview}
              />

              {routeError ? (
                <View style={styles.errorBanner}>
                  <FontAwesome5 name="exclamation-triangle" size={12} color="#FCA5A5" />
                  <Text style={styles.errorBannerText}>{routeError}</Text>
                </View>
              ) : null}

              <View style={styles.bottomDock}>
                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>
                    {distanceToDestination !== null
                      ? `${Math.max(0, Math.round(distanceToDestination ?? 0))} m`
                      : '--'}
                  </Text>
                  <Text style={styles.metricLabel}>{copy.destinationDistance}</Text>
                </View>

                <View style={styles.metricTile}>
                  <Text style={styles.metricValue}>
                    {gpsAccuracy !== null ? `±${Math.max(1, Math.round(gpsAccuracy))} m` : '--'}
                  </Text>
                  <Text style={styles.metricLabel}>GPS</Text>
                </View>

                <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={styles.secondaryButton}
                    onPress={repeatCurrentGuidance}
                  >
                    <FontAwesome5 name="volume-up" size={14} color="#D7E4EA" />
                    <Text style={styles.secondaryButtonText}>{copy.repeat}</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.stopButton}
                    onPress={() => {
                      resetNavigation(true);
                    }}
                  >
                    <FontAwesome5 name="times" size={14} color="#FFFFFF" />
                    <Text style={styles.stopButtonText}>{copy.stop}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          */}

            <Text accessibilityLiveRegion="polite" style={styles.srOnly}>
              {screenReaderStatus}
            </Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  actionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  bottomDock: {
    backgroundColor: 'rgba(8, 18, 30, 0.92)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 26,
    borderWidth: 1,
    padding: 18,
  },
  buttonDisabled: {
    opacity: 0.7,
  },
  cameraFallback: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#040A14',
  },
  cameraBlindTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(3, 7, 16, 0.82)',
  },
  container: {
    flex: 1,
    backgroundColor: '#040A14',
  },
  contentScroll: {
    flex: 1,
  },
  contentScrollContent: {
    paddingBottom: 16,
  },
  destinationInput: {
    color: '#FFFFFF',
    fontSize: 18,
    borderRadius: 24,
    borderWidth: 1,
    minHeight: 58,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 13,
    lineHeight: 18,
  },
  micZone: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
  },
  micZoneBlind: {
    flex: 0,
    paddingBottom: 20,
    paddingTop: 18,
  },
  micZoneLowVision: {
    flex: 0,
    justifyContent: 'flex-start',
    paddingBottom: 16,
    paddingTop: 18,
  },
  errorBanner: {
    alignItems: 'center',
    backgroundColor: 'rgba(63, 16, 16, 0.9)',
    borderColor: 'rgba(248, 113, 113, 0.24)',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorBannerText: {
    color: '#FCA5A5',
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  guidanceCard: {
    backgroundColor: 'rgba(9, 18, 30, 0.9)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 28,
    borderWidth: 1,
    padding: 22,
  },
  guidanceHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 8,
  },
  guidanceLabel: {
    color: '#7DD3FC',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  guidanceSubtext: {
    color: '#B7C9D3',
    fontSize: 14,
    lineHeight: 21,
    marginTop: 12,
  },
  guidanceText: {
    color: '#FFFFFF',
    fontWeight: '800',
    lineHeight: 36,
  },
  headerButton: {
    alignItems: 'center',
    backgroundColor: 'rgba(10, 19, 31, 0.86)',
    borderColor: 'rgba(97, 135, 171, 0.28)',
    borderRadius: 24,
    borderWidth: 1,
    height: STANDARD_ICON_BUTTON_SIZE,
    justifyContent: 'center',
    width: STANDARD_ICON_BUTTON_SIZE,
  },
  headerEyebrow: {
    color: '#94A3B8',
    fontSize: 12,
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
  },
  headerTitleWrap: {
    flex: 1,
  },
  input: {
    backgroundColor: 'rgba(3, 10, 18, 0.72)',
    borderColor: 'rgba(97, 135, 171, 0.2)',
    borderRadius: 18,
    borderWidth: 1,
    color: '#FFFFFF',
    fontSize: 17,
    minHeight: 58,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  metricLabel: {
    color: '#94A3B8',
    fontSize: 12,
    marginTop: 6,
  },
  metricTile: {
    backgroundColor: 'rgba(4, 10, 18, 0.76)',
    borderRadius: 18,
    padding: 14,
  },
  metricTileFlexible: {
    flex: 1,
  },
  metricValue: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
  },
  metricHeaderRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  metricStatusValue: {
    color: '#FFFFFF',
    fontWeight: '800',
  },
  metricSupportText: {
    color: '#B7C9D3',
    marginTop: 8,
  },
  navigationStack: {
    gap: 16,
  },
  overlayBody: {
    flex: 1,
    gap: 16,
    justifyContent: 'space-between',
    paddingBottom: 10,
    paddingTop: 16,
  },
  permissionButton: {
    alignItems: 'center',
    backgroundColor: 'rgba(4, 10, 18, 0.76)',
    borderColor: 'rgba(97, 135, 171, 0.2)',
    borderRadius: 16,
    borderWidth: 1,
    flex: 1,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    minHeight: STANDARD_BUTTON_HEIGHT,
  },
  permissionButtonText: {
    color: '#D7E4EA',
    fontSize: 14,
    fontWeight: '700',
  },
  permissionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  primaryButton: {
    alignItems: 'center',
    backgroundColor: '#0284C7',
    borderRadius: 20,
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'center',
    minHeight: STANDARD_BUTTON_HEIGHT,
  },
  primaryButtonFlexible: {
    flex: 1,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '800',
  },
  providerChip: {
    backgroundColor: 'rgba(6, 16, 26, 0.88)',
    borderColor: 'rgba(80, 164, 214, 0.24)',
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  providerChipMuted: {
    opacity: 0.7,
  },
  providerChipText: {
    color: '#D7E4EA',
    fontSize: 12,
    fontWeight: '700',
  },
  safeArea: {
    flex: 1,
    paddingHorizontal: 18,
    paddingTop: 8,
  },
  srOnly: {
    height: 1,
    opacity: 0,
    position: 'absolute',
    width: 1,
  },
  secondaryButton: {
    alignItems: 'center',
    backgroundColor: 'rgba(4, 10, 18, 0.76)',
    borderColor: 'rgba(97, 135, 171, 0.2)',
    borderRadius: 18,
    borderWidth: 1,
    flex: 1,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    minHeight: STANDARD_BUTTON_HEIGHT,
  },
  secondaryButtonText: {
    color: '#D7E4EA',
    fontSize: 14,
    fontWeight: '700',
  },
  setupBody: {
    color: '#94A3B8',
    fontSize: 14,
    lineHeight: 21,
  },
  setupCard: {
    backgroundColor: 'rgba(9, 18, 30, 0.92)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 30,
    borderWidth: 1,
    gap: 16,
    padding: 22,
  },
  setupShell: {
    flex: 1,
    justifyContent: 'center',
  },
  setupTitle: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
  },
  topBarShell: {
    backgroundColor: 'rgba(8, 18, 30, 0.94)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 24,
    borderWidth: 1,
    marginTop: 8,
  },
  blindTopBarShell: {
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  lowVisionTopBarShell: {
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  blindHeaderContent: {
    gap: 10,
  },
  lowVisionInputHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    marginBottom: 14,
  },
  lowVisionHelperText: {
    color: '#B7C9D3',
    marginTop: 12,
  },
  blindMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  blindSummaryLabel: {
    color: '#94A3B8',
    fontSize: 12,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  blindSummaryPanel: {
    alignItems: 'center',
    backgroundColor: 'rgba(4, 10, 18, 0.78)',
    borderColor: 'rgba(97, 135, 171, 0.2)',
    borderRadius: 22,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  blindSummaryTextWrap: {
    flex: 1,
    gap: 4,
  },
  blindSummaryValue: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 23,
  },
  stopButton: {
    alignItems: 'center',
    backgroundColor: '#DC2626',
    borderRadius: 18,
    flex: 1,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    minHeight: STANDARD_BUTTON_HEIGHT,
  },
  stopButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  turnCard: {
    alignItems: 'center',
    backgroundColor: 'rgba(9, 18, 30, 0.92)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 26,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: 20,
  },
  turnIconWrap: {
    alignItems: 'center',
    borderRadius: 20,
    borderWidth: 1,
    height: 56,
    justifyContent: 'center',
    marginRight: 14,
    width: 56,
  },
  turnDistance: {
    color: '#38BDF8',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'right',
  },
  turnLabel: {
    color: '#94A3B8',
    fontSize: 12,
    letterSpacing: 1,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  turnMetricLabel: {
    color: '#94A3B8',
    fontSize: 11,
    marginTop: 4,
    textAlign: 'right',
  },
  turnMetrics: {
    marginLeft: 12,
  },
  turnBodyWrap: {
    flex: 1,
  },
  turnText: {
    color: '#FFFFFF',
    fontWeight: '800',
    lineHeight: 28,
    maxWidth: 220,
  },
  turnTextExpanded: {
    lineHeight: 24,
    maxWidth: '100%',
  },
  statusDetailCard: {
    backgroundColor: 'rgba(8, 18, 30, 0.92)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
  },
  environmentText: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  updatesCard: {
    backgroundColor: 'rgba(8, 18, 30, 0.92)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
  },
  updatesScroll: {
    maxHeight: 250,
  },
  updatesScrollContent: {
    gap: 10,
    paddingBottom: 2,
  },
  updateItem: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  updateItemHeader: {
    flexDirection: 'row',
    gap: 10,
  },
  updateItemIconWrap: {
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  updateItemTextWrap: {
    flex: 1,
    gap: 6,
  },
  updateItemTitleRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'space-between',
  },
  updateItemTitle: {
    flex: 1,
    fontWeight: '800',
  },
  updateItemTime: {
    fontWeight: '700',
  },
  updateItemBody: {
    fontWeight: '600',
  },
  updateEmptyText: {
    fontWeight: '600',
  },
  voiceOrb: {
    alignItems: 'center',
    backgroundColor: 'rgba(3, 105, 161, 0.9)',
    borderColor: 'rgba(125, 211, 252, 0.5)',
    borderRadius: 110,
    borderWidth: 2,
    height: 220,
    justifyContent: 'center',
    shadowColor: '#020617',
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.35,
    shadowRadius: 24,
    width: 220,
  },
  voiceOrbBusy: {
    backgroundColor: 'rgba(12, 74, 110, 0.94)',
  },
  voiceOrbCore: {
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderRadius: 72,
    height: 144,
    justifyContent: 'center',
    width: 144,
  },
  voiceOrbDanger: {
    borderColor: 'rgba(248, 113, 113, 0.84)',
  },
  voiceOrbDisabled: {
    opacity: 0.72,
  },
  voiceOrbListening: {
    backgroundColor: 'rgba(220, 38, 38, 0.92)',
    borderColor: 'rgba(254, 202, 202, 0.84)',
    transform: [{ scale: 1.03 }],
  },
  voiceOrbPressed: {
    backgroundColor: 'rgba(14, 116, 144, 0.94)',
    transform: [{ scale: 0.98 }],
  },
  voiceOrbRouteActive: {
    backgroundColor: 'rgba(2, 132, 199, 0.92)',
  },
  voiceOrbWarning: {
    borderColor: 'rgba(251, 191, 36, 0.84)',
  },
  visionCardDanger: {
    backgroundColor: 'rgba(63, 16, 16, 0.92)',
    borderColor: 'rgba(248, 113, 113, 0.3)',
  },
  visionCardWarning: {
    backgroundColor: 'rgba(58, 34, 8, 0.92)',
    borderColor: 'rgba(251, 191, 36, 0.28)',
  },
  visionStatusChip: {
    alignItems: 'center',
    backgroundColor: 'rgba(4, 10, 18, 0.6)',
    borderColor: 'rgba(97, 135, 171, 0.24)',
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  visionStatusChipText: {
    color: '#D7E4EA',
    fontSize: 11,
    fontWeight: '700',
  },
  warningBanner: {
    alignItems: 'center',
    backgroundColor: 'rgba(58, 34, 8, 0.88)',
    borderColor: 'rgba(251, 191, 36, 0.22)',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  warningText: {
    color: '#FDE68A',
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
});
