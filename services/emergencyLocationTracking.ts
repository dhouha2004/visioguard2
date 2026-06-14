import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import { useAuthStore } from '@/stores/authStore';

import { getApiBaseUrl } from './apiClient';
import {
  getHighAccuracyLocation,
  isBackgroundLocationSupported,
  requestLocationPermissions,
} from './locationService';

const EMERGENCY_LOCATION_TASK = 'visioguard-emergency-location-task';
const EMERGENCY_TRACKING_STORAGE_KEY = 'visioguard-emergency-tracking';

type EmergencyTrackingContext = {
  sessionId: string;
  token: string;
  startedAt: string;
};

type TrackedLocation = {
  coords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
  };
};

let foregroundSubscription: Location.LocationSubscription | null = null;
let activeSessionId: string | null = null;

async function readTrackingContext(): Promise<EmergencyTrackingContext | null> {
  const raw = await AsyncStorage.getItem(EMERGENCY_TRACKING_STORAGE_KEY);
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as EmergencyTrackingContext;
  } catch {
    await AsyncStorage.removeItem(EMERGENCY_TRACKING_STORAGE_KEY);
    return null;
  }
}

export async function getStoredEmergencyTrackingContext(): Promise<EmergencyTrackingContext | null> {
  return readTrackingContext();
}

async function writeTrackingContext(context: EmergencyTrackingContext) {
  await AsyncStorage.setItem(EMERGENCY_TRACKING_STORAGE_KEY, JSON.stringify(context));
}

async function clearTrackingContext() {
  await AsyncStorage.removeItem(EMERGENCY_TRACKING_STORAGE_KEY);
}

async function postEmergencyLocation(
  context: EmergencyTrackingContext,
  location: TrackedLocation,
  source: 'foreground' | 'background' | 'manual'
) {
  const { latitude, longitude, accuracy } = location.coords;

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return;
  }

  try {
    await fetch(`${getApiBaseUrl()}/assist/sessions/${context.sessionId}/location`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${context.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        latitude,
        longitude,
        accuracy: typeof accuracy === 'number' ? accuracy : undefined,
        source,
      }),
    });
  } catch {
    // Background updates are best-effort.
  }
}

if (!TaskManager.isTaskDefined(EMERGENCY_LOCATION_TASK)) {
  TaskManager.defineTask(EMERGENCY_LOCATION_TASK, async ({ data, error }) => {
    if (error) {
      return;
    }

    const context = await readTrackingContext();
    if (!context) {
      return;
    }

    const locations = (data as { locations?: TrackedLocation[] } | undefined)?.locations ?? [];
    const latest = locations[locations.length - 1];
    if (!latest) {
      return;
    }

    await postEmergencyLocation(context, latest, 'background');
  });
}

async function ensureForegroundWatcher(context: EmergencyTrackingContext): Promise<boolean> {
  if (foregroundSubscription) {
    foregroundSubscription.remove();
    foregroundSubscription = null;
  }

  try {
    foregroundSubscription = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.BestForNavigation,
        distanceInterval: 8,
        timeInterval: 4000,
        mayShowUserSettingsDialog: true,
      },
      (location) => {
        if (activeSessionId !== context.sessionId) {
          return;
        }

        void postEmergencyLocation(context, location, 'foreground');
      }
    );
    return true;
  } catch {
    foregroundSubscription = null;
    return false;
  }
}

async function ensureBackgroundWatcher(): Promise<boolean> {
  if (Platform.OS === 'web' || !isBackgroundLocationSupported()) {
    return false;
  }

  try {
    await Location.startLocationUpdatesAsync(EMERGENCY_LOCATION_TASK, {
      accuracy: Location.Accuracy.BestForNavigation,
      distanceInterval: 15,
      timeInterval: 10000,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'Emergency location sharing is active',
        notificationBody: 'VisioGuard is updating your assistant with your live location.',
        killServiceOnDestroy: false,
      },
    });
    return true;
  } catch {
    return false;
  }
}

export async function refreshEmergencyTrackingAuth(token?: string | null) {
  const context = await readTrackingContext();
  const nextToken = token ?? useAuthStore.getState().accessToken;
  if (!context || !nextToken) {
    return;
  }

  if (context.token !== nextToken) {
    await writeTrackingContext({ ...context, token: nextToken });
  }
}

export async function startEmergencyLocationTracking(
  sessionId: string
): Promise<{ foreground: boolean; background: boolean }> {
  const token = useAuthStore.getState().accessToken;
  if (!token) {
    throw new Error('Authentication is required to share live emergency location.');
  }

  activeSessionId = sessionId;
  const context: EmergencyTrackingContext = {
    sessionId,
    token,
    startedAt: new Date().toISOString(),
  };

  await writeTrackingContext(context);

  const backgroundSupported = isBackgroundLocationSupported();

  try {
    await requestLocationPermissions({ background: backgroundSupported });
  } catch {
    await requestLocationPermissions({ background: false });
  }

  const [foreground, background] = await Promise.all([
    ensureForegroundWatcher(context),
    backgroundSupported ? ensureBackgroundWatcher() : Promise.resolve(false),
  ]);

  try {
    const current = await getHighAccuracyLocation({
      allowCached: true,
      maxAgeMs: 30000,
      requiredAccuracyMeters: 50,
      timeoutMs: 10000,
    });
    await postEmergencyLocation(
      context,
      {
        coords: {
          latitude: current.latitude,
          longitude: current.longitude,
          accuracy: current.accuracy,
        },
      },
      'manual'
    );
  } catch {
    // The watcher may still succeed even if the initial fix does not.
  }

  return { foreground, background };
}

export async function stopEmergencyLocationTracking(sessionId?: string) {
  if (foregroundSubscription) {
    foregroundSubscription.remove();
    foregroundSubscription = null;
  }

  activeSessionId = null;

  try {
    const hasStarted = await Location.hasStartedLocationUpdatesAsync(EMERGENCY_LOCATION_TASK);
    if (hasStarted) {
      await Location.stopLocationUpdatesAsync(EMERGENCY_LOCATION_TASK);
    }
  } catch {
    // Ignore stop failures.
  }

  const context = await readTrackingContext();
  if (!sessionId || context?.sessionId === sessionId) {
    await clearTrackingContext();
  }
}

export async function sendManualEmergencyLocationUpdate(sessionId: string): Promise<boolean> {
  const token = useAuthStore.getState().accessToken;
  if (!token) {
    return false;
  }

  try {
    const current = await getHighAccuracyLocation({
      allowCached: false,
      requiredAccuracyMeters: 40,
      timeoutMs: 12000,
    });

    await postEmergencyLocation(
      {
        sessionId,
        token,
        startedAt: new Date().toISOString(),
      },
      {
        coords: {
          latitude: current.latitude,
          longitude: current.longitude,
          accuracy: current.accuracy,
        },
      },
      'manual'
    );

    return true;
  } catch {
    return false;
  }
}

export async function restoreEmergencyLocationTrackingIfNeeded(): Promise<boolean> {
  const context = await readTrackingContext();
  if (!context) {
    return false;
  }

  activeSessionId = context.sessionId;
  await refreshEmergencyTrackingAuth();

  const hydratedContext = await readTrackingContext();
  if (!hydratedContext) {
    return false;
  }

  const foreground = await ensureForegroundWatcher(hydratedContext);
  return foreground;
}
