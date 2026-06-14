import { Platform } from 'react-native';

import type { RealtimeEnvelope } from '@/types/emergency';
import { isExpoGo } from '@/utils/expoRuntime';

export type UseEmergencyVoiceCallOptions = {
  enabled: boolean;
  sessionId: string | null;
  targetUserId: string | null;
  isInitiator: boolean;
  onConnected?: () => void;
  onEnded?: (reason: 'failed' | 'ended' | 'disconnected') => void;
};

export type UseEmergencyVoiceCallResult = {
  callState: 'idle' | 'preparing' | 'waiting' | 'ringing' | 'connecting' | 'connected' | 'failed' | 'ended';
  isMuted: boolean;
  localReady: boolean;
  remoteReady: boolean;
  errorMessage: string | null;
  retrySupported: boolean;
  start: () => Promise<boolean>;
  retry: () => Promise<boolean>;
  hangup: () => void;
  toggleMute: () => void;
  handleSignal: (payload: RealtimeEnvelope) => Promise<void>;
};

type UseEmergencyVoiceCallHook = (
  options: UseEmergencyVoiceCallOptions
) => UseEmergencyVoiceCallResult;

function resolveEmergencyVoiceCallHook(): UseEmergencyVoiceCallHook {
  const loadFallbackHook = () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('./useEmergencyVoiceCall.web') as { useEmergencyVoiceCall: UseEmergencyVoiceCallHook })
      .useEmergencyVoiceCall;

  if (Platform.OS === 'web' || isExpoGo()) {
    return loadFallbackHook();
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('./useEmergencyVoiceCall.native') as {
      useEmergencyVoiceCall: UseEmergencyVoiceCallHook;
    }).useEmergencyVoiceCall;
  } catch {
    return loadFallbackHook();
  }
}

export const useEmergencyVoiceCall: UseEmergencyVoiceCallHook = (options) =>
  resolveEmergencyVoiceCallHook()(options);
