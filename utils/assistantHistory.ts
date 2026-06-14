import type { AssistanceSession, EmergencyAlert } from '@/types/emergency';

const FINAL_SESSION_STATUSES = new Set(['ended', 'cancelled', 'failed']);
const EXPIRY_HISTORY_PROTECTION_DAYS = 10;

export type ExpiryAlertDetails = {
  daysRemaining: number | null;
  expiryDateIso: string | null;
  isProtected: boolean;
  status: 'warning' | 'expired' | 'unknown';
};

function normalizeToken(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }
  return null;
}

function extractExpiryDetailsFromMessage(message?: string | null): ExpiryAlertDetails | null {
  if (!message?.trim()) {
    return null;
  }

  const trimmed = message.trim();
  const lowered = trimmed.toLowerCase();
  const dateMatch = trimmed.match(/(\d{4}-\d{2}-\d{2})/);
  const daysRemainingMatch = trimmed.match(/expires in (\d+) days?/i);
  const expiredAgoMatch = trimmed.match(/\((\d+) days? ago\)/i);

  if (lowered.includes('expired')) {
    const daysAgo = expiredAgoMatch ? Number(expiredAgoMatch[1]) : null;
    return {
      daysRemaining: Number.isFinite(daysAgo as number) ? -(daysAgo as number) : null,
      expiryDateIso: dateMatch?.[1] ?? null,
      isProtected: true,
      status: 'expired',
    };
  }

  if (lowered.includes('expires today')) {
    return {
      daysRemaining: 0,
      expiryDateIso: dateMatch?.[1] ?? null,
      isProtected: true,
      status: 'warning',
    };
  }

  if (!daysRemainingMatch) {
    return null;
  }

  const daysRemaining = Number(daysRemainingMatch[1]);
  return {
    daysRemaining,
    expiryDateIso: dateMatch?.[1] ?? null,
    isProtected: daysRemaining < EXPIRY_HISTORY_PROTECTION_DAYS,
    status: 'warning',
  };
}

export function isFinalSessionStatus(status?: string | null): boolean {
  return FINAL_SESSION_STATUSES.has(normalizeToken(status));
}

export function getExpiryAlertDetails(alert: EmergencyAlert): ExpiryAlertDetails | null {
  if (normalizeToken(alert.trigger_source) !== 'expiry') {
    return null;
  }

  const deliveryStatus = alert.delivery_status ?? {};
  const statusToken = normalizeToken(
    typeof deliveryStatus.expiry_status === 'string' ? deliveryStatus.expiry_status : null
  );
  const daysRemaining = toNumber(deliveryStatus.days_remaining);
  const expiryDateIso =
    typeof deliveryStatus.expiry_date_iso === 'string' ? deliveryStatus.expiry_date_iso : null;
  const protectedFlag =
    typeof deliveryStatus.history_protected === 'boolean'
      ? deliveryStatus.history_protected
      : null;

  if (statusToken === 'warning' || statusToken === 'expired') {
    return {
      daysRemaining,
      expiryDateIso,
      isProtected:
        protectedFlag ??
        (statusToken === 'expired' ||
          (typeof daysRemaining === 'number' && daysRemaining < EXPIRY_HISTORY_PROTECTION_DAYS)),
      status: statusToken,
    };
  }

  return extractExpiryDetailsFromMessage(alert.message);
}

export function isProtectedAssistantAlert(
  alert: EmergencyAlert,
  sessionsById: Map<string, AssistanceSession>
): boolean {
  const linkedSession = alert.session_id ? sessionsById.get(alert.session_id) : undefined;
  if (linkedSession && !isFinalSessionStatus(linkedSession.status)) {
    return true;
  }

  const expiryDetails = getExpiryAlertDetails(alert);
  return expiryDetails?.isProtected ?? false;
}

export function canDismissAssistantAlert(
  alert: EmergencyAlert,
  sessionsById: Map<string, AssistanceSession>
): boolean {
  const linkedSession = alert.session_id ? sessionsById.get(alert.session_id) : undefined;
  if (linkedSession) {
    return isFinalSessionStatus(linkedSession.status);
  }

  if (isProtectedAssistantAlert(alert, sessionsById)) {
    return true;
  }

  return ['acknowledged', 'resolved'].includes(normalizeToken(alert.status));
}

export function getAlertStatusLabel(alert: EmergencyAlert): string {
  const expiryDetails = getExpiryAlertDetails(alert);
  if (expiryDetails?.status === 'expired') {
    return 'Expired';
  }
  if (expiryDetails?.status === 'warning') {
    return 'Warning';
  }
  return normalizeToken(alert.status) || 'created';
}

export function shouldKeepAlertAfterClearAllHistory(
  alert: EmergencyAlert,
  sessionsById: Map<string, AssistanceSession>
): boolean {
  const linkedSession = alert.session_id ? sessionsById.get(alert.session_id) : undefined;
  if (linkedSession) {
    return !isFinalSessionStatus(linkedSession.status);
  }

  return isProtectedAssistantAlert(alert, sessionsById);
}
