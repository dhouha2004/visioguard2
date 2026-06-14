import type { AppMode } from '@/stores/settingsStore';
import {
  getHomeRouteForRole,
  getModeForRole,
  getRoleFromMode,
  getRoleFromRouteSegment,
  type AccountRole,
} from '@/utils/roles';

export type HomeRoute = '/blind/home' | '/malvoyant/home' | '/assistant/home';
export type SettingsRoute = '/blind/settings' | '/malvoyant/settings' | '/assistant/settings';
export type EntryRoute =
  | HomeRoute
  | '/preauth/language'
  | '/preauth/mode'
  | '/preauth/register'
  | '/preauth/login'
  | '/pairing'
  | '/pairing/code-display'
  | '/auth/pairing-display'
  | '/auth/permissions'
  | '/onboarding/language';

interface EntryRouteState {
  isAuthenticated: boolean;
  role: AccountRole | null;
  preferredAuthScreen: 'register' | 'login';
  languageSelectionComplete: boolean;
  languageConfirmedThisSession: boolean;
  registrationModeSelected: boolean;
  mode: AppMode;
}

const AUTHENTICATED_SHARED_SEGMENTS = new Set([
  'assist',
  'camera',
  'navigation',
  'pairing',
  'settings',
]);

export function getHomeRouteForMode(mode: AppMode): HomeRoute {
  return getHomeRouteForRole(getRoleFromMode(mode));
}

export function getSettingsRouteForMode(mode: AppMode): SettingsRoute {
  switch (getRoleFromMode(mode)) {
    case 'blind':
      return '/blind/settings';
    case 'malvoyant':
      return '/malvoyant/settings';
    case 'assistant':
      return '/assistant/settings';
  }
}

export function requiresPairingIdentity(mode: AppMode): boolean {
  return mode === 'blind' || mode === 'low_vision';
}

export function getCurrentRouteFromSegments(segments: readonly string[]): string {
  if (segments.length === 0) {
    return '/';
  }

  return `/${segments.join('/')}`;
}

function getDefaultUnauthenticatedRoute(state: EntryRouteState): EntryRoute {
  if (!state.languageConfirmedThisSession || !state.languageSelectionComplete) {
    return '/preauth/language';
  }

  if (state.preferredAuthScreen === 'register') {
    return state.registrationModeSelected ? '/preauth/register' : '/preauth/mode';
  }

  return '/preauth/login';
}

function getCanonicalUnauthenticatedRoute(currentRoute: string): string | null {
  switch (currentRoute) {
    case '/preauth/language':
    case '/onboarding/language':
      return 'language';
    case '/preauth/mode':
    case '/onboarding/mode':
      return 'mode';
    case '/preauth/register':
    case '/auth/register':
      return 'register';
    case '/preauth/login':
    case '/auth/login':
      return 'login';
    case '/auth/forgot-password':
      return 'forgot-password';
    default:
      return null;
  }
}

export function resolveEntryRoute(state: EntryRouteState): EntryRoute {
  const accountMode = state.role ? getModeForRole(state.role) : state.mode;

  if (state.isAuthenticated && state.role) {
    return getHomeRouteForRole(state.role);
  }

  if (!state.isAuthenticated) {
    return getDefaultUnauthenticatedRoute(state);
  }

  return getHomeRouteForMode(accountMode);
}

export function getProtectedRedirect(
  segments: readonly string[],
  state: EntryRouteState
): EntryRoute | null {
  const topLevelSegment = segments[0];
  const currentRoute = getCurrentRouteFromSegments(segments);
  const accountMode = state.role ? getModeForRole(state.role) : state.mode;
  const canonicalUnauthenticatedRoute = getCanonicalUnauthenticatedRoute(currentRoute);

  if (state.isAuthenticated && state.role) {
    const assignedHomeRoute = getHomeRouteForRole(state.role);
    const requestedRole = getRoleFromRouteSegment(topLevelSegment);

    if (!topLevelSegment) {
      return assignedHomeRoute;
    }

    if (requestedRole) {
      return requestedRole === state.role ? null : assignedHomeRoute;
    }

    if (topLevelSegment === 'auth' || topLevelSegment === 'onboarding' || topLevelSegment === 'preauth') {
      return assignedHomeRoute;
    }

    if (AUTHENTICATED_SHARED_SEGMENTS.has(topLevelSegment)) {
      return null;
    }

    return null;
  }

  if (!state.isAuthenticated) {
    if (!state.languageConfirmedThisSession || !state.languageSelectionComplete) {
      return canonicalUnauthenticatedRoute === 'language' ? null : '/preauth/language';
    }

    switch (canonicalUnauthenticatedRoute) {
      case 'language':
      case 'login':
      case 'forgot-password':
        return null;
      case 'mode':
        return null;
      case 'register':
        return state.registrationModeSelected ? null : '/preauth/mode';
      default:
        return getDefaultUnauthenticatedRoute(state);
    }
  }

  if (!topLevelSegment) {
    return getHomeRouteForMode(accountMode);
  }

  if (topLevelSegment === 'auth' || topLevelSegment === 'onboarding' || topLevelSegment === 'preauth') {
    return getHomeRouteForMode(accountMode);
  }

  if (getRoleFromRouteSegment(topLevelSegment)) {
    return null;
  }

  return null;
}
