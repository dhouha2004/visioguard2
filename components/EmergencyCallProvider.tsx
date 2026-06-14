import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
} from 'react';

import {
  useEmergencyVoiceCall,
  type UseEmergencyVoiceCallResult,
} from '@/hooks/useEmergencyVoiceCall';
import { api } from '@/services/apiClient';
import { useAppStore } from '@/stores/appStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { AssistanceSession } from '@/types/emergency';

type EmergencyCallContextValue = UseEmergencyVoiceCallResult & {
  enabled: boolean;
  isInitiator: boolean;
  sessionId: string | null;
  sessionStatus: string | null;
  targetUserId: string | null;
};

const noopAsync = async () => false;
const noop = () => undefined;

const EmergencyCallContext = createContext<EmergencyCallContextValue>({
  callState: 'idle',
  isMuted: false,
  localReady: false,
  remoteReady: false,
  errorMessage: null,
  retrySupported: true,
  start: noopAsync,
  retry: noopAsync,
  hangup: noop,
  toggleMute: noop,
  handleSignal: async () => undefined,
  enabled: false,
  isInitiator: false,
  sessionId: null,
  sessionStatus: null,
  targetUserId: null,
});

const ACTIVE_CALL_SESSION_STATUSES = new Set(['accepted', 'connecting', 'connected', 'failed']);
const FINAL_CALL_SESSION_STATUSES = new Set(['ended', 'cancelled']);

export function EmergencyCallProvider({ children }: { children: ReactNode }) {
  const activeSession = useAppStore((state) => state.activeSession);
  const setActiveSession = useAppStore((state) => state.setActiveSession);
  const upsertSession = useAppStore((state) => state.upsertSession);
  const currentUserId = useSettingsStore((state) => state.userId);

  const targetUserId =
    currentUserId && activeSession
      ? currentUserId === activeSession.blind_user_id
        ? activeSession.assistant_user_id ?? null
        : activeSession.blind_user_id
      : null;
  const isInitiator = Boolean(activeSession && currentUserId === activeSession.blind_user_id);
  const sessionId = activeSession?.id ?? null;
  const sessionStatus = activeSession?.status ?? null;
  const enabled =
    Boolean(sessionId && targetUserId) &&
    ACTIVE_CALL_SESSION_STATUSES.has(activeSession?.status ?? '');

  const syncSessionStatus = useCallback(
    (nextStatus: 'connecting' | 'connected' | 'ended' | 'failed') => {
      if (!sessionId) {
        return;
      }

      const currentStatus = activeSession?.status ?? null;
      if (currentStatus === nextStatus || FINAL_CALL_SESSION_STATUSES.has(currentStatus ?? '')) {
        return;
      }

      void api
        .patch<AssistanceSession>(`/assist/sessions/${sessionId}`, { status: nextStatus })
        .then((nextSession) => {
          upsertSession(nextSession);
          if (activeSession?.id === nextSession.id) {
            setActiveSession(nextSession);
          }
        })
        .catch(() => undefined);
    },
    [activeSession?.id, activeSession?.status, sessionId, setActiveSession, upsertSession]
  );

  const handleConnected = useCallback(() => {
    syncSessionStatus('connected');
  }, [syncSessionStatus]);

  const handleEnded = useCallback(
    (reason: 'failed' | 'ended' | 'disconnected') => {
      syncSessionStatus(reason === 'ended' ? 'ended' : 'failed');
    },
    [syncSessionStatus]
  );

  const voiceCall = useEmergencyVoiceCall({
    enabled,
    sessionId,
    targetUserId,
    isInitiator,
    onConnected: handleConnected,
    onEnded: handleEnded,
  });

  useEffect(() => {
    if (
      !enabled ||
      voiceCall.callState !== 'connecting' ||
      sessionStatus === 'connecting' ||
      sessionStatus === 'connected' ||
      FINAL_CALL_SESSION_STATUSES.has(sessionStatus ?? '')
    ) {
      return;
    }

    syncSessionStatus('connecting');
  }, [enabled, sessionStatus, syncSessionStatus, voiceCall.callState]);

  const value = useMemo<EmergencyCallContextValue>(
    () => ({
      ...voiceCall,
      enabled,
      isInitiator,
      sessionId,
      sessionStatus,
      targetUserId,
    }),
    [enabled, isInitiator, sessionId, sessionStatus, targetUserId, voiceCall]
  );

  return <EmergencyCallContext.Provider value={value}>{children}</EmergencyCallContext.Provider>;
}

export function useEmergencyCallController() {
  return useContext(EmergencyCallContext);
}
