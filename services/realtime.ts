import { useAuthStore } from '@/stores/authStore';
import type { RealtimeEnvelope } from '@/types/emergency';

import { getApiBaseUrl } from './apiClient';
import { describeEmergencyCallError, logEmergencyCallDebug } from './emergencyCallDebug';

export type RealtimeListener = (event: RealtimeEnvelope) => void;

type OutboundPayload = Record<string, unknown> & { type: string };

const PING_INTERVAL_MS = 25000;
const RECONNECT_BASE_DELAY_MS = 1500;
const RECONNECT_MAX_DELAY_MS = 15000;
const UNAUTHORIZED_CLOSE_CODES = new Set([4001, 4003]);
const INVALID_AUTH_TOKENS = new Set(['null', 'undefined']);

function normalizeRealtimeToken(value?: string | null): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed || INVALID_AUTH_TOKENS.has(trimmed.toLowerCase())) {
    return null;
  }

  return trimmed;
}

function getVerifiedRealtimeToken(explicitToken?: string | null): string | null {
  const authState = useAuthStore.getState();
  const token = normalizeRealtimeToken(explicitToken) ?? normalizeRealtimeToken(authState.accessToken);

  if (
    !authState.hasHydrated ||
    !authState.isAuthenticated ||
    !authState.sessionVerified ||
    !token
  ) {
    return null;
  }

  return token;
}

function isUnauthorizedRealtimeClose(code: number, reason?: string | null): boolean {
  if (UNAUTHORIZED_CLOSE_CODES.has(code)) {
    return true;
  }

  if (!reason) {
    return false;
  }

  const normalizedReason = reason.trim().toLowerCase();
  if (!normalizedReason) {
    return false;
  }

  return (
    normalizedReason.includes('auth') ||
    normalizedReason.includes('token') ||
    normalizedReason.includes('unauthorized') ||
    normalizedReason.includes('not authenticated')
  );
}

function shouldLogRealtimeType(type?: string): boolean {
  if (!type) {
    return false;
  }

  return (
    type.startsWith('webrtc.') ||
    type.startsWith('call.') ||
    type === 'emergency.created' ||
    type === 'emergency.accepted' ||
    type === 'emergency.cleared' ||
    type === 'alert.created' ||
    type === 'alert.acknowledged' ||
    type === 'alert.dismissed'
  );
}

function summarizeRealtimePayload(payload: Record<string, unknown>) {
  const description =
    payload.description &&
    typeof payload.description === 'object' &&
    payload.description !== null
      ? (payload.description as Record<string, unknown>)
      : null;

  const candidate =
    payload.candidate && typeof payload.candidate === 'object' && payload.candidate !== null
      ? (payload.candidate as Record<string, unknown>)
      : null;

  const descriptionType =
    typeof description?.type === 'string'
      ? description.type
      : typeof payload.description_type === 'string'
        ? payload.description_type
        : typeof payload.descriptionType === 'string'
          ? payload.descriptionType
          : typeof payload.sdp_type === 'string'
            ? payload.sdp_type
            : typeof payload.sdpType === 'string'
              ? payload.sdpType
              : payload.type === 'webrtc.offer'
                ? 'offer'
                : payload.type === 'webrtc.answer'
                  ? 'answer'
                  : undefined;

  const sdp =
    typeof description?.sdp === 'string'
      ? description.sdp
      : typeof payload.sdp === 'string'
        ? payload.sdp
        : undefined;

  const candidateValue =
    typeof candidate?.candidate === 'string'
      ? candidate.candidate
      : typeof payload.candidate === 'string'
        ? payload.candidate
        : typeof payload.candidate_value === 'string'
          ? payload.candidate_value
          : undefined;

  const sdpMid =
    typeof candidate?.sdpMid === 'string'
      ? candidate.sdpMid
      : typeof candidate?.sdp_mid === 'string'
        ? (candidate.sdp_mid as string)
        : typeof payload.sdpMid === 'string'
          ? payload.sdpMid
          : typeof payload.sdp_mid === 'string'
            ? payload.sdp_mid
            : undefined;

  const sdpMLineIndex =
    typeof candidate?.sdpMLineIndex === 'number'
      ? candidate.sdpMLineIndex
      : typeof candidate?.sdp_m_line_index === 'number'
        ? (candidate.sdp_m_line_index as number)
        : typeof payload.sdpMLineIndex === 'number'
          ? payload.sdpMLineIndex
          : typeof payload.sdp_m_line_index === 'number'
            ? payload.sdp_m_line_index
            : undefined;

  return {
    type: typeof payload.type === 'string' ? payload.type : undefined,
    sessionId: typeof payload.session_id === 'string' ? payload.session_id : undefined,
    targetUserId: typeof payload.target_user_id === 'string' ? payload.target_user_id : undefined,
    fromUserId: typeof payload.from_user_id === 'string' ? payload.from_user_id : undefined,
    descriptionType,
    sdpLength: typeof sdp === 'string' ? sdp.length : undefined,
    hasCandidate: Boolean(candidateValue),
    sdpMid,
    sdpMLineIndex,
  };
}

