import * as Location from 'expo-location';
import { Platform } from 'react-native';

import { isExpoGo } from '@/utils/expoRuntime';

export type LocationFailureCode =
  | 'permission-denied'
  | 'background-unavailable'
  | 'services-disabled'
  | 'unavailable';

export type LocationFix = {
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number | null;
  heading?: number | null;
  speed?: number | null;
  timestamp: number;
  source: 'cache' | 'current';
};

type PermissionOptions = {
  background?: boolean;
};

type HighAccuracyOptions = PermissionOptions & {
  allowCached?: boolean;
  bestForNavigation?: boolean;
  maxAgeMs?: number;
  requiredAccuracyMeters?: number;
  timeoutMs?: number;
};

type WatchOptions = PermissionOptions & {
  bestForNavigation?: boolean;
  distanceInterval?: number;
  timeInterval?: number;
};

export class LocationServiceError extends Error {
  code: LocationFailureCode;

  constructor(code: LocationFailureCode, message: string) {
    super(message);
    this.name = 'LocationServiceError';
    this.code = code;
  }
}

const isExpoGoRuntime = isExpoGo();

export function isBackgroundLocationSupported(): boolean {
  return !isExpoGoRuntime && Platform.OS !== 'web';
}

export async function requestLocationPermissions(options: PermissionOptions = {}) {
  const foreground = await Location.requestForegroundPermissionsAsync();
  if (!foreground.granted) {
    throw new LocationServiceError(
      'permission-denied',
      'Location permission was denied. Enable location access and try again.'
    );
  }

  let background: Location.PermissionResponse | null = null;
  if (options.background) {
    if (!isBackgroundLocationSupported()) {
      throw new LocationServiceError(
        'background-unavailable',
        'Background location requires a development build or standalone app.'
      );
    }

    const available = await Location.isBackgroundLocationAvailableAsync();
    if (!available) {
      throw new LocationServiceError(
        'background-unavailable',
        'Background location is not available on this device.'
      );
    }

    background = await Location.requestBackgroundPermissionsAsync();
    if (!background.granted) {
      throw new LocationServiceError(
        'permission-denied',
        'Background location permission was denied.'
      );
    }
  }

  return { foreground, background };
}

export async function assertLocationServicesEnabled(): Promise<void> {
  const enabled = await Location.hasServicesEnabledAsync();
  if (!enabled) {
    throw new LocationServiceError(
      'services-disabled',
      'GPS is turned off. Turn on location services and try again.'
    );
  }

  if (Platform.OS === 'android') {
    try {
      const provider = await Location.getProviderStatusAsync();
      if (provider.gpsAvailable === false && provider.networkAvailable === false) {
        throw new LocationServiceError(
          'services-disabled',
          'GPS is unavailable. Turn on location services and try again.'
        );
      }

      await Location.enableNetworkProviderAsync();
    } catch (error) {
      if (error instanceof LocationServiceError) {
        throw error;
      }
    }
  }
}

export async function getHighAccuracyLocation(
  options: HighAccuracyOptions = {}
): Promise<LocationFix> {
  const {
    allowCached = true,
    background = false,
    bestForNavigation = false,
    maxAgeMs = 30000,
    requiredAccuracyMeters = 50,
    timeoutMs = 12000,
  } = options;

  await requestLocationPermissions({ background });
  await assertLocationServicesEnabled();

  if (allowCached) {
    const cached = await Location.getLastKnownPositionAsync({
      maxAge: maxAgeMs,
      requiredAccuracy: requiredAccuracyMeters,
    }).catch(() => null);
    const cachedFix = toLocationFix(cached, 'cache');
    if (cachedFix) {
      return cachedFix;
    }
  }

  const accuracy = bestForNavigation
    ? Location.Accuracy.BestForNavigation
    : Location.Accuracy.Highest;
  const current = await withTimeout(
    Location.getCurrentPositionAsync({
      accuracy,
      mayShowUserSettingsDialog: true,
    }),
    timeoutMs
  ).catch(() => null);

  const currentFix = toLocationFix(current, 'current');
  if (!currentFix) {
    throw new LocationServiceError(
      'unavailable',
      'Unable to get an accurate GPS position. Move near a window or outside and try again.'
    );
  }

  return currentFix;
}

export async function watchHighAccuracyPosition(
  onLocation: Location.LocationCallback,
  onError?: (error: Error) => void,
  options: WatchOptions = {}
): Promise<Location.LocationSubscription> {
  await requestLocationPermissions({ background: options.background });
  await assertLocationServicesEnabled();

  return Location.watchPositionAsync(
    {
      accuracy: options.bestForNavigation
        ? Location.Accuracy.BestForNavigation
        : Location.Accuracy.Highest,
      distanceInterval: options.distanceInterval ?? 10,
      timeInterval: options.timeInterval ?? 5000,
      mayShowUserSettingsDialog: true,
    },
    onLocation,
    onError ? (reason) => onError(new Error(reason)) : undefined
  );
}

export function getLocationErrorMessage(error: unknown): string {
  if (error instanceof LocationServiceError) {
    return error.message;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return 'Unable to get your location. Check GPS and permissions, then try again.';
}

function toLocationFix(
  location: Location.LocationObject | null | undefined,
  source: LocationFix['source']
): LocationFix | null {
  const coords = location?.coords;
  if (
    !coords ||
    !Number.isFinite(coords.latitude) ||
    !Number.isFinite(coords.longitude)
  ) {
    return null;
  }

  return {
    latitude: coords.latitude,
    longitude: coords.longitude,
    accuracy: coords.accuracy ?? undefined,
    altitude: coords.altitude,
    heading: coords.heading,
    speed: coords.speed,
    timestamp: location.timestamp,
    source,
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;

  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timeout = setTimeout(
        () =>
          reject(
            new LocationServiceError(
              'unavailable',
              'GPS took too long to return an accurate position.'
            )
          ),
        timeoutMs
      );
    }),
  ]).finally(() => clearTimeout(timeout));
}
