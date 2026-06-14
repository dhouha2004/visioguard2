import Constants from 'expo-constants';
import { AudioModule } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { api } from '@/services/apiClient';
import {
  describeEmergencyCallError,
  logEmergencyCallDebug,
} from '@/services/emergencyCallDebug';
import { activateKeepAwakeSafely, deactivateKeepAwakeSafely } from '@/services/keepAwake';
import { realtimeClient } from '@/services/realtime';
import type { RealtimeEnvelope } from '@/types/emergency';
import { isExpoGo } from '@/utils/expoRuntime';

type CallState =
  | 'idle'
  | 'preparing'
  | 'waiting'
  | 'ringing'
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'ended';

type SignalDescription = {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp: string;
};

type SignalCandidate = {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
};

type SignalPayload = RealtimeEnvelope & {
  session_id?: string;
  from_user_id?: string;
  description?: SignalDescription;
  candidate?: SignalCandidate;
  reason?: string;
};

type UseEmergencyVoiceCallOptions = {
  enabled: boolean;
  sessionId: string | null;
  targetUserId: string | null;
  isInitiator: boolean;
  onConnected?: () => void;
  onEnded?: (reason: 'failed' | 'ended' | 'disconnected') => void;
};

type RTCIceTransportPolicy = 'all' | 'relay' | 'nohost' | 'none';

type WebRTCCallConfigResponse = {
  iceServers?: Record<string, unknown>[];
  ice_servers?: Record<string, unknown>[];
  iceTransportPolicy?: RTCIceTransportPolicy;
  ice_transport_policy?: RTCIceTransportPolicy;
};

type NormalizedIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
  credentialType?: string;
};

type EmergencyRTCConfiguration = {
  iceServers: NormalizedIceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
};

type SignalEventType =
  | 'webrtc.ready'
  | 'webrtc.offer'
  | 'webrtc.answer'
  | 'webrtc.ice-candidate'
  | 'webrtc.candidate'
  | 'webrtc.restart'
  | 'webrtc.hangup';

const CALL_SETUP_TIMEOUT_MS = 30000;
const DISCONNECTED_GRACE_PERIOD_MS = 8000;
const REMOTE_AUDIO_TIMEOUT_MS = 8000;
const AUTO_RETRY_DELAY_MS = 2000;
const MAX_AUTO_RETRY_ATTEMPTS = 1;
const DEFAULT_ICE_SERVERS: NormalizedIceServer[] = [
  {
    urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
  },
];
const DEFAULT_ICE_TRANSPORT_POLICY: RTCIceTransportPolicy = 'all';
const EXPO_GO_ERROR =
  'Emergency voice calling requires a native development build. Expo Go does not include react-native-webrtc.';
const WEBRTC_MODULE_ERROR =
  'Emergency voice calling is unavailable because the native WebRTC module could not be loaded.';
const KEEP_AWAKE_TAG_PREFIX = 'emergency-call';

const isExpoGoRuntime = isExpoGo();

let globalsRegistered = false;
let webRTCModulePromise: Promise<typeof import('react-native-webrtc') | null> | null = null;

async function loadWebRTCModule(): Promise<typeof import('react-native-webrtc') | null> {
  if (isExpoGoRuntime) {
    return null;
  }

  try {
    webRTCModulePromise ??= import('react-native-webrtc').catch(() => null);
    return await webRTCModulePromise;
  } catch {
    return null;
  }
}

async function ensureGlobalsRegistered() {
  const webRTC = await loadWebRTCModule();
  if (!webRTC) {
    return null;
  }

  if (!globalsRegistered) {
    try {
      webRTC.registerGlobals();
    } catch {
      // Ignore repeated registration errors during fast refresh.
    }

    globalsRegistered = true;
  }

  return webRTC;
}

function hasTurnServer(iceServers: NormalizedIceServer[]) {
  return iceServers.some((server) => {
    const urls = server.urls;
    const normalized = Array.isArray(urls) ? urls : typeof urls === 'string' ? [urls] : [];
    return normalized.some((url) => typeof url === 'string' && /^turns?:/i.test(url));
  });
}

function normalizeIceServer(server: Record<string, unknown>): NormalizedIceServer | null {
  const urlsValue = server.urls ?? server.url ?? server.uri;
  const normalizedUrls = (Array.isArray(urlsValue) ? urlsValue : [urlsValue]).filter(
    (url): url is string => typeof url === 'string' && url.trim().length > 0
  );

  if (normalizedUrls.length === 0) {
    return null;
  }

  const username = server.username ?? server.userName ?? server.user_name;
  const credential = server.credential ?? server.password ?? server.passwd;
  const credentialType = server.credentialType ?? server.credential_type;

  return {
    urls: normalizedUrls.length === 1 ? normalizedUrls[0] : normalizedUrls,
    ...(typeof username === 'string' && username.trim().length > 0 ? { username } : {}),
    ...(typeof credential === 'string' && credential.trim().length > 0 ? { credential } : {}),
    ...(typeof credentialType === 'string' && credentialType.trim().length > 0
      ? { credentialType }
      : {}),
  };
}

function normalizeIceServers(value: unknown): NormalizedIceServer[] {
  if (!Array.isArray(value)) {
    return [...DEFAULT_ICE_SERVERS];
  }

  const normalized = value
    .filter((server) => server && typeof server === 'object')
    .map((server) => normalizeIceServer(server as Record<string, unknown>))
    .filter((server): server is NormalizedIceServer => Boolean(server));

  return normalized.length > 0 ? normalized : [...DEFAULT_ICE_SERVERS];
}