function websocketUrl() {
  return `${getApiBaseUrl().replace(/^http/i, 'ws')}/ws/events`;
}

class RealtimeClient {
  private socket: WebSocket | null = null;
  private authToken: string | null = null;
  private listeners = new Set<RealtimeListener>();
  private pendingMessages: string[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private closedExplicitly = false;

  connect(token: string) {
    const nextToken = getVerifiedRealtimeToken(token);
    if (!nextToken) {
      this.disconnect();
      return;
    }

    this.authToken = nextToken;
    this.closedExplicitly = false;

    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      logEmergencyCallDebug({
        level: 'debug',
        scope: 'socket',
        message: 'Realtime socket already open or connecting',
        data: {
          readyState: this.socket.readyState,
        },
      });
      return;
    }

    logEmergencyCallDebug({
      scope: 'socket',
      message: 'Realtime socket connect requested',
    });
    this.openSocket();
  }

  disconnect() {
    const hadConnectionState = Boolean(
      this.socket ||
        this.authToken ||
        this.reconnectTimer ||
        this.pingInterval ||
        this.pendingMessages.length > 0
    );

    this.closedExplicitly = true;
    this.authToken = null;
    this.pendingMessages = [];
    this.clearReconnectTimer();
    this.stopPing();

    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors.
      }
    }

    this.socket = null;
    if (!hadConnectionState) {
      return;
    }

    logEmergencyCallDebug({
      scope: 'socket',
      message: 'Realtime socket disconnected explicitly',
    });
  }

  subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(payload: OutboundPayload): boolean {
    const serialized = JSON.stringify(payload);
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(serialized);
      if (shouldLogRealtimeType(payload.type)) {
        logEmergencyCallDebug({
          level: 'debug',
          scope: 'socket',
          message: 'Realtime payload sent',
          sessionId: typeof payload.session_id === 'string' ? payload.session_id : null,
          targetUserId: typeof payload.target_user_id === 'string' ? payload.target_user_id : null,
          data: summarizeRealtimePayload(payload),
        });
      }
      return true;
    }

    const token = getVerifiedRealtimeToken(this.authToken);
    if (!token) {
      this.pendingMessages = [];
      return false;
    }

    this.pendingMessages.push(serialized);
    if (shouldLogRealtimeType(payload.type)) {
      logEmergencyCallDebug({
        level: 'warn',
        scope: 'socket',
        message: 'Realtime payload queued while socket is unavailable',
        sessionId: typeof payload.session_id === 'string' ? payload.session_id : null,
        targetUserId: typeof payload.target_user_id === 'string' ? payload.target_user_id : null,
        data: {
          ...summarizeRealtimePayload(payload),
          queueLength: this.pendingMessages.length,
          readyState: this.socket?.readyState ?? 'none',
        },
      });
    }
    this.connect(token);
    return false;
  }

  isConnected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private openSocket() {
    const token = getVerifiedRealtimeToken(this.authToken);
    if (!token) {
      this.disconnect();
      return;
    }

    this.authToken = token;
    this.clearReconnectTimer();
    this.stopPing();

    const socket = new WebSocket(websocketUrl());
    this.socket = socket;
    logEmergencyCallDebug({
      scope: 'socket',
      message: 'Opening realtime socket',
      data: {
        url: websocketUrl(),
      },
    });

    socket.onopen = () => {
      this.reconnectAttempts = 0;
      socket.send(JSON.stringify({ token }));
      this.flushPendingMessages();
      this.startPing();
      logEmergencyCallDebug({
        scope: 'socket',
        message: 'Realtime socket opened',
        data: {
          pendingMessages: this.pendingMessages.length,
        },
      });
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string' || event.data === 'pong') {
        return;
      }

      try {
        const payload = JSON.parse(event.data) as RealtimeEnvelope;
          if (payload.type === 'auth.expired') {
            logEmergencyCallDebug({
              level: 'warn',
              scope: 'socket',
            message: 'Realtime socket reported expired auth',
            data: {
                reason: payload.message,
              },
            });
            this.pauseUntilLogin('auth_expired_message', {
              reason: payload.message,
            });
            return;
          }
          if (shouldLogRealtimeType(payload.type)) {
            logEmergencyCallDebug({
              level: 'debug',
            scope: 'socket',
            message: 'Realtime payload received',
            sessionId: payload.session_id ?? payload.session?.id ?? null,
            targetUserId: payload.target_user_id ?? null,
            data: summarizeRealtimePayload(payload as unknown as Record<string, unknown>),
          });
        }
        for (const listener of this.listeners) {
          listener(payload);
        }
      } catch (error) {
        logEmergencyCallDebug({
          level: 'warn',
          scope: 'socket',
          message: 'Failed to parse realtime payload',
          data: describeEmergencyCallError(error),
        });
      }
    };

    socket.onerror = (event) => {
      logEmergencyCallDebug({
        level: 'warn',
        scope: 'socket',
        message: 'Realtime socket reported an error',
        data: {
          eventType: event.type,
          readyState: socket.readyState,
        },
      });
      if (!this.closedExplicitly) {
        try {
          socket.close();
        } catch {
          // Ignore close errors.
        }
      }
    };

    socket.onclose = (event) => {
      this.stopPing();
      if (this.socket === socket) {
        this.socket = null;
      }

      logEmergencyCallDebug({
        level: this.closedExplicitly ? 'info' : 'warn',
        scope: 'socket',
        message: this.closedExplicitly
          ? 'Realtime socket closed after explicit disconnect'
          : 'Realtime socket closed unexpectedly',
        data: {
          reconnectAttempts: this.reconnectAttempts,
          pendingMessages: this.pendingMessages.length,
          code: event.code,
          reason: event.reason,
        },
      });

      if (!this.closedExplicitly) {
        if (isUnauthorizedRealtimeClose(event.code, event.reason)) {
          this.pauseUntilLogin('unauthorized_socket_close', {
            code: event.code,
            reason: event.reason,
          });
          return;
        }
        this.scheduleReconnect();
      }
    };
  }

  private flushPendingMessages() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const queued = [...this.pendingMessages];
    this.pendingMessages = [];
    if (queued.length > 0) {
      logEmergencyCallDebug({
        scope: 'socket',
        message: 'Flushing queued realtime payloads',
        data: {
          count: queued.length,
        },
      });
    }
    for (const item of queued) {
      this.socket.send(item);
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) {
      return;
    }

    const token = getVerifiedRealtimeToken(this.authToken);
    if (!token) {
      return;
    }

    this.authToken = token;

    const delay = Math.min(
      RECONNECT_BASE_DELAY_MS * Math.max(1, this.reconnectAttempts + 1),
      RECONNECT_MAX_DELAY_MS
    );

    this.reconnectAttempts += 1;
    logEmergencyCallDebug({
      level: 'warn',
      scope: 'socket',
      message: 'Scheduling realtime socket reconnect',
      data: {
        attempt: this.reconnectAttempts,
        delayMs: delay,
      },
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      const nextToken = getVerifiedRealtimeToken(this.authToken);
      if (!this.closedExplicitly && nextToken) {
        this.authToken = nextToken;
        this.openSocket();
      }
    }, delay);
  }

  private pauseUntilLogin(reason: string, data?: Record<string, unknown>) {
    this.closedExplicitly = true;
    this.authToken = null;
    this.pendingMessages = [];
    this.clearReconnectTimer();
    this.stopPing();

    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors.
      }
    }

    this.socket = null;
    logEmergencyCallDebug({
      level: 'warn',
      scope: 'socket',
      message: 'Realtime auth is invalid; socket will stay paused until the next login',
      data: {
        reason,
        ...data,
      },
    });
    require('../utils/authSession').resetClientSession();
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startPing() {
    this.stopPing();
    this.pingInterval = setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send('ping');
      }
    }, PING_INTERVAL_MS);
  }

  private stopPing() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }
}

export const realtimeClient = new RealtimeClient();
