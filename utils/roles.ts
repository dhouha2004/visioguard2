import type { AppMode } from '@/stores/settingsStore';
import type { HomeRoute } from '@/utils/appRoutes';

export type AccountRole = 'blind' | 'malvoyant' | 'assistant';

const ROLE_TO_MODE: Record<AccountRole, AppMode> = {
  blind: 'blind',
  malvoyant: 'low_vision',
  assistant: 'assistant',
};

const ROLE_TO_HOME_ROUTE: Record<AccountRole, HomeRoute> = {
  blind: '/blind/home',
  malvoyant: '/malvoyant/home',
  assistant: '/assistant/home',
};

const ROLE_TO_ROUTE_SEGMENT: Record<AccountRole, string> = {
  blind: 'blind',
  malvoyant: 'malvoyant',
  assistant: 'assistant',
};

export function normalizeAccountRole(value: unknown): AccountRole | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');

  switch (normalized) {
    case 'client_blind':
    case 'blind':
      return 'blind';
    case 'client_low_vision':
    case 'low_vision':
    case 'lowvision':
    case 'malvoyant':
    case 'visually_impaired':
      return 'malvoyant';
    case 'assistant':
      return 'assistant';
    default:
      return null;
  }
}

export function getModeForRole(role: AccountRole): AppMode {
  return ROLE_TO_MODE[role];
}

export function getHomeRouteForRole(role: AccountRole): HomeRoute {
  return ROLE_TO_HOME_ROUTE[role];
}

export function getRouteSegmentForRole(role: AccountRole): string {
  return ROLE_TO_ROUTE_SEGMENT[role];
}

export function getRoleFromMode(mode: AppMode): AccountRole {
  return mode === 'low_vision' ? 'malvoyant' : mode;
}

export function getRoleFromRouteSegment(segment?: string | null): AccountRole | null {
  if (!segment) {
    return null;
  }

  const normalized = segment.replace(/[()]/g, '').trim().toLowerCase();

  switch (normalized) {
    case 'blind':
      return 'blind';
    case 'lowvision':
    case 'low_vision':
    case 'malvoyant':
      return 'malvoyant';
    case 'assistant':
      return 'assistant';
    default:
      return null;
  }
}

export function getRoleDisplayName(role: AccountRole): string {
  switch (role) {
    case 'blind':
      return 'Blind';
    case 'malvoyant':
      return 'Visually impaired';
    case 'assistant':
      return 'Assistant';
  }
}
