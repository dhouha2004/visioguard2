import { describeEmergencyCallError, logEmergencyCallDebug } from './emergencyCallDebug';

type KeepAwakeModule = {
  activateKeepAwakeAsync?: (tag?: string) => Promise<void>;
  deactivateKeepAwake?: (tag?: string) => void;
  deactivateKeepAwakeAsync?: (tag?: string) => Promise<void>;
};

function loadKeepAwakeModule(): KeepAwakeModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-keep-awake') as KeepAwakeModule;
  } catch {
    return null;
  }
}

export async function activateKeepAwakeSafely(tag: string) {
  const keepAwake = loadKeepAwakeModule();
  if (!keepAwake?.activateKeepAwakeAsync) {
    return false;
  }

  try {
    await keepAwake.activateKeepAwakeAsync(tag);
    return true;
  } catch (error) {
    logEmergencyCallDebug({
      level: 'warn',
      scope: 'keep-awake',
      message: 'Unable to activate keep awake',
      data: {
        tag,
        ...describeEmergencyCallError(error),
      },
    });
    return false;
  }
}

export async function deactivateKeepAwakeSafely(tag: string) {
  const keepAwake = loadKeepAwakeModule();
  if (!keepAwake) {
    return false;
  }

  try {
    if (typeof keepAwake.deactivateKeepAwakeAsync === 'function') {
      await keepAwake.deactivateKeepAwakeAsync(tag);
      return true;
    }

    if (typeof keepAwake.deactivateKeepAwake === 'function') {
      keepAwake.deactivateKeepAwake(tag);
      return true;
    }
  } catch (error) {
    logEmergencyCallDebug({
      level: 'warn',
      scope: 'keep-awake',
      message: 'Unable to deactivate keep awake',
      data: {
        tag,
        ...describeEmergencyCallError(error),
      },
    });
  }

  return false;
}
