import { create } from 'zustand';

import type {
  AssistanceSession,
  EmergencyAlert,
  IncomingEmergency,
  PairingSummary,
} from '@/types/emergency';
import { mergeAssistanceSessionState } from '@/utils/assistanceSessionState';

interface EmergencyContact {
  id: string;
  name: string;
  email: string;
  phone?: string;
  relationship_label?: string;
  is_primary: boolean;
}

interface AppState {
  contacts: EmergencyContact[];
  setContacts: (contacts: EmergencyContact[]) => void;
  addContact: (contact: EmergencyContact) => void;
  removeContact: (id: string) => void;

  pairings: PairingSummary[];
  setPairings: (pairings: PairingSummary[]) => void;

  activeSession: AssistanceSession | null;
  setActiveSession: (session: AssistanceSession | null) => void;

  sessions: AssistanceSession[];
  setSessions: (sessions: AssistanceSession[]) => void;
  upsertSession: (session: AssistanceSession) => void;
  removeSession: (id: string) => void;

  alerts: EmergencyAlert[];
  setAlerts: (alerts: EmergencyAlert[]) => void;
  upsertAlert: (alert: EmergencyAlert) => void;
  removeAlert: (id: string) => void;

  incomingEmergency: IncomingEmergency | null;
  setIncomingEmergency: (incoming: IncomingEmergency | null) => void;
  clearIncomingEmergency: () => void;

  isEmergencyActive: boolean;
  setEmergencyActive: (value: boolean) => void;

  isOnline: boolean;
  setOnline: (value: boolean) => void;

  resetRuntimeState: () => void;
}

function shallowEqualItem<T extends object>(current: T, next: T): boolean {
  if (Object.is(current, next)) {
    return true;
  }

  const currentKeys = Object.keys(current) as Array<keyof T>;
  const nextKeys = Object.keys(next) as Array<keyof T>;
  if (currentKeys.length !== nextKeys.length) {
    return false;
  }

  for (const key of currentKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(next, key) ||
      !Object.is(current[key], next[key])
    ) {
      return false;
    }
  }

  return true;
}

function shallowEqualNullableItem<T extends object>(current: T | null, next: T | null): boolean {
  if (current === null || next === null) {
    return current === next;
  }

  return shallowEqualItem(current, next);
}

function shallowEqualList<T extends { id: string }>(current: T[], next: T[]): boolean {
  if (current === next) {
    return true;
  }

  if (current.length !== next.length) {
    return false;
  }

  for (let index = 0; index < current.length; index += 1) {
    if (
      current[index].id !== next[index].id ||
      !shallowEqualItem(current[index], next[index])
    ) {
      return false;
    }
  }

  return true;
}

function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex((current) => current.id === item.id);
  if (index === -1) {
    return [item, ...items];
  }

  if (shallowEqualItem(items[index], item)) {
    return items;
  }

  const next = [...items];
  next[index] = item;
  return next;
}

export const useAppStore = create<AppState>()((set) => ({
  contacts: [],
  setContacts: (contacts) =>
    set((state) => (shallowEqualList(state.contacts, contacts) ? state : { contacts })),
  addContact: (contact) =>
    set((state) => {
      const existingContact = state.contacts.find((current) => current.id === contact.id);
      if (!existingContact) {
        return { contacts: [...state.contacts, contact] };
      }

      const nextContacts = upsertById(state.contacts, contact);
      return nextContacts === state.contacts ? state : { contacts: nextContacts };
    }),
  removeContact: (id) =>
    set((state) => {
      const nextContacts = state.contacts.filter((contact) => contact.id !== id);
      return nextContacts.length === state.contacts.length ? state : { contacts: nextContacts };
    }),

  pairings: [],
  setPairings: (pairings) =>
    set((state) => (shallowEqualList(state.pairings, pairings) ? state : { pairings })),

  activeSession: null,
  setActiveSession: (session) =>
    set((state) => {
      const nextSession =
        session && state.activeSession?.id === session.id
          ? mergeAssistanceSessionState(state.activeSession, session)
          : session;

      return shallowEqualNullableItem(state.activeSession, nextSession)
        ? state
        : { activeSession: nextSession };
    }),

  sessions: [],
  setSessions: (sessions) =>
    set((state) => (shallowEqualList(state.sessions, sessions) ? state : { sessions })),
  upsertSession: (session) =>
    set((state) => {
      const existingSession = state.sessions.find((current) => current.id === session.id) ?? null;
      const resolvedSession = mergeAssistanceSessionState(existingSession, session);
      const nextSessions = upsertById(state.sessions, resolvedSession);
      const nextActiveSession =
        state.activeSession?.id === resolvedSession.id
          ? shallowEqualNullableItem(state.activeSession, resolvedSession)
            ? state.activeSession
            : mergeAssistanceSessionState(state.activeSession, resolvedSession)
          : state.activeSession;

      if (
        nextSessions === state.sessions &&
        nextActiveSession === state.activeSession
      ) {
        return state;
      }

      return {
        activeSession: nextActiveSession,
        sessions: nextSessions,
      };
    }),
  removeSession: (id) =>
    set((state) => {
      const nextSessions = state.sessions.filter((session) => session.id !== id);
      const nextActiveSession = state.activeSession?.id === id ? null : state.activeSession;

      if (
        nextSessions.length === state.sessions.length &&
        nextActiveSession === state.activeSession
      ) {
        return state;
      }

      return {
        activeSession: nextActiveSession,
        sessions: nextSessions,
      };
    }),

  alerts: [],
  setAlerts: (alerts) =>
    set((state) => (shallowEqualList(state.alerts, alerts) ? state : { alerts })),
  upsertAlert: (alert) =>
    set((state) => {
      const nextAlerts = upsertById(state.alerts, alert);
      return nextAlerts === state.alerts ? state : { alerts: nextAlerts };
    }),
  removeAlert: (id) =>
    set((state) => {
      const nextAlerts = state.alerts.filter((alert) => alert.id !== id);
      return nextAlerts.length === state.alerts.length ? state : { alerts: nextAlerts };
    }),

  incomingEmergency: null,
  setIncomingEmergency: (incomingEmergency) =>
    set((state) =>
      shallowEqualNullableItem(state.incomingEmergency, incomingEmergency)
        ? state
        : { incomingEmergency }
    ),
  clearIncomingEmergency: () =>
    set((state) => (state.incomingEmergency === null ? state : { incomingEmergency: null })),

  isEmergencyActive: false,
  setEmergencyActive: (isEmergencyActive) =>
    set((state) =>
      state.isEmergencyActive === isEmergencyActive ? state : { isEmergencyActive }
    ),

  isOnline: true,
  setOnline: (isOnline) =>
    set((state) => (state.isOnline === isOnline ? state : { isOnline })),

  resetRuntimeState: () =>
    set({
      contacts: [],
      pairings: [],
      activeSession: null,
      sessions: [],
      alerts: [],
      incomingEmergency: null,
      isEmergencyActive: false,
      isOnline: true,
    }),
}));

export type { AssistanceSession, EmergencyAlert, IncomingEmergency, PairingSummary };
