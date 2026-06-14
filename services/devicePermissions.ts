import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
} from 'expo-audio';
import { Camera } from 'expo-camera';
import * as Location from 'expo-location';

import { isExpoGo } from '@/utils/expoRuntime';

import { isBackgroundLocationSupported } from './locationService';

export type CorePermissionKind = 'camera' | 'microphone' | 'location' | 'notifications';
export type CorePermissionState = 'granted' | 'undetermined' | 'denied';

export type CorePermissionSnapshot = Record<CorePermissionKind, CorePermissionState>;

const DEFAULT_SNAPSHOT: CorePermissionSnapshot = {
  camera: 'undetermined',
  microphone: 'undetermined',
  location: 'undetermined',
  notifications: 'undetermined',
};

type PermissionResponse = {
  granted: boolean;
  canAskAgain: boolean;
};

const isExpoGoRuntime = isExpoGo();

function toPermissionState(response: PermissionResponse | null): CorePermissionState {
  if (!response) {
    return 'undetermined';
  }

  if (response.granted) {
    return 'granted';
  }
  return response.canAskAgain ? 'undetermined' : 'denied';
}

async function loadNotificationsModule(): Promise<typeof import('expo-notifications') | null> {
  if (isExpoGoRuntime) {
    return null;
  }

  try {
    return await import('expo-notifications');
  } catch {
    return null;
  }
}

async function getNotificationPermissionResponse(): Promise<PermissionResponse | null> {
  const Notifications = await loadNotificationsModule();
  if (!Notifications) {
    return null;
  }

  return Notifications.getPermissionsAsync();
}

async function requestNotificationPermissionResponse(): Promise<PermissionResponse | null> {
  const Notifications = await loadNotificationsModule();
  if (!Notifications) {
    return null;
  }

  return Notifications.requestPermissionsAsync();
}

export function arePushNotificationsSupported(): boolean {
  return !isExpoGoRuntime;
}

export { isBackgroundLocationSupported };

export async function getNotificationPermissionState(): Promise<CorePermissionState> {
  return toPermissionState(await getNotificationPermissionResponse());
}

export async function requestNotificationPermissionState(): Promise<CorePermissionState> {
  return toPermissionState(await requestNotificationPermissionResponse());
}

export async function getCorePermissionSnapshot(): Promise<CorePermissionSnapshot> {
  try {
    const [camera, microphone, location, notifications] = await Promise.all([
      Camera.getCameraPermissionsAsync(),
      getRecordingPermissionsAsync(),
      Location.getForegroundPermissionsAsync(),
      getNotificationPermissionResponse(),
    ]);

    return {
      camera: toPermissionState(camera),
      microphone: toPermissionState(microphone),
      location: toPermissionState(location),
      notifications: toPermissionState(notifications),
    };
  } catch {
    return DEFAULT_SNAPSHOT;
  }
}

export async function requestCorePermission(kind: CorePermissionKind): Promise<CorePermissionSnapshot> {
  switch (kind) {
    case 'camera':
      await Camera.requestCameraPermissionsAsync();
      break;
    case 'microphone':
      await requestRecordingPermissionsAsync();
      break;
    case 'location':
      await Location.requestForegroundPermissionsAsync();
      break;
    case 'notifications':
      await requestNotificationPermissionResponse();
      break;
  }

  return getCorePermissionSnapshot();
}

export async function requestAllCorePermissions(): Promise<CorePermissionSnapshot> {
  await Camera.requestCameraPermissionsAsync();
  await requestRecordingPermissionsAsync();
  await Location.requestForegroundPermissionsAsync();
  await requestNotificationPermissionResponse();
  return getCorePermissionSnapshot();
}

export function areAllCorePermissionsGranted(snapshot: CorePermissionSnapshot): boolean {
  return (
    snapshot.camera === 'granted' &&
    snapshot.microphone === 'granted' &&
    snapshot.location === 'granted'
  );
}
