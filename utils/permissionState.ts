import {
  areAllCorePermissionsGranted,
  getCorePermissionSnapshot,
  type CorePermissionSnapshot,
} from '@/services/devicePermissions';
import { api, isAuthenticationRequiredError } from '@/services/apiClient';
import { useSettingsStore } from '@/stores/settingsStore';
import type { UserProfileResponse } from '@/types/auth';

type PermissionStatusResponse = NonNullable<UserProfileResponse['permission_status']>;

type PermissionReconciliationResult = {
  allGranted: boolean;
  snapshot: CorePermissionSnapshot | null;
};

function toProfileSnapshot(
  permissionStatus?: UserProfileResponse['permission_status']
): CorePermissionSnapshot | null {
  if (!permissionStatus) {
    return null;
  }

  return {
    camera: permissionStatus.camera_status,
    microphone: permissionStatus.microphone_status,
    location: permissionStatus.location_status,
    notifications: 'undetermined',
  };
}

function areCoreSnapshotsEqual(
  left: CorePermissionSnapshot | null,
  right: CorePermissionSnapshot | null
): boolean {
  if (!left || !right) {
    return left === right;
  }

  return (
    left.camera === right.camera &&
    left.microphone === right.microphone &&
    left.location === right.location
  );
}

async function syncCorePermissionSnapshot(snapshot: CorePermissionSnapshot): Promise<void> {
  try {
    await api.patch<PermissionStatusResponse>('/auth/permissions', {
      camera_status: snapshot.camera,
      microphone_status: snapshot.microphone,
      location_status: snapshot.location,
    });
  } catch (error) {
    if (isAuthenticationRequiredError(error)) {
      return;
    }
  }
}

export async function reconcilePermissionState(
  user?: Pick<UserProfileResponse, 'permission_status'> | null
): Promise<PermissionReconciliationResult> {
  const profileSnapshot = toProfileSnapshot(user?.permission_status);

  try {
    const deviceSnapshot = await getCorePermissionSnapshot();
    const allGranted = areAllCorePermissionsGranted(deviceSnapshot);
    useSettingsStore.getState().setPermissionsOnboardingComplete(allGranted);

    if (!areCoreSnapshotsEqual(deviceSnapshot, profileSnapshot)) {
      await syncCorePermissionSnapshot(deviceSnapshot);
    }

    return {
      allGranted,
      snapshot: deviceSnapshot,
    };
  } catch {
    const allGranted = Boolean(profileSnapshot && areAllCorePermissionsGranted(profileSnapshot));
    useSettingsStore.getState().setPermissionsOnboardingComplete(allGranted);

    return {
      allGranted,
      snapshot: profileSnapshot,
    };
  }
}
