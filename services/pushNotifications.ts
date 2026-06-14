import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { isExpoGo } from '@/utils/expoRuntime';

import { api } from './apiClient';

let registeredToken: string | null = null;
let notificationsModulePromise: Promise<typeof import('expo-notifications') | null> | null = null;
let notificationHandlerConfigured = false;

export type EmergencyNotificationTarget = {
  alertId: string | null;
  sessionId: string | null;
  type: string | null;
  sessionType: string | null;
  riskLevel: string | null;
  callerName: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  sessionStatus: string | null;
  alertStatus: string | null;
  timestamp: string | null;
  triggerSource: string | null;
};

export type IncomingNotificationAction =
  | 'default'
  | 'accept'
  | 'decline';

type NotificationLike = {
  request?: {
    content?: {
      data?: Record<string, unknown> | null;
    } | null;
  } | null;
};

const isExpoGoRuntime = isExpoGo();

function resolveProjectId(): string | null {
  const easProjectId =
    Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.eas?.projectId ??
    null;

  return typeof easProjectId === 'string' && easProjectId.trim().length > 0
    ? easProjectId
    : null;
}

function readStringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function readNumberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

async function loadNotificationsModule(): Promise<typeof import('expo-notifications') | null> {
  if (isExpoGoRuntime) {
    return null;
  }

  if (!notificationsModulePromise) {
    notificationsModulePromise = import('expo-notifications').catch(() => null);
  }

  return notificationsModulePromise;
}

async function ensureNotificationHandlerConfigured() {
  const Notifications = await loadNotificationsModule();
  if (!Notifications) {
    return null;
  }

  if (!notificationHandlerConfigured) {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    notificationHandlerConfigured = true;
  }

  return Notifications;
}

async function ensureIncomingCallCategoryConfigured(
  Notifications: typeof import('expo-notifications')
) {
  await Notifications.setNotificationCategoryAsync('incoming-call', [
    {
      identifier: 'assist.accept',
      buttonTitle: 'Accept',
      options: {
        opensAppToForeground: true,
      },
    },
    {
      identifier: 'assist.decline',
      buttonTitle: 'Decline',
      options: {
        opensAppToForeground: false,
        isDestructive: true,
      },
    },
  ]);
}

function extractTarget(notification: NotificationLike): EmergencyNotificationTarget {
  const data = notification.request?.content?.data ?? {};
  return {
    alertId: readStringValue(data.alert_id),
    sessionId: readStringValue(data.session_id),
    type: readStringValue(data.type),
    sessionType: readStringValue(data.session_type),
    riskLevel: readStringValue(data.risk_level),
    callerName: readStringValue(data.caller_name),
    latitude: readNumberValue(data.latitude),
    longitude: readNumberValue(data.longitude),
    accuracy: readNumberValue(data.accuracy),
    sessionStatus: readStringValue(data.session_status),
    alertStatus: readStringValue(data.alert_status),
    timestamp: readStringValue(data.created_at) ?? readStringValue(data.timestamp),
    triggerSource: readStringValue(data.trigger_source),
  };
}

function mapNotificationActionIdentifier(
  actionIdentifier: string | undefined
): IncomingNotificationAction {
  switch (actionIdentifier) {
    case 'assist.accept':
      return 'accept';
    case 'assist.decline':
      return 'decline';
    default:
      return 'default';
  }
}

async function configureAndroidChannel(Notifications: typeof import('expo-notifications')) {
  if (Platform.OS !== 'android') {
    return;
  }

  await Notifications.setNotificationChannelAsync('emergency', {
    name: 'Emergency alerts',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 300, 120, 300],
    sound: 'default',
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });

  await Notifications.setNotificationChannelAsync('incoming-call', {
    name: 'Incoming calls',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 800, 500, 800, 500, 1000],
    sound: 'default',
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    bypassDnd: true,
  });
}

export async function registerDeviceForPushNotifications(): Promise<string | null> {
  if (isExpoGoRuntime || !Device.isDevice) {
    return null;
  }

  const Notifications = await ensureNotificationHandlerConfigured();
  if (!Notifications) {
    return null;
  }

  await configureAndroidChannel(Notifications);
  await ensureIncomingCallCategoryConfigured(Notifications);

  const projectId = resolveProjectId();
  if (!projectId) {
    return null;
  }

  const currentPermissions = await Notifications.getPermissionsAsync();
  let finalStatus = currentPermissions.status;

  if (finalStatus !== 'granted') {
    const requestResult = await Notifications.requestPermissionsAsync();
    finalStatus = requestResult.status;
  }

  if (finalStatus !== 'granted') {
    return null;
  }

  const response = await Notifications.getExpoPushTokenAsync({ projectId });
  return response.data ?? null;
}

export async function ensurePushTokenRegistered(): Promise<string | null> {
  const token = await registerDeviceForPushNotifications();
  if (!token || token === registeredToken) {
    return token;
  }

  await api.post('/push/register-token', { token });
  registeredToken = token;
  return token;
}

export function subscribeToEmergencyNotifications(
  handler: (
    target: EmergencyNotificationTarget,
    interaction: 'received' | 'response',
    action: IncomingNotificationAction
  ) => void
): () => void {
  let cancelled = false;
  let receivedSubscription: { remove: () => void } | null = null;
  let responseSubscription: { remove: () => void } | null = null;

  void ensureNotificationHandlerConfigured()
    .then((Notifications) => {
      if (!Notifications || cancelled) {
        return;
      }

      receivedSubscription = Notifications.addNotificationReceivedListener((notification) => {
        handler(extractTarget(notification), 'received', 'default');
      });

      responseSubscription = Notifications.addNotificationResponseReceivedListener(
        (notificationResponse) => {
          handler(
            extractTarget(notificationResponse.notification),
            'response',
            mapNotificationActionIdentifier(notificationResponse.actionIdentifier)
          );
        }
      );
    })
    .catch(() => undefined);

  return () => {
    cancelled = true;
    receivedSubscription?.remove();
    responseSubscription?.remove();
  };
}
