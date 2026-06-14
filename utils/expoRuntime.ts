import Constants from 'expo-constants';
import { isRunningInExpoGo } from 'expo';

function normalizeRuntimeValue(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export function isExpoGo(): boolean {
  try {
    if (isRunningInExpoGo()) {
      return true;
    }
  } catch {
    // Fall through to legacy Constants-based heuristics.
  }

  const appOwnership = normalizeRuntimeValue(
    (Constants as typeof Constants & { appOwnership?: string | null }).appOwnership
  );
  const executionEnvironment = normalizeRuntimeValue(Constants.executionEnvironment);

  return appOwnership === 'expo' || executionEnvironment === 'storeclient';
}