function normalizeIceTransportPolicy(value: unknown): RTCIceTransportPolicy {
  return value === 'relay' || value === 'nohost' || value === 'none' || value === 'all'
    ? value
    : DEFAULT_ICE_TRANSPORT_POLICY;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSignalDescriptionType(value: unknown): value is SignalDescription['type'] {
  return value === 'offer' || value === 'answer' || value === 'pranswer' || value === 'rollback';
}

function normalizeSignalEventType(value: unknown): SignalEventType | null {
  switch (value) {
    case 'webrtc.ready':
    case 'webrtc.offer':
    case 'webrtc.answer':
    case 'webrtc.restart':
    case 'webrtc.hangup':
    case 'webrtc.candidate':
    case 'webrtc.ice-candidate':
      return value === 'webrtc.candidate' ? 'webrtc.ice-candidate' : value;
    default:
      return null;
  }
}

function descriptionTypeFromEventType(value: unknown): SignalDescription['type'] | null {
  switch (normalizeSignalEventType(value)) {
    case 'webrtc.offer':
      return 'offer';
    case 'webrtc.answer':
      return 'answer';
    default:
      return null;
  }
}

function normalizeSignalDescription(value: unknown): SignalDescription | null {
  if (!isRecord(value)) {
    return null;
  }

  const descriptionType =
    value.type ?? value.description_type ?? value.descriptionType ?? value.sdp_type ?? value.sdpType;
  const sdp = value.sdp;
  if (!isSignalDescriptionType(descriptionType) || typeof sdp !== 'string' || !sdp.trim()) {
    return null;
  }

  return {
    type: descriptionType,
    sdp,
  };
}

function resolveSignalDescription(payload: Record<string, unknown>): SignalDescription | null {
  const nested = normalizeSignalDescription(payload.description);
  if (nested) {
    return nested;
  }

  const sdp = typeof payload.sdp === 'string' && payload.sdp.trim().length > 0 ? payload.sdp : null;
  const descriptionType =
    payload.description_type ??
    payload.descriptionType ??
    payload.sdp_type ??
    payload.sdpType ??
    descriptionTypeFromEventType(payload.type);

  if (!sdp || !isSignalDescriptionType(descriptionType)) {
    return null;
  }

  return {
    type: descriptionType,
    sdp,
  };
}

function normalizeSignalCandidate(value: unknown): SignalCandidate | null {
  if (!isRecord(value)) {
    return null;
  }

  const candidate = value.candidate;
  if (typeof candidate !== 'string' || !candidate.trim()) {
    return null;
  }

  const sdpMid = value.sdpMid ?? value.sdp_mid;
  const sdpMLineIndex = value.sdpMLineIndex ?? value.sdp_m_line_index;
  const usernameFragment = value.usernameFragment ?? value.username_fragment;

  return {
    candidate,
    ...(typeof sdpMid === 'string' ? { sdpMid } : {}),
    ...(typeof sdpMLineIndex === 'number' ? { sdpMLineIndex } : {}),
    ...(typeof usernameFragment === 'string' ? { usernameFragment } : {}),
  };
}

function resolveSignalCandidate(payload: Record<string, unknown>): SignalCandidate | null {
  const nested = normalizeSignalCandidate(payload.candidate);
  if (nested) {
    return nested;
  }

  return normalizeSignalCandidate(payload);
}

function extractCandidateType(candidate?: string) {
  if (!candidate) {
    return null;
  }

  const match = candidate.match(/\btyp\s+([a-z]+)/i);
  return match?.[1] ?? null;
}

function getDetailedErrorMessage(error: unknown) {
  const detail = describeEmergencyCallError(error);
  return detail.name ? `${detail.name}: ${detail.message}` : detail.message;
}

function maskSecret(value?: string) {
  if (!value) {
    return value;
  }

  if (value.length <= 4) {
    return '*'.repeat(value.length);
  }

  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}

function maskIceServersForLog(iceServers: NormalizedIceServer[]) {
  return iceServers.map((server) => ({
    ...server,
    ...(server.username ? { username: maskSecret(server.username) } : {}),
    ...(server.credential ? { credential: '[masked]' } : {}),
  }));
}

function buildPeerConfiguration(
  iceServers: NormalizedIceServer[] | null,
  iceTransportPolicy: RTCIceTransportPolicy
): EmergencyRTCConfiguration {
  const resolvedIceServers =
    Array.isArray(iceServers) && iceServers.length > 0 ? iceServers : [...DEFAULT_ICE_SERVERS];

  return {
    iceServers: resolvedIceServers,
    iceTransportPolicy,
  };
}

export function useEmergencyVoiceCall({
  enabled,
  sessionId,
  targetUserId,
  isInitiator,
  onConnected,
  onEnded,
}: UseEmergencyVoiceCallOptions) {
  const [callState, setCallState] = useState<CallState>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [localReady, setLocalReady] = useState(false);
  const [remoteReady, setRemoteReady] = useState(false);

  const webRTCRef = useRef<typeof import('react-native-webrtc') | null>(null);
  const peerConnectionRef = useRef<any>(null);
  const localStreamRef = useRef<any>(null);
  const remoteStreamRef = useRef<any>(null);
  const readySentRef = useRef(false);
  const makingOfferRef = useRef(false);
  const remoteDescriptionSetRef = useRef(false);
  const connectedNotificationSentRef = useRef(false);
  const queuedIceCandidatesRef = useRef<SignalCandidate[]>([]);
  const iceServersRef = useRef<NormalizedIceServer[] | null>(null);
  const iceTransportPolicyRef = useRef<RTCIceTransportPolicy>(DEFAULT_ICE_TRANSPORT_POLICY);
  const enabledRef = useRef(enabled);
  const sessionIdRef = useRef<string | null>(sessionId);
  const targetUserIdRef = useRef<string | null>(targetUserId);
  const remoteReadyRef = useRef(false);
  const isMutedRef = useRef(false);
  const callStateRef = useRef<CallState>('idle');
  const preparingPromiseRef = useRef<Promise<boolean> | null>(null);
  const startingPromiseRef = useRef<Promise<boolean> | null>(null);
  const cleanupTokenRef = useRef(0);
  const callTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteAudioTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoRetryAttemptsRef = useRef(0);
  const manualHangupRef = useRef(false);
  const remoteAudioReadyRef = useRef(false);
  const startRef = useRef<(origin?: string) => Promise<boolean>>(async () => false);
  const handleFailureRef = useRef<(reason: string, data?: Record<string, unknown>) => void>(
    () => undefined
  );
  const callKeyRef = useRef<string | null>(null);
  const onConnectedRef = useRef(onConnected);
  const onEndedRef = useRef(onEnded);

  const updateLocalReady = useCallback((value: boolean) => {
    setLocalReady(value);
  }, []);

  const updateRemoteReady = useCallback((value: boolean) => {
    remoteReadyRef.current = value;
    setRemoteReady(value);
  }, []);

  const notifyConnected = useCallback(() => {
    onConnectedRef.current?.();
  }, []);

  const notifyEnded = useCallback((reason: 'failed' | 'ended' | 'disconnected') => {
    onEndedRef.current?.(reason);
  }, []);

  const log = useCallback(
    (
      message: string,
      options?: {
        level?: 'debug' | 'info' | 'warn' | 'error';
        sessionId?: string | null;
        targetUserId?: string | null;
        data?: Record<string, unknown>;
      }
    ) => {
      logEmergencyCallDebug({
        level: options?.level,
        scope: 'webrtc',
        message,
        sessionId: options?.sessionId ?? sessionIdRef.current,
        targetUserId: options?.targetUserId ?? targetUserIdRef.current,
        data: options?.data,
      });
    },
    []
  );

  const clearCallTimeout = useCallback(() => {
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
  }, []);

  const clearRecoveryTimer = useCallback(() => {
    if (recoveryTimerRef.current) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  }, []);

  const clearRemoteAudioTimer = useCallback(() => {
    if (remoteAudioTimerRef.current) {
      clearTimeout(remoteAudioTimerRef.current);
      remoteAudioTimerRef.current = null;
    }
  }, []);

  const maybeFinalizeConnectedState = useCallback(
    (origin: string) => {
      const peer = peerConnectionRef.current;
      if (!peer) {
        return false;
      }

      const peerConnected =
        peer.connectionState === 'connected' ||
        peer.iceConnectionState === 'connected' ||
        peer.iceConnectionState === 'completed';

      if (!peerConnected || !remoteAudioReadyRef.current) {
        log('Connection is not ready for the active-call state yet', {
          level: 'debug',
          data: {
            origin,
            connectionState: peer.connectionState,
            iceConnectionState: peer.iceConnectionState,
            remoteAudioReady: remoteAudioReadyRef.current,
          },
        });
        return false;
      }

      clearCallTimeout();
      clearRecoveryTimer();
      clearRemoteAudioTimer();
      autoRetryAttemptsRef.current = 0;
      setCallState('connected');
      if (!connectedNotificationSentRef.current) {
        connectedNotificationSentRef.current = true;
        notifyConnected();
      }

      return true;
    },
    [clearCallTimeout, clearRecoveryTimer, clearRemoteAudioTimer, log, notifyConnected]
  );

  const armRemoteAudioTimer = useCallback(
    (origin: string) => {
      if (remoteAudioReadyRef.current) {
        clearRemoteAudioTimer();
        return;
      }

      clearRemoteAudioTimer();
      remoteAudioTimerRef.current = setTimeout(() => {
        log('Timed out waiting for the remote audio track', {
          level: 'warn',
          data: {
            origin,
            callState: callStateRef.current,
          },
        });
        handleFailureRef.current('remote_audio_missing', {
          origin,
        });
      }, REMOTE_AUDIO_TIMEOUT_MS);
    },
    [clearRemoteAudioTimer, log]
  );

  const markRemoteAudioReady = useCallback(
    (origin: string, track?: { id?: string; muted?: boolean; readyState?: string }) => {
      const wasReady = remoteAudioReadyRef.current;
      remoteAudioReadyRef.current = true;
      clearRemoteAudioTimer();

      if (!wasReady) {
        log('Remote audio track is ready for two-way voice', {
          level: 'debug',
          data: {
            origin,
            trackId: typeof track?.id === 'string' ? track.id : null,
            muted: typeof track?.muted === 'boolean' ? track.muted : null,
            readyState: typeof track?.readyState === 'string' ? track.readyState : null,
          },
        });
      }

      void maybeFinalizeConnectedState(origin);
    },
    [clearRemoteAudioTimer, log, maybeFinalizeConnectedState]
  );

  const hasActiveCallArtifacts = useCallback(() => {
    return Boolean(
      peerConnectionRef.current ||
        localStreamRef.current ||
        remoteStreamRef.current ||
        callTimeoutRef.current ||
        recoveryTimerRef.current ||
        readySentRef.current ||
        remoteReadyRef.current ||
        makingOfferRef.current ||
        remoteDescriptionSetRef.current ||
        connectedNotificationSentRef.current ||
        queuedIceCandidatesRef.current.length > 0 ||
        callStateRef.current !== 'idle'
    );
  }, []);

  const startCallTimeout = useCallback(
    (stage: string, timeoutMs = CALL_SETUP_TIMEOUT_MS) => {
      clearCallTimeout();
      if (!enabledRef.current) {
        return;
      }

      callTimeoutRef.current = setTimeout(() => {
        log('Emergency call stage timed out', {
          level: 'warn',
          data: {
            stage,
            timeoutMs,
            callState: callStateRef.current,
            autoRetryAttempts: autoRetryAttemptsRef.current,
          },
        });
        handleFailureRef.current('timeout', {
          stage,
          timeoutMs,
          callState: callStateRef.current,
        });
      }, timeoutMs);

      log('Armed call timeout', {
        level: 'debug',
        data: {
          stage,
          timeoutMs,
        },
      });
    },
    [clearCallTimeout, log]
  );

  const sendSignal = useCallback(
    (
      type: string,
      payload?: {
        description?: SignalDescription;
        candidate?: SignalCandidate;
        reason?: string;
        recovery_attempt?: number;
      }
    ) => {
      const currentSessionId = sessionIdRef.current;
      const currentTargetUserId = targetUserIdRef.current;
      if (!currentSessionId || !currentTargetUserId) {
        log('Skipped signal because session or target user is missing', {
          level: 'warn',
          data: {
            type,
            hasSessionId: Boolean(currentSessionId),
            hasTargetUserId: Boolean(currentTargetUserId),
          },
        });
        return false;
      }

      const description = payload?.description ? normalizeSignalDescription(payload.description) : null;
      const candidate = payload?.candidate ? normalizeSignalCandidate(payload.candidate) : null;

      const sent = realtimeClient.send({
        type,
        session_id: currentSessionId,
        target_user_id: currentTargetUserId,
        ...(description
          ? {
              description,
              description_type: description.type,
              sdp: description.sdp,
            }
          : {}),
        ...(candidate
          ? {
              candidate,
              candidate_value: candidate.candidate,
              sdp_mid: candidate.sdpMid ?? undefined,
              sdp_m_line_index: candidate.sdpMLineIndex ?? undefined,
              username_fragment: candidate.usernameFragment ?? undefined,
            }
          : {}),
        ...(payload?.reason ? { reason: payload.reason } : {}),
        ...(typeof payload?.recovery_attempt === 'number'
          ? { recovery_attempt: payload.recovery_attempt }
          : {}),
      });

      log(sent ? 'Sent signaling message' : 'Queued signaling message', {
        level: sent ? 'debug' : 'warn',
        data: {
          type,
          descriptionType: description?.type,
          sdpLength: description?.sdp.length,
          candidateType: extractCandidateType(candidate?.candidate),
          reason: payload?.reason,
          recoveryAttempt: payload?.recovery_attempt,
        },
      });
      return sent;
    },
    [log]
  );

  const cleanup = useCallback(
    (options?: {
      notifyRemote?: boolean;
      nextState?: CallState;
      reason?: string;
      restart?: boolean;
      resetRetryCount?: boolean;
    }) => {
      const notifyRemote = options?.notifyRemote ?? false;
      const nextState = options?.nextState ?? 'ended';
      const reason = options?.reason;
      const restart = options?.restart ?? false;

      cleanupTokenRef.current += 1;
      clearCallTimeout();
      clearRecoveryTimer();
      clearRemoteAudioTimer();
      preparingPromiseRef.current = null;
      startingPromiseRef.current = null;

      if (notifyRemote) {
        sendSignal(restart ? 'webrtc.restart' : 'webrtc.hangup', {
          reason,
          recovery_attempt: restart ? autoRetryAttemptsRef.current : undefined,
        });
      }

      const peer = peerConnectionRef.current;
      const localStream = localStreamRef.current;
      const remoteStream = remoteStreamRef.current;

      peerConnectionRef.current = null;
      localStreamRef.current = null;
      remoteStreamRef.current = null;
      queuedIceCandidatesRef.current = [];
      iceServersRef.current = null;
      iceTransportPolicyRef.current = DEFAULT_ICE_TRANSPORT_POLICY;
      remoteAudioReadyRef.current = false;
      readySentRef.current = false;
      makingOfferRef.current = false;
      remoteDescriptionSetRef.current = false;
      connectedNotificationSentRef.current = false;
      updateRemoteReady(false);
      updateLocalReady(false);
      isMutedRef.current = false;
      setIsMuted(false);

      if (options?.resetRetryCount ?? true) {
        autoRetryAttemptsRef.current = 0;
      }

      try {
        peer?.close();
      } catch (error) {
        log('Peer close raised an error during cleanup', {
          level: 'warn',
          data: describeEmergencyCallError(error),
        });
      }

      try {
        localStream?.getTracks().forEach((track: any) => track.stop());
      } catch (error) {
        log('Failed to stop local media tracks during cleanup', {
          level: 'warn',
          data: describeEmergencyCallError(error),
        });
      }

      try {
        remoteStream?.getTracks().forEach((track: any) => track.stop());
      } catch (error) {
        log('Failed to stop remote media tracks during cleanup', {
          level: 'warn',
          data: describeEmergencyCallError(error),
        });
      }

      void AudioModule.setIsAudioActiveAsync(false).catch((error) => {
        log('Failed to deactivate audio session during cleanup', {
          level: 'warn',
          data: describeEmergencyCallError(error),
        });
      });

      setCallState(nextState);
      log('Cleaned up emergency call resources', {
        data: {
          notifyRemote,
          nextState,
          reason,
          restart,
        },
      });
    },
    [
      clearCallTimeout,
      clearRecoveryTimer,
      clearRemoteAudioTimer,
      log,
      sendSignal,
      updateLocalReady,
      updateRemoteReady,
    ]
  );

  const flushQueuedIceCandidates = useCallback(async () => {
    const peer = peerConnectionRef.current;
    const webRTC = webRTCRef.current;
    if (!peer || !remoteDescriptionSetRef.current || !webRTC) {
      return;
    }

    const queued = [...queuedIceCandidatesRef.current];
    queuedIceCandidatesRef.current = [];

    if (queued.length > 0) {
      log('Flushing queued ICE candidates', {
        level: 'debug',
        data: {
          count: queued.length,
        },
      });
    }

    for (const candidate of queued) {
      try {
        await peer.addIceCandidate(new webRTC.RTCIceCandidate(candidate));
      } catch (error) {
        log('Failed to apply queued ICE candidate', {
          level: 'warn',
          data: {
            candidateType: extractCandidateType(candidate.candidate),
            ...describeEmergencyCallError(error),
          },
        });
      }
    }
  }, [log]);

  const sendReadySignal = useCallback(
    (origin: string) => {
      if (readySentRef.current) {
        return;
      }

      readySentRef.current = true;
      sendSignal('webrtc.ready');
      log('Local peer is ready', {
        data: {
          origin,
        },
      });
    },
    [log, sendSignal]
  );

  const createOffer = useCallback(
    async (origin: string) => {
      const peer = peerConnectionRef.current;
      if (!peer || !isInitiator) {
        return;
      }

      if (makingOfferRef.current) {
        log('Skipped offer creation because another offer is in progress', {
          level: 'debug',
          data: {
            origin,
          },
        });
        return;
      }

      if (peer.signalingState !== 'stable') {
        log('Skipped offer creation because signaling state is not stable', {
          level: 'warn',
          data: {
            origin,
            signalingState: peer.signalingState,
          },
        });
        return;
      }

      if (!remoteReadyRef.current) {
        log('Skipped offer creation because remote readiness was not confirmed', {
          level: 'debug',
          data: {
            origin,
          },
        });
        return;
      }

      makingOfferRef.current = true;
      try {
        setCallState('connecting');
        startCallTimeout(`create-offer:${origin}`);
        log('Creating SDP offer', {
          data: {
            origin,
          },
        });

        const offer = await peer.createOffer({
          offerToReceiveAudio: true,
        });
        await peer.setLocalDescription(offer);

        if (!offer?.type || !offer?.sdp) {
          throw new Error('Unable to create a valid WebRTC offer.');
        }

        sendSignal('webrtc.offer', {
          description: {
            type: offer.type,
            sdp: offer.sdp,
          },
        });
        log('Sent SDP offer', {
          data: {
            origin,
            sdpLength: offer.sdp.length,
          },
        });
      } catch (error) {
        log('Failed to create or send SDP offer', {
          level: 'error',
          data: {
            origin,
            ...describeEmergencyCallError(error),
          },
        });
        handleFailureRef.current('offer_failed', {
          origin,
          ...describeEmergencyCallError(error),
        });
      } finally {
        makingOfferRef.current = false;
      }
    },
    [isInitiator, log, sendSignal, startCallTimeout]
  );

  const ensurePeerConnection = useCallback(
    async (origin: string): Promise<boolean> => {
      const currentSessionId = sessionIdRef.current;
      const currentTargetUserId = targetUserIdRef.current;
      if (!currentSessionId || !currentTargetUserId) {
        log('Skipped peer preparation because session or target user is missing', {
          level: 'debug',
          data: {
            origin,
            hasSessionId: Boolean(currentSessionId),
            hasTargetUserId: Boolean(currentTargetUserId),
          },
        });
        return false;
      }

      if (peerConnectionRef.current && !localStreamRef.current) {
        log('Found inconsistent peer state without a local stream; resetting before prepare', {
          level: 'warn',
          data: {
            origin,
          },
        });
        cleanup({
          notifyRemote: false,
          nextState: 'idle',
          reason: 'inconsistent_peer_state',
          resetRetryCount: false,
        });
      }

      if (peerConnectionRef.current && localStreamRef.current) {
        sendReadySignal(`${origin}:existing-peer`);
        return true;
      }

      if (preparingPromiseRef.current) {
        log('Awaiting in-flight peer preparation', {
          level: 'debug',
          data: {
            origin,
          },
        });
        return preparingPromiseRef.current;
      }

      const prepareToken = cleanupTokenRef.current;
      const preparePromise = (async () => {
        setCallState('preparing');
        log('Preparing emergency peer connection', {
          data: {
            origin,
            isInitiator,
          },
        });

        const webRTC = await ensureGlobalsRegistered();
        if (!webRTC) {
          throw new Error(isExpoGoRuntime ? EXPO_GO_ERROR : WEBRTC_MODULE_ERROR);
        }
        webRTCRef.current = webRTC;

        try {
          await AudioModule.setAudioModeAsync({
            playsInSilentMode: true,
            interruptionMode: 'doNotMix',
            allowsRecording: true,
            shouldPlayInBackground: true,
            shouldRouteThroughEarpiece: false,
            allowsBackgroundRecording: true,
          });
          await AudioModule.setIsAudioActiveAsync(true);
          log('Configured audio session for emergency calling', {
            level: 'debug',
            data: {
              origin,
            },
          });
        } catch (error) {
          log('Failed to fully configure the audio session for the call', {
            level: 'warn',
            data: {
              origin,
              ...describeEmergencyCallError(error),
            },
          });
        }

        const iosInfoPlist = (Constants.expoConfig?.ios?.infoPlist ?? {}) as Record<string, unknown>;
        log('Validated native media permission metadata for emergency calling', {
          level: 'debug',
          data: {
            origin,
            platform: Platform.OS,
            hasIosMicrophoneUsageDescription:
              typeof iosInfoPlist.NSMicrophoneUsageDescription === 'string',
            hasIosCameraUsageDescription: typeof iosInfoPlist.NSCameraUsageDescription === 'string',
          },
        });

        const permission = await AudioModule.requestRecordingPermissionsAsync();
        log('Checked microphone permission for emergency call', {
          level: 'debug',
          data: {
            origin,
            granted: permission.granted,
            status: permission.status,
            canAskAgain: permission.canAskAgain,
          },
        });
        if (!permission.granted) {
          throw new Error('Microphone permission is required for the emergency call.');
        }

        if (!iceServersRef.current) {
          try {
            const response = await api.get<WebRTCCallConfigResponse>('/assist/call-config');
            const responseKeys =
              response && typeof response === 'object'
                ? Object.keys(response as Record<string, unknown>)
                : [];
            const responseIceServers = response.iceServers ?? response.ice_servers;
            const responseIceTransportPolicy =
              response.iceTransportPolicy ?? response.ice_transport_policy;

            log('Received WebRTC call config response', {
              level: 'debug',
              data: {
                origin,
                responseKeys,
                hasCamelCaseIceServers: Array.isArray(response.iceServers),
                hasSnakeCaseIceServers: Array.isArray(response.ice_servers),
                hasCamelCaseTransportPolicy: typeof response.iceTransportPolicy === 'string',
                hasSnakeCaseTransportPolicy: typeof response.ice_transport_policy === 'string',
                serverCountFromResponse: Array.isArray(responseIceServers)
                  ? responseIceServers.length
                  : 0,
                transportPolicyFromResponse:
                  typeof responseIceTransportPolicy === 'string'
                    ? responseIceTransportPolicy
                    : null,
              },
            });

            if (responseIceServers == null) {
              log('Call config response did not include iceServers; falling back to default normalization', {
                level: 'warn',
                data: {
                  origin,
                  responseKeys,
                },
              });
            }

            iceServersRef.current = normalizeIceServers(responseIceServers);
            iceTransportPolicyRef.current = normalizeIceTransportPolicy(
              responseIceTransportPolicy
            );
            log('Loaded ICE server configuration', {
              data: {
                serverCount: iceServersRef.current.length,
                hasTurnServer: hasTurnServer(iceServersRef.current),
                iceTransportPolicy: iceTransportPolicyRef.current,
              },
            });
          } catch (error) {
            iceServersRef.current = [...DEFAULT_ICE_SERVERS];
            iceTransportPolicyRef.current = DEFAULT_ICE_TRANSPORT_POLICY;
            log('Failed to load ICE server configuration; using STUN fallback', {
              level: 'warn',
              data: {
                origin,
                ...describeEmergencyCallError(error),
              },
            });
          }

          if (iceServersRef.current && !hasTurnServer(iceServersRef.current)) {
            log('No TURN server is configured; cross-network emergency calls may fail', {
              level: 'warn',
              data: {
                origin,
                iceServers: maskIceServersForLog(iceServersRef.current),
                iceTransportPolicy: iceTransportPolicyRef.current,
              },
            });
          }
        }

        const peerConfiguration = buildPeerConfiguration(
          iceServersRef.current,
          iceTransportPolicyRef.current
        );

        if (!Array.isArray(iceServersRef.current) || iceServersRef.current.length === 0) {
          log('ICE server configuration was empty before peer creation; using fallback servers', {
            level: 'warn',
            data: {
              origin,
              serverCount: peerConfiguration.iceServers.length,
              iceTransportPolicy: peerConfiguration.iceTransportPolicy,
            },
          });
        }

        if (!peerConfiguration.iceServers.length) {
          throw new Error('Cannot prepare WebRTC peer without any ICE servers.');
        }

        const maskedPeerConfiguration = {
          ...peerConfiguration,
          iceServers: maskIceServersForLog(peerConfiguration.iceServers),
        };

        log('Creating RTCPeerConnection for emergency call', {
          level: 'debug',
          data: {
            origin,
            configuration: maskedPeerConfiguration,
          },
        });

        let peer: any;
        try {
          peer = new webRTC.RTCPeerConnection(peerConfiguration as any);
        } catch (error) {
          const detailedError = describeEmergencyCallError(error);
          console.error('Detailed Peer Error:', getDetailedErrorMessage(error), {
            configuration: maskedPeerConfiguration,
            error: detailedError,
          });
          log('Failed to create RTCPeerConnection', {
            level: 'error',
            data: {
              origin,
              configuration: maskedPeerConfiguration,
              serverCount: peerConfiguration.iceServers.length,
              hasTurnServer: hasTurnServer(peerConfiguration.iceServers),
              iceTransportPolicy: peerConfiguration.iceTransportPolicy,
              ...detailedError,
            },
          });
          throw error;
        }

        log('Created RTCPeerConnection for emergency call', {
          level: 'debug',
          data: {
            origin,
            serverCount: peerConfiguration.iceServers.length,
            hasTurnServer: hasTurnServer(peerConfiguration.iceServers),
            iceTransportPolicy: peerConfiguration.iceTransportPolicy,
          },
        });

        peer.addEventListener('icecandidate', (event: any) => {
          if (!event.candidate) {
            log('ICE candidate gathering completed', {
              level: 'debug',
              data: {
                connectionState: peer.connectionState,
                iceGatheringState: peer.iceGatheringState,
              },
            });
            return;
          }

          sendSignal('webrtc.ice-candidate', {
            candidate: {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
              usernameFragment: event.candidate.usernameFragment,
            },
          });
          log('Forwarded ICE candidate', {
            level: 'debug',
            data: {
              candidateType: extractCandidateType(event.candidate.candidate),
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
            },
          });
        });

        peer.addEventListener('icecandidateerror', (event: any) => {
          log('ICE candidate error reported', {
            level: 'warn',
            data: {
              errorCode: event.errorCode,
              errorText: event.errorText,
              hostCandidate: event.hostCandidate,
              url: event.url,
            },
          });
        });

        peer.addEventListener('iceconnectionstatechange', () => {
          log('ICE connection state changed', {
            data: {
              iceConnectionState: peer.iceConnectionState,
            },
          });

          switch (peer.iceConnectionState) {
            case 'checking':
              setCallState('connecting');
              startCallTimeout('ice-checking');
              break;
            case 'disconnected':
              setCallState('connecting');
              startCallTimeout('ice-disconnected', DISCONNECTED_GRACE_PERIOD_MS);
              break;
            case 'failed':
              handleFailureRef.current('ice_failed', {
                iceConnectionState: peer.iceConnectionState,
              });
              break;
            case 'connected':
            case 'completed':
              if (!maybeFinalizeConnectedState('ice-connected')) {
                setCallState('connecting');
                armRemoteAudioTimer('ice-connected');
              }
              break;
          }
        });

        peer.addEventListener('icegatheringstatechange', () => {
          log('ICE gathering state changed', {
            level: 'debug',
            data: {
              iceGatheringState: peer.iceGatheringState,
            },
          });
        });

        peer.addEventListener('signalingstatechange', () => {
          log('Peer signaling state changed', {
            level: 'debug',
            data: {
              signalingState: peer.signalingState,
            },
          });
        });

        peer.addEventListener('connectionstatechange', () => {
          log('Peer connection state changed', {
            data: {
              connectionState: peer.connectionState,
            },
          });

          switch (peer.connectionState) {
            case 'connected':
              if (!maybeFinalizeConnectedState('peer-connected')) {
                setCallState('connecting');
                armRemoteAudioTimer('peer-connected');
              }
              break;
            case 'connecting':
              setCallState('connecting');
              startCallTimeout('peer-connecting');
              break;
            case 'disconnected':
              setCallState('connecting');
              startCallTimeout('peer-disconnected', DISCONNECTED_GRACE_PERIOD_MS);
              break;
            case 'failed':
              handleFailureRef.current('peer_connection_failed', {
                connectionState: peer.connectionState,
              });
              break;
            case 'closed':
              clearCallTimeout();
              break;
          }
        });

        peer.addEventListener('track', (event: any) => {
          const remoteStream =
            event.streams?.[0] ??
            remoteStreamRef.current ??
            (typeof webRTC.MediaStream === 'function' ? new webRTC.MediaStream() : null);

          if (remoteStream && event.track && typeof remoteStream.addTrack === 'function') {
            try {
              remoteStream.addTrack(event.track);
            } catch {
              // Ignore duplicate-track errors from repeated remote track events.
            }
          }

          remoteStreamRef.current = remoteStream ?? remoteStreamRef.current;
          updateRemoteReady(true);

          if (event.track?.kind === 'audio') {
            try {
              event.track.enabled = true;
            } catch {
              // Best-effort ensure the remote audio track stays active.
            }

            const markTrackReady = () => {
              markRemoteAudioReady('remote-audio-track', event.track);
            };

            if (typeof event.track.addEventListener === 'function') {
              event.track.addEventListener('unmute', markTrackReady);
            }

            if (event.track.muted === true) {
              armRemoteAudioTimer('remote-audio-track-muted');
            } else {
              markTrackReady();
            }
          }

          log('Remote media track received', {
            data: {
              kind: event.track?.kind,
              streamCount: event.streams?.length ?? 0,
            },
          });
        });

        peer.addEventListener('negotiationneeded', () => {
          log('Peer negotiation is needed', {
            level: 'debug',
            data: {
              signalingState: peer.signalingState,
              isInitiator,
            },
          });
        });

        let stream: any;
        try {
          stream = await webRTC.mediaDevices.getUserMedia({
            audio: {
              autoGainControl: true,
              echoCancellation: true,
              noiseSuppression: true,
            } as any,
            video: false,
          });
        } catch (error) {
          const detailedError = describeEmergencyCallError(error);
          console.error('Detailed Peer Error:', getDetailedErrorMessage(error), {
            stage: 'getUserMedia',
            error: detailedError,
          });
          log('Failed to create local audio stream for emergency call', {
            level: 'error',
            data: {
              origin,
              platform: Platform.OS,
              ...detailedError,
            },
          });
          throw error;
        }

        log('Local audio stream created', {
          data: {
            audioTrackCount: stream.getAudioTracks().length,
            trackIds: stream.getAudioTracks().map((track: any) => track.id),
          },
        });

        if (stream.getAudioTracks().length === 0) {
          throw new Error('Emergency call setup did not capture a local audio track.');
        }

        stream.getTracks().forEach((track: any) => {
          track.enabled = true;
          peer.addTrack(track, stream);
        });

        if (prepareToken !== cleanupTokenRef.current) {
          try {
            peer.close();
          } catch {
            // Ignore stale cleanup errors.
          }
          try {
            stream.getTracks().forEach((track: any) => track.stop());
          } catch {
            // Ignore stale cleanup errors.
          }

          log('Discarded stale peer preparation after cleanup', {
            level: 'debug',
            data: {
              origin,
            },
          });
          return false;
        }

        localStreamRef.current = stream;
        peerConnectionRef.current = peer;
        updateLocalReady(true);
        setCallState(isInitiator ? 'waiting' : 'ringing');

        sendReadySignal(origin);
        startCallTimeout(`local-ready:${origin}`);
        return true;
      })()
        .catch((error) => {
          const detailedError = describeEmergencyCallError(error);
          console.error('Detailed Peer Error:', getDetailedErrorMessage(error), {
            stage: 'prepare-peer',
            error: detailedError,
          });
          log('Peer preparation failed', {
            level: 'error',
            data: {
              origin,
              platform: Platform.OS,
              ...detailedError,
            },
          });
          setCallState('failed');
          notifyEnded('failed');
          return false;
        })
        .finally(() => {
          if (preparingPromiseRef.current === preparePromise) {
            preparingPromiseRef.current = null;
          }
        });

      preparingPromiseRef.current = preparePromise;
      return preparePromise;
    },
    [
      armRemoteAudioTimer,
      cleanup,
      clearCallTimeout,
      isInitiator,
      log,
      maybeFinalizeConnectedState,
      markRemoteAudioReady,
      notifyEnded,
      sendReadySignal,
      sendSignal,
      startCallTimeout,
      updateLocalReady,
      updateRemoteReady,
    ]
  );

  const start = useCallback(
    async (origin = 'start'): Promise<boolean> => {
      if (!enabledRef.current || !sessionIdRef.current || !targetUserIdRef.current) {
        log('Skipped call start because the hook is not enabled for an active session', {
          level: 'debug',
          data: {
            origin,
            enabled: enabledRef.current,
            hasSessionId: Boolean(sessionIdRef.current),
            hasTargetUserId: Boolean(targetUserIdRef.current),
          },
        });
        return false;
      }

      if (startingPromiseRef.current) {
        log('Awaiting in-flight start operation', {
          level: 'debug',
          data: {
            origin,
          },
        });
        return startingPromiseRef.current;
      }

      const startPromise = (async () => {
        const prepared = await ensurePeerConnection(origin);
        if (prepared && isInitiator && remoteReadyRef.current) {
          await createOffer(origin);
        } else if (prepared) {
          log('Local peer is prepared and waiting for the remote side', {
            level: 'debug',
            data: {
              origin,
              isInitiator,
              remoteReady: remoteReadyRef.current,
            },
          });
        }

        return prepared;
      })().finally(() => {
        if (startingPromiseRef.current === startPromise) {
          startingPromiseRef.current = null;
        }
      });

      startingPromiseRef.current = startPromise;
      return startPromise;
    },
    [createOffer, ensurePeerConnection, isInitiator, log]
  );

  startRef.current = start;

  const handleFailure = useCallback(
    (reason: string, data?: Record<string, unknown>) => {
      if (!enabledRef.current || manualHangupRef.current) {
        return;
      }

      const recoverable = data?.recoverable !== false;
      clearCallTimeout();
      clearRecoveryTimer();
      clearRemoteAudioTimer();

      log('Emergency call hit a failure path', {
        level: recoverable ? 'warn' : 'error',
        data: {
          reason,
          recoverable,
          autoRetryAttempts: autoRetryAttemptsRef.current,
          isInitiator,
          ...data,
        },
      });

      if (recoverable && autoRetryAttemptsRef.current < MAX_AUTO_RETRY_ATTEMPTS) {
        autoRetryAttemptsRef.current += 1;
        setCallState('connecting');

        recoveryTimerRef.current = setTimeout(() => {
          log('Starting automatic WebRTC recovery', {
            level: 'warn',
            data: {
              reason,
              attempt: autoRetryAttemptsRef.current,
            },
          });

          cleanup({
            notifyRemote: true,
            nextState: 'idle',
            reason,
            restart: true,
            resetRetryCount: false,
          });
          void startRef.current(`auto-recovery:${reason}`);
        }, AUTO_RETRY_DELAY_MS);

        return;
      }

      cleanup({
        notifyRemote: false,
        nextState: 'failed',
        reason,
        restart: false,
        resetRetryCount: true,
      });
      notifyEnded('failed');
    },
    [
      cleanup,
      clearCallTimeout,
      clearRecoveryTimer,
      clearRemoteAudioTimer,
      isInitiator,
      log,
      notifyEnded,
    ]
  );

  handleFailureRef.current = handleFailure;

  const retry = useCallback(async (): Promise<boolean> => {
    manualHangupRef.current = false;
    autoRetryAttemptsRef.current = 0;
    log('Manual call retry requested');
    cleanup({
      notifyRemote: true,
      nextState: 'idle',
      reason: 'manual_retry',
      restart: true,
      resetRetryCount: false,
    });
    return start('manual-retry');
  }, [cleanup, log, start]);

  const hangup = useCallback(() => {
    manualHangupRef.current = true;
    cleanup({
      notifyRemote: true,
      nextState: 'ended',
      reason: 'hangup',
      restart: false,
      resetRetryCount: true,
    });
    notifyEnded('ended');
  }, [cleanup, notifyEnded]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) {
      return;
    }

    const nextMuted = !isMutedRef.current;
    stream.getAudioTracks().forEach((track: any) => {
      track.enabled = !nextMuted;
    });

    isMutedRef.current = nextMuted;
    setIsMuted(nextMuted);
    log(nextMuted ? 'Muted local microphone' : 'Unmuted local microphone', {
      level: 'debug',
    });
  }, [log]);

  const handleSignal = useCallback(
    async (payload: SignalPayload) => {
      if (payload.session_id !== sessionIdRef.current) {
        return;
      }

      if (
        targetUserIdRef.current &&
        typeof payload.from_user_id === 'string' &&
        payload.from_user_id !== targetUserIdRef.current
      ) {
        log('Ignored signaling payload from an unexpected sender', {
          level: 'warn',
          data: {
            type: payload.type,
            fromUserId: payload.from_user_id,
            expectedFromUserId: targetUserIdRef.current,
          },
        });
        return;
      }

      const normalizedType = normalizeSignalEventType(payload.type);
      const normalizedPayload = payload as Record<string, unknown>;
      const description = resolveSignalDescription(normalizedPayload);
      const candidate = resolveSignalCandidate(normalizedPayload);

      if (!normalizedType) {
        log('Ignored unsupported signaling payload', {
          level: 'warn',
          data: {
            type: payload.type,
            fromUserId: payload.from_user_id,
            payloadKeys: Object.keys(normalizedPayload).sort(),
          },
        });
        return;
      }

      log('Handling signaling payload', {
        level: 'debug',
        data: {
          type: normalizedType,
          rawType: payload.type,
          fromUserId: payload.from_user_id,
          descriptionType: description?.type,
          sdpLength: description?.sdp.length,
          candidateType: extractCandidateType(candidate?.candidate),
        },
      });

      switch (normalizedType) {
        case 'webrtc.ready': {
          updateRemoteReady(true);
          log('Remote peer reported ready for WebRTC negotiation', {
            level: 'debug',
            data: {
              fromUserId: payload.from_user_id,
              hasLocalPeer: Boolean(peerConnectionRef.current),
              isInitiator,
            },
          });
          const prepared = await ensurePeerConnection('signal:ready');
          if (prepared && isInitiator) {
            await createOffer('signal:ready');
          }
          break;
        }

        case 'webrtc.offer': {
          if (isInitiator) {
            log('Ignored unexpected offer on the initiator side', {
              level: 'warn',
              data: {
                fromUserId: payload.from_user_id,
              },
            });
            return;
          }

          const webRTC = await ensureGlobalsRegistered();
          if (!webRTC) {
            handleFailureRef.current('unsupported_runtime', {
              recoverable: false,
              fromUserId: payload.from_user_id,
            });
            return;
          }

          if (!description) {
            log('Ignored malformed SDP offer', {
              level: 'warn',
              data: {
                fromUserId: payload.from_user_id,
                payloadKeys: Object.keys(normalizedPayload).sort(),
              },
            });
            return;
          }

          log('Received SDP offer', {
            level: 'debug',
            data: {
              fromUserId: payload.from_user_id,
              descriptionType: description.type,
              sdpLength: description.sdp.length,
            },
          });
          updateRemoteReady(true);
          const prepared = await ensurePeerConnection('signal:offer');
          if (!prepared) {
            return;
          }

          const peer = peerConnectionRef.current;
          if (!peer) {
            return;
          }

          if (peer.remoteDescription?.sdp === description.sdp) {
            log('Ignored duplicate SDP offer', {
              level: 'debug',
              data: {
                fromUserId: payload.from_user_id,
              },
            });
            return;
          }

          if (peer.signalingState !== 'stable') {
            log('Ignored out-of-order SDP offer because signaling state was not stable', {
              level: 'warn',
              data: {
                signalingState: peer.signalingState,
              },
            });
            return;
          }

          try {
            await peer.setRemoteDescription(
              new webRTC.RTCSessionDescription({
                type: description.type,
                sdp: description.sdp,
              })
            );
            remoteDescriptionSetRef.current = true;
            await flushQueuedIceCandidates();

            const answer = await peer.createAnswer();
            await peer.setLocalDescription(answer);
            if (!answer?.type || !answer?.sdp) {
              throw new Error('Unable to create a valid WebRTC answer.');
            }

            sendSignal('webrtc.answer', {
              description: {
                type: answer.type,
                sdp: answer.sdp,
              },
            });
            setCallState('connecting');
            startCallTimeout('signal:answer-sent');
            log('Processed SDP offer and sent answer', {
              data: {
                answerSdpLength: answer.sdp.length,
              },
            });
          } catch (error) {
            log('Failed to process SDP offer', {
              level: 'error',
              data: describeEmergencyCallError(error),
            });
            handleFailureRef.current('answer_failed', describeEmergencyCallError(error));
          }
          break;
        }

        case 'webrtc.answer': {
          if (!isInitiator) {
            log('Ignored unexpected answer on the non-initiator side', {
              level: 'warn',
              data: {
                fromUserId: payload.from_user_id,
              },
            });
            return;
          }

          const webRTC = await ensureGlobalsRegistered();
          const peer = peerConnectionRef.current;
          if (!description) {
            log('Ignored malformed SDP answer', {
              level: 'warn',
              data: {
                fromUserId: payload.from_user_id,
                payloadKeys: Object.keys(normalizedPayload).sort(),
              },
            });
            return;
          }

          if (!webRTC || !peer) {
            log('Ignored SDP answer because the peer was not ready', {
              level: 'warn',
              data: {
                fromUserId: payload.from_user_id,
                hasWebRTC: Boolean(webRTC),
                hasPeer: Boolean(peer),
              },
            });
            return;
          }

          log('Received SDP answer', {
            level: 'debug',
            data: {
              fromUserId: payload.from_user_id,
              descriptionType: description.type,
              sdpLength: description.sdp.length,
            },
          });

          if (peer.remoteDescription?.sdp === description.sdp) {
            log('Ignored duplicate SDP answer', {
              level: 'debug',
            });
            return;
          }

          if (peer.signalingState !== 'have-local-offer') {
            log('Ignored SDP answer because the peer was not expecting one', {
              level: 'warn',
              data: {
                signalingState: peer.signalingState,
              },
            });
            return;
          }

          try {
            await peer.setRemoteDescription(
              new webRTC.RTCSessionDescription({
                type: description.type,
                sdp: description.sdp,
              })
            );
            remoteDescriptionSetRef.current = true;
            await flushQueuedIceCandidates();
            setCallState('connecting');
            startCallTimeout('signal:answer-received');
            log('Applied SDP answer', {
              data: {
                sdpLength: description.sdp.length,
              },
            });
          } catch (error) {
            log('Failed to apply SDP answer', {
              level: 'error',
              data: describeEmergencyCallError(error),
            });
            handleFailureRef.current('answer_apply_failed', describeEmergencyCallError(error));
          }
          break;
        }

        case 'webrtc.ice-candidate': {
          const webRTC = await ensureGlobalsRegistered();
          if (!candidate) {
            log('Ignored malformed ICE candidate payload', {
              level: 'warn',
              data: {
                fromUserId: payload.from_user_id,
                payloadKeys: Object.keys(normalizedPayload).sort(),
              },
            });
            return;
          }

          if (!webRTC) {
            return;
          }

          const peer = peerConnectionRef.current;
          if (!peer || !remoteDescriptionSetRef.current) {
            queuedIceCandidatesRef.current.push(candidate);
            log('Queued remote ICE candidate until the remote description is ready', {
              level: 'debug',
              data: {
                candidateType: extractCandidateType(candidate.candidate),
                queueLength: queuedIceCandidatesRef.current.length,
              },
            });
            return;
          }

          try {
            await peer.addIceCandidate(new webRTC.RTCIceCandidate(candidate));
            log('Applied remote ICE candidate', {
              level: 'debug',
              data: {
                candidateType: extractCandidateType(candidate.candidate),
              },
            });
          } catch (error) {
            log('Failed to apply remote ICE candidate', {
              level: 'warn',
              data: {
                candidateType: extractCandidateType(candidate.candidate),
                ...describeEmergencyCallError(error),
              },
            });
          }
          break;
        }

        case 'webrtc.restart': {
          log('Received remote restart request', {
            level: 'warn',
            data: {
              reason: payload.reason,
            },
          });
          manualHangupRef.current = false;
          cleanup({
            notifyRemote: false,
            nextState: 'idle',
            reason: payload.reason ?? 'remote_restart',
            restart: false,
            resetRetryCount: true,
          });
          if (enabledRef.current && sessionIdRef.current && targetUserIdRef.current) {
            await startRef.current('signal:restart');
          }
          break;
        }

        case 'webrtc.hangup': {
          log('Received remote hangup', {
            level: 'warn',
            data: {
              reason: payload.reason,
            },
          });
          cleanup({
            notifyRemote: false,
            nextState: 'ended',
            reason: payload.reason ?? 'remote_hangup',
            restart: false,
            resetRetryCount: true,
          });
          notifyEnded('ended');
          break;
        }
      }
    },
    [
      cleanup,
      createOffer,
      ensurePeerConnection,
      flushQueuedIceCandidates,
      isInitiator,
      log,
      notifyEnded,
      sendSignal,
      startCallTimeout,
      updateRemoteReady,
    ]
  );

  useEffect(() => {
    enabledRef.current = enabled;
    sessionIdRef.current = sessionId;
    targetUserIdRef.current = targetUserId;
  }, [enabled, sessionId, targetUserId]);

  useEffect(() => {
    onConnectedRef.current = onConnected;
    onEndedRef.current = onEnded;
  }, [onConnected, onEnded]);

  useEffect(() => {
    callStateRef.current = callState;
  }, [callState]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }

    const unsubscribe = realtimeClient.subscribe((event: SignalPayload) => {
      if (event.session_id !== sessionId) {
        return;
      }

      if (typeof event.type === 'string' && event.type.startsWith('webrtc.')) {
        void handleSignal(event);
      }
    });

    return unsubscribe;
  }, [handleSignal, sessionId]);

  useEffect(() => {
    const shouldKeepAwake =
      enabled && ['preparing', 'waiting', 'ringing', 'connecting', 'connected'].includes(callState);
    const tag = sessionId ? `${KEEP_AWAKE_TAG_PREFIX}:${sessionId}` : KEEP_AWAKE_TAG_PREFIX;

    if (!shouldKeepAwake) {
      void deactivateKeepAwakeSafely(tag);
      return;
    }

    void activateKeepAwakeSafely(tag);

    return () => {
      void deactivateKeepAwakeSafely(tag);
    };
  }, [callState, enabled, sessionId]);

  useEffect(() => {
    const nextCallKey =
      enabled && sessionId && targetUserId ? `${sessionId}:${targetUserId}:${isInitiator}` : null;
    const previousCallKey = callKeyRef.current;

    if (previousCallKey && previousCallKey !== nextCallKey) {
      manualHangupRef.current = true;
      cleanup({
        notifyRemote: false,
        nextState: 'idle',
        reason: 'session_changed',
        restart: false,
        resetRetryCount: true,
      });
      manualHangupRef.current = false;
    }

    callKeyRef.current = nextCallKey;

    if (nextCallKey) {
      manualHangupRef.current = false;
      log('Emergency voice call activated for the current session', {
        data: {
          callKey: nextCallKey,
          isInitiator,
        },
      });
      void start('effect:enabled');
      return;
    }

    if (previousCallKey || hasActiveCallArtifacts()) {
      cleanup({
        notifyRemote: false,
        nextState: 'idle',
        reason: 'disabled',
        restart: false,
        resetRetryCount: true,
      });
    }
  }, [cleanup, enabled, hasActiveCallArtifacts, isInitiator, log, sessionId, start, targetUserId]);

  useEffect(() => {
    return () => {
      if (!callKeyRef.current && !hasActiveCallArtifacts()) {
        return;
      }

      manualHangupRef.current = true;
      cleanup({
        notifyRemote: false,
        nextState: 'ended',
        reason: 'unmount',
        restart: false,
        resetRetryCount: true,
      });
    };
  }, [cleanup, hasActiveCallArtifacts]);

  return {
    callState,
    isMuted,
    localReady,
    remoteReady,
    errorMessage: null,
    retrySupported: true,
    start,
    retry,
    hangup,
    toggleMute,
    handleSignal,
  };
}
