import { Alert } from 'react-native';
import { router } from 'expo-router';

import { translate } from '@/i18n/translations';
import { useAppStore } from '@/stores/appStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type {
  EmergencyDispatchResponse,
  EmergencyRiskLevel,
  EmergencyTriggerSource,
} from '@/types/emergency';

import { hapticFeedback, hapticVibrate, speak } from './accessibility';
import { api } from './apiClient';
import { startEmergencyLocationTracking } from './emergencyLocationTracking';
import { getHighAccuracyLocation, getLocationErrorMessage } from './locationService';

const EMERGENCY_COOLDOWN_MS = 10000;

let emergencyRequestPromise: Promise<EmergencyDispatchResponse> | null = null;
let lastEmergencyTriggerAt = 0;

type TriggerEmergencyOptions = {
  alertType?: 'sos' | 'hazard' | 'risk' | 'large_risk' | 'small_risk';
  announce?: boolean;
  locationOverride?: {
    accuracy?: number | null;
    latitude: number;
    longitude: number;
  };
  riskLevel?: EmergencyRiskLevel;
  message?: string;
  triggerSource: EmergencyTriggerSource;
  navigate?: boolean;
};

function currentLanguage() {
  return useSettingsStore.getState().settings.language;
}

function translateNow(
  key: string,
  options?: Record<string, string | number | boolean | null | undefined>
) {
  return translate(key, currentLanguage(), options);
}

function getSuccessMessage(response: EmergencyDispatchResponse): string {
  if (response.already_open) {
    return translateNow('emergency.alreadyActive');
  }

  if (response.paired_assistant_count === 0) {
    return translateNow('emergency.noAssistantLinked');
  }

  switch (response.assistant_delivery_state) {
    case 'realtime':
      return translateNow('emergency.assistantContacted');
    case 'push':
      return translateNow('emergency.assistantPushFallback');
    case 'offline':
      return translateNow('emergency.assistantOffline');
    case 'active':
      return translateNow('emergency.assistantTracking');
    default:
      return translateNow('emergency.triggered');
  }
}

function openEmergencySession(response: EmergencyDispatchResponse) {
  const sessionId = response.session?.id ?? response.session_id;
  if (!sessionId) {
    return;
  }

  router.push(`/assist/session?sessionId=${encodeURIComponent(sessionId)}&type=emergency` as any);
}

async function collectEmergencyLocation(
  locationOverride?: TriggerEmergencyOptions['locationOverride']
) {
  if (
    locationOverride &&
    Number.isFinite(locationOverride.latitude) &&
    Number.isFinite(locationOverride.longitude)
  ) {
    return {
      latitude: locationOverride.latitude,
      longitude: locationOverride.longitude,
      accuracy: locationOverride.accuracy,
      warning: null as string | null,
    };
  }

  const settings = useSettingsStore.getState().settings;
  if (!settings.sos_share_location) {
    return {
      latitude: undefined,
      longitude: undefined,
      accuracy: undefined,
      warning: null as string | null,
    };
  }

  try {
    const location = await getHighAccuracyLocation({
      allowCached: true,
      maxAgeMs: 30000,
      requiredAccuracyMeters: 50,
      timeoutMs: 10000,
    });

    return {
      latitude: location.latitude,
      longitude: location.longitude,
      accuracy: location.accuracy,
      warning: null,
    };
  } catch (error) {
    return {
      latitude: undefined,
      longitude: undefined,
      accuracy: undefined,
      warning: getLocationErrorMessage(error),
    };
  }
}

export async function triggerEmergency(
  options: TriggerEmergencyOptions
): Promise<EmergencyDispatchResponse | null> {
  const shouldAnnounce = options.announce !== false;
  const now = Date.now();
  if (emergencyRequestPromise) {
    return emergencyRequestPromise;
  }

  if (now - lastEmergencyTriggerAt < EMERGENCY_COOLDOWN_MS) {
    if (shouldAnnounce) {
      await hapticFeedback('warning');
      await speak('emergency.alreadySending', currentLanguage());
    }
    return null;
  }

  const appStore = useAppStore.getState();
  appStore.setEmergencyActive(true);
  lastEmergencyTriggerAt = now;

  emergencyRequestPromise = (async () => {
    if (shouldAnnounce) {
      await hapticVibrate();
      await speak('emergency.modeActivated', currentLanguage());
      await speak('emergency.contactingAssistant', currentLanguage());
    }

    const location = await collectEmergencyLocation(options.locationOverride);
    const response = await api.post<EmergencyDispatchResponse>('/alerts/emergency', {
      latitude: location.latitude,
      longitude: location.longitude,
      accuracy: location.accuracy,
      alert_type: options.alertType ?? 'sos',
      risk_level: options.riskLevel ?? 'HIGH',
      message: options.message,
      trigger_source: options.triggerSource,
    });

    if (response.alert) {
      appStore.upsertAlert(response.alert);
    }
    if (response.session) {
      appStore.upsertSession(response.session);
      appStore.setActiveSession(response.session);

      try {
        await startEmergencyLocationTracking(response.session.id);
      } catch {
        // Emergency dispatch should still complete if background tracking cannot start.
      }
    }

    const successMessage = getSuccessMessage(response);
    if (shouldAnnounce) {
      await hapticFeedback('success');
      await speak(successMessage, currentLanguage());

      if (location.warning) {
        await speak('emergency.locationUnavailable', currentLanguage());
      }
    }

    if (options.navigate !== false) {
      openEmergencySession(response);
    }

    if (shouldAnnounce && useSettingsStore.getState().settings.mode === 'low_vision') {
      Alert.alert(
        translateNow('emergency.title'),
        location.warning ? `${successMessage}\n\n${location.warning}` : successMessage
      );
    }

    return response;
  })()
    .catch(async (error: unknown) => {
      const message =
        error instanceof Error && error.message ? error.message : translateNow('common.error');
      if (shouldAnnounce) {
        await hapticFeedback('error');
        await speak(message, currentLanguage());
        Alert.alert(translateNow('emergency.title'), message);
      }
      useAppStore.getState().setEmergencyActive(false);
      throw error;
    })
    .finally(() => {
      emergencyRequestPromise = null;
    });

  return emergencyRequestPromise;
}
