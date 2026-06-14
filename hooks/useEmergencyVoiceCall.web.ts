import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { RealtimeEnvelope } from '@/types/emergency';
import { isExpoGo } from '@/utils/expoRuntime';

type UseEmergencyVoiceCallOptions = {
  enabled: boolean;
  sessionId: string | null;
  targetUserId: string | null;
  isInitiator: boolean;
  onConnected?: () => void;
  onEnded?: (reason: 'failed' | 'ended' | 'disconnected') => void;
};

export function useEmergencyVoiceCall(_options: UseEmergencyVoiceCallOptions) {
  const { enabled, sessionId, targetUserId, onEnded } = _options;
  const [isMuted, setIsMuted] = useState(false);
  const notifiedSessionKeyRef = useRef<string | null>(null);

  const errorMessage = useMemo(() => {
    if (Platform.OS === 'web') {
      return 'Emergency voice calling is not supported on the web build yet.';
    }

    if (isExpoGo()) {
      return 'Emergency voice calling requires a native development build. Expo Go does not include react-native-webrtc.';
    }

    return 'Emergency voice calling is unavailable on this runtime.';
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((current) => !current);
  }, []);

  useEffect(() => {
    const sessionKey =
      enabled && sessionId && targetUserId ? `${sessionId}:${targetUserId}` : null;

    if (!sessionKey) {
      notifiedSessionKeyRef.current = null;
      return;
    }

    if (notifiedSessionKeyRef.current === sessionKey) {
      return;
    }

    notifiedSessionKeyRef.current = sessionKey;
    onEnded?.('failed');
  }, [enabled, onEnded, sessionId, targetUserId]);

  return {
    callState: enabled ? ('failed' as const) : ('idle' as const),
    isMuted,
    localReady: false,
    remoteReady: false,
    errorMessage,
    retrySupported: false,
    start: async () => false,
    retry: async () => false,
    hangup: () => undefined,
    toggleMute,
    handleSignal: async (_payload: RealtimeEnvelope) => undefined,
  };
}
