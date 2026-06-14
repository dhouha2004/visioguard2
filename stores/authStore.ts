import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import { create } from 'zustand';
import { createJSONStorage, persist } from '@/utils/zustandMiddlewareCompat';

import { api } from '../services/apiClient';
import type { AppLanguage, AppMode } from './settingsStore';
import type { AuthTokensResponse } from '@/types/auth';
import { normalizeAccountRole, type AccountRole } from '@/utils/roles';

interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  role: AccountRole | null;
  isAuthenticated: boolean;
  sessionVerified: boolean;
  isSessionBootstrapping: boolean;
  isLoading: boolean;
  hasHydrated: boolean;

  login: (email: string, password: string) => Promise<AuthTokensResponse>;
  register: (
    email: string,
    password: string,
    fullName: string,
    language: AppLanguage,
    mode: AppMode
  ) => Promise<AuthTokensResponse>;
  applyTokenResponse: (tokens: AuthTokensResponse) => void;
  refresh: () => Promise<void>;
  logout: () => void;
  setTokens: (access: string, refresh: string) => void;
  setRole: (role: AccountRole | null) => void;
  setSessionVerified: (value: boolean) => void;
  setSessionBootstrapping: (value: boolean) => void;
  setHasHydrated: (value: boolean) => void;
}

const INVALID_TOKEN_SENTINELS = new Set(['null', 'undefined']);
const ACCESS_TOKEN_EXPIRY_SKEW_MS = 30_000;

function getLoggedOutState() {
  return {
    accessToken: null,
    refreshToken: null,
    role: null,
    isAuthenticated: false,
    sessionVerified: false,
    isSessionBootstrapping: false,
    isLoading: false,
  };
}

function sanitizeStoredToken(token?: string | null): string | null {
  if (typeof token !== 'string') {
    return null;
  }

  const trimmed = token.trim();
  if (!trimmed || INVALID_TOKEN_SENTINELS.has(trimmed.toLowerCase())) {
    return null;
  }

  return trimmed;
}

export function getSanitizedAccessToken(token?: string | null): string | null {
  return sanitizeStoredToken(token);
}

type AuthSessionSnapshot = Pick<
  AuthState,
  'accessToken' | 'hasHydrated' | 'isAuthenticated' | 'sessionVerified'
>;

