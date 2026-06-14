type EmergencyCallLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type EmergencyCallLogEntry = {
  id: number;
  at: string;
  level: EmergencyCallLogLevel;
  scope: string;
  message: string;
  sessionId?: string | null;
  targetUserId?: string | null;
  data?: Record<string, unknown>;
};

type EmergencyCallLogListener = (logs: EmergencyCallLogEntry[]) => void;

const MAX_EMERGENCY_CALL_LOGS = 250;

let nextLogId = 1;
let emergencyCallLogs: EmergencyCallLogEntry[] = [];
const listeners = new Set<EmergencyCallLogListener>();

function buildConsoleMessage(entry: EmergencyCallLogEntry) {
  const prefix = `[emergency-call][${entry.scope}] ${entry.message}`;
  const name = typeof entry.data?.name === 'string' ? entry.data.name.trim() : '';
  const message = typeof entry.data?.message === 'string' ? entry.data.message.trim() : '';
  const detail = name && message ? `${name}: ${message}` : message;

  if (!detail || prefix.includes(detail)) {
    return prefix;
  }

  return `${prefix}: ${detail}`;
}

function toSerializableValue(value: unknown): unknown {
  if (value == null) {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => toSerializableValue(item));
  }

  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, nested]) => typeof nested !== 'function')
        .map(([key, nested]) => [key, toSerializableValue(nested)])
    );
  }

  return value;
}

function emitLogs() {
  const snapshot = [...emergencyCallLogs];
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function logEmergencyCallDebug(input: {
  level?: EmergencyCallLogLevel;
  scope: string;
  message: string;
  sessionId?: string | null;
  targetUserId?: string | null;
  data?: Record<string, unknown>;
}) {
  const entry: EmergencyCallLogEntry = {
    id: nextLogId++,
    at: new Date().toISOString(),
    level: input.level ?? 'info',
    scope: input.scope,
    message: input.message,
    sessionId: input.sessionId ?? null,
    targetUserId: input.targetUserId ?? null,
    data: input.data ? (toSerializableValue(input.data) as Record<string, unknown>) : undefined,
  };

  emergencyCallLogs = [...emergencyCallLogs.slice(-(MAX_EMERGENCY_CALL_LOGS - 1)), entry];

  const consoleMethod =
    entry.level === 'error' ? console.error : entry.level === 'warn' ? console.warn : console.info;
  const consoleMessage = buildConsoleMessage(entry);

  if (entry.data && Object.keys(entry.data).length > 0) {
    consoleMethod(consoleMessage, {
      sessionId: entry.sessionId,
      targetUserId: entry.targetUserId,
      ...entry.data,
    });
  } else if (entry.sessionId || entry.targetUserId) {
    consoleMethod(consoleMessage, {
      sessionId: entry.sessionId,
      targetUserId: entry.targetUserId,
    });
  } else {
    consoleMethod(consoleMessage);
  }

  emitLogs();
  return entry;
}

export function subscribeEmergencyCallDebug(listener: EmergencyCallLogListener) {
  listeners.add(listener);
  listener([...emergencyCallLogs]);
  return () => {
    listeners.delete(listener);
  };
}

export function getEmergencyCallDebugLogs() {
  return [...emergencyCallLogs];
}

export function clearEmergencyCallDebugLogs() {
  emergencyCallLogs = [];
  emitLogs();
}

export function describeEmergencyCallError(error: unknown) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }

  return {
    message: typeof error === 'string' ? error : 'Unknown error',
  };
}
