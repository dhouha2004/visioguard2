import { api } from '@/services/apiClient';
import { reconcilePermissionState } from '@/utils/permissionState';
import { useAppStore } from '@/stores/appStore';
import { AppMode, useSettingsStore } from '@/stores/settingsStore';
import type { UserProfileResponse } from '@/types/auth';
import {
  getHomeRouteForMode,
  requiresPairingIdentity,
  type HomeRoute,
} from '@/utils/appRoutes';
import { getModeForRole, normalizeAccountRole } from '@/utils/roles';

export type PairingStatus = {
  id: string;
  status: string;
  blind_user_id: string;
  assistant_user_id?: string | null;
  pairing_code?: string | null;
  invite_code?: string | null;
  blind_user_name?: string | null;
  assistant_user_name?: string | null;
};

export type PostLoginRoute = HomeRoute | '/pairing/code-display';

export function getAccountModeFromProfile(
  user: Pick<UserProfileResponse, 'role' | 'settings'>,
  fallbackMode: AppMode = 'blind'
): AppMode {
  const role = normalizeAccountRole(user.role);
  return role ? getModeForRole(role) : fallbackMode;
}

export function hasActivePairing(pairings: readonly PairingStatus[] = []): boolean {
  return pairings.some((pairing) => pairing.status === 'active');
}

export function areProfilePermissionsGranted(user: UserProfileResponse): boolean {
  const permissions = user.permission_status;
  return Boolean(
    permissions &&
      permissions.camera_status === 'granted' &&
      permissions.microphone_status === 'granted' &&
      permissions.location_status === 'granted'
  );
}

export function getRouteAfterPairing(
  mode: AppMode,
  _permissionsComplete: boolean
): HomeRoute {
  return getHomeRouteForMode(mode);
}

export async function preparePostLoginRoute(
  user: UserProfileResponse,
  fallbackMode: AppMode
): Promise<PostLoginRoute> {
  const settingsStore = useSettingsStore.getState();
  const appStore = useAppStore.getState();
  const mode = getAccountModeFromProfile(user, fallbackMode);
  await reconcilePermissionState(user);

  let pairings: PairingStatus[] = [];
  try {
    pairings = await api.get<PairingStatus[]>('/pairing/status');
  } catch {
    pairings = [];
  }

  appStore.setPairings(pairings);
  if (requiresPairingIdentity(mode) && !settingsStore.pairingOnboardingComplete) {
    return '/pairing/code-display';
  }

  return getHomeRouteForMode(mode);
}

export async function preparePostRegistrationRoute(
  user: UserProfileResponse,
  fallbackMode: AppMode
): Promise<PostLoginRoute> {
  return preparePostLoginRoute(user, fallbackMode);
}
