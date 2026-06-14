import type { AssistanceSession, SessionStatus } from '@/types/emergency';

const SESSION_STATUS_RANK: Record<string, number> = {
  pending: 0,
  accepted: 1,
  connecting: 2,
  connected: 3,
  ended: 4,
  cancelled: 4,
  failed: 4,
};

function getSessionStatusRank(status: SessionStatus | undefined | null) {
  if (!status) {
    return -1;
  }

  return SESSION_STATUS_RANK[status] ?? -1;
}

function isNonFinalRegression(currentStatus: SessionStatus, nextStatus: SessionStatus) {
  const currentRank = getSessionStatusRank(currentStatus);
  const nextRank = getSessionStatusRank(nextStatus);

  return currentRank >= 0 && nextRank >= 0 && nextRank < currentRank && currentRank < 4;
}

export function mergeAssistanceSessionState(
  current: AssistanceSession | null,
  next: AssistanceSession
): AssistanceSession {
  if (!current || current.id !== next.id) {
    return next;
  }

  const merged: AssistanceSession = {
    ...current,
    ...next,
    accepted_at: next.accepted_at ?? current.accepted_at ?? null,
    connected_at: next.connected_at ?? current.connected_at ?? null,
    ended_at: next.ended_at ?? current.ended_at ?? null,
  };

  if (isNonFinalRegression(current.status, next.status)) {
    return {
      ...merged,
      status: current.status,
    };
  }

  return merged;
}