export function hasAuthenticatedSession(snapshot: AuthSessionSnapshot): boolean {
  const accessToken = sanitizeStoredToken(snapshot.accessToken);

  return (
    snapshot.hasHydrated &&
    snapshot.isAuthenticated &&
    snapshot.sessionVerified &&
    Boolean(accessToken)
  );
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const payloadSegment = token.split('.')[1];
  if (!payloadSegment) {
    return null;
  }

  try {
    const normalized = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(decoded);

    return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isExpiredAccessToken(token: string): boolean {
  const payload = decodeJwtPayload(token);
  const rawExpiration = payload?.exp;
  const expiresAtMs =
    typeof rawExpiration === 'number'
      ? rawExpiration * 1000
      : typeof rawExpiration === 'string'
        ? Number(rawExpiration) * 1000
        : NaN;

  if (!Number.isFinite(expiresAtMs)) {
    return true;
  }

  return expiresAtMs <= Date.now() + ACCESS_TOKEN_EXPIRY_SKEW_MS;
}

function normalizeStoredTokens(
  state?: Pick<AuthState, 'accessToken' | 'refreshToken'> | null
): {
  accessToken: string | null;
  refreshToken: string | null;
} {
  return {
    accessToken: sanitizeStoredToken(state?.accessToken),
    refreshToken: sanitizeStoredToken(state?.refreshToken),
  };
}

function hasRefreshToken(
  state?: Pick<AuthState, 'accessToken' | 'refreshToken'> | null
): boolean {
  return Boolean(normalizeStoredTokens(state).refreshToken);
}

function hasValidStoredAccessToken(
  state?: Pick<AuthState, 'accessToken' | 'refreshToken'> | null
): boolean {
  const { accessToken, refreshToken } = normalizeStoredTokens(state);
  if (!accessToken || !refreshToken) {
    return false;
  }

  return !isExpiredAccessToken(accessToken);
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      accessToken: null,
      refreshToken: null,
      role: null,
      isAuthenticated: false,
      sessionVerified: false,
      isSessionBootstrapping: false,
      isLoading: false,
      hasHydrated: false,

      login: async (email, password) => {
        set({ isLoading: true });
        try {
          const data = await api.post<AuthTokensResponse>('/auth/login', { email, password });
          const { accessToken, refreshToken } = validateTokens(data);
          set({
            accessToken,
            refreshToken,
            role: normalizeAccountRole(data.role ?? data.mode),
            isAuthenticated: true,
            sessionVerified: false,
            isLoading: false,
          });
          return data;
        } catch (error) {
          set(getLoggedOutState());
          throw error;
        }
      },

      register: async (email, password, fullName, language, mode) => {
        set({ isLoading: true });
        try {
          const data = await api.post<AuthTokensResponse>('/auth/register', {
            email,
            password,
            full_name: fullName,
            language,
            mode,
          });
          const { accessToken, refreshToken } = validateTokens(data);
          set({
            accessToken,
            refreshToken,
            role: normalizeAccountRole(data.role ?? data.mode),
            isAuthenticated: true,
            sessionVerified: false,
            isLoading: false,
          });
          return data;
        } catch (error) {
          set(getLoggedOutState());
          throw error;
        }
      },

      applyTokenResponse: (data) => {
        const { accessToken, refreshToken } = validateTokens(data);
        set({
          accessToken,
          refreshToken,
          role: normalizeAccountRole(data.role ?? data.mode),
          isAuthenticated: true,
          sessionVerified: false,
          isLoading: false,
        });
      },

      refresh: async () => {
        const { refreshToken: storedRefreshToken, sessionVerified } = get();
        const refreshToken = sanitizeStoredToken(storedRefreshToken);
        if (!refreshToken) {
          throw new Error('No refresh token');
        }

        try {
          const data = await api.post<AuthTokensResponse>('/auth/refresh', {
            refresh_token: refreshToken,
          });
          const { accessToken, refreshToken: nextRefreshToken } = validateTokens(data);
          set({
            accessToken,
            refreshToken: nextRefreshToken,
            role: normalizeAccountRole(data.role ?? data.mode) ?? get().role,
            isAuthenticated: true,
            sessionVerified,
          });
        } catch {
          set(getLoggedOutState());
          throw new Error('Session expired');
        }
      },

      logout: () => {
        set((state) =>
          state.accessToken === null &&
          state.refreshToken === null &&
          state.role === null &&
          !state.isAuthenticated &&
          !state.sessionVerified &&
          !state.isSessionBootstrapping &&
          !state.isLoading
            ? state
            : getLoggedOutState()
        );
      },

      setTokens: (access, refresh) => {
        const accessToken = sanitizeStoredToken(access);
        const refreshToken = sanitizeStoredToken(refresh);

        if (!accessToken || !refreshToken || isExpiredAccessToken(accessToken)) {
          get().logout();
          return;
        }

        set((state) =>
          state.accessToken === accessToken &&
          state.refreshToken === refreshToken &&
          state.isAuthenticated &&
          !state.sessionVerified
            ? state
            : {
                accessToken,
                refreshToken,
                isAuthenticated: true,
                sessionVerified: false,
              }
        );
      },

      setRole: (role) => {
        if (get().role !== role) {
          set({ role });
        }
      },

      setSessionVerified: (value) => {
        if (get().sessionVerified !== value) {
          set({ sessionVerified: value });
        }
      },

      setSessionBootstrapping: (value) => {
        if (get().isSessionBootstrapping !== value) {
          set({ isSessionBootstrapping: value });
        }
      },

      setHasHydrated: (value) => {
        if (get().hasHydrated !== value) {
          set({ hasHydrated: value });
        }
      },
    }),
    {
      name: 'visioguard-auth',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        role: state.role,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) {
          return;
        }

        const { accessToken, refreshToken } = normalizeStoredTokens(state);
        if (!hasRefreshToken(state) || !refreshToken) {
          state.logout();
          state.setHasHydrated(true);
          return;
        }

        if (hasValidStoredAccessToken(state) && accessToken) {
          if (
            state.accessToken !== accessToken ||
            state.refreshToken !== refreshToken ||
            !state.isAuthenticated
          ) {
            state.setTokens(accessToken, refreshToken);
          }

          state.setHasHydrated(true);
          return;
        }

        void state
          .refresh()
          .catch(() => {
            state.logout();
          })
          .finally(() => {
            state.setHasHydrated(true);
          });
      },
    }
  )
);

function validateTokens(data: AuthTokensResponse): {
  accessToken: string;
  refreshToken: string;
} {
  const accessToken = sanitizeStoredToken(data?.access_token);
  const refreshToken = sanitizeStoredToken(data?.refresh_token);

  if (!accessToken || !refreshToken || isExpiredAccessToken(accessToken)) {
    throw new Error('Authentication failed: missing token');
  }

  return {
    accessToken,
    refreshToken,
  };
}
