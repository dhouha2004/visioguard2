import { api } from '@/services/apiClient';
import { getSanitizedAccessToken, useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { UserProfileResponse } from '@/types/auth';
import { finalizeAuthenticatedProfile, resetClientSession } from '@/utils/authSession';
import { getProtectedRedirect } from '@/utils/appRoutes';
import { useRouter, useSegments } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

const SESSION_VERIFY_TIMEOUT_MS = 30000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(message));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

export function NavigationGuard() {
  const router = useRouter();
  const segments = useSegments();

  const accessToken = useAuthStore((state) => state.accessToken);
  const role = useAuthStore((state) => state.role);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const isSessionBootstrapping = useAuthStore((state) => state.isSessionBootstrapping);
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const setRole = useAuthStore((state) => state.setRole);
  const setSessionVerified = useAuthStore((state) => state.setSessionVerified);

  const preferredAuthScreen = useSettingsStore((state) => state.preferredAuthScreen);
  const languageSelectionComplete = useSettingsStore(
    (state) => state.languageSelectionComplete
  );
  const languageConfirmedThisSession = useSettingsStore(
    (state) => state.languageConfirmedThisSession
  );
  const setLanguageConfirmedThisSession = useSettingsStore(
    (state) => state.setLanguageConfirmedThisSession
  );
  const registrationDraft = useSettingsStore((state) => state.registrationDraft);
  const mode = useSettingsStore((state) => state.settings.mode);
  const settingsHydrated = useSettingsStore((state) => state.hasHydrated);

  const currentRoute = segments.length > 0 ? `/${segments.join('/')}` : '/';
  const [entryFlowReady, setEntryFlowReady] = useState(false);
  const normalizedAccessToken = getSanitizedAccessToken(accessToken);
  const previousAuthenticatedRef = useRef(isAuthenticated);

  useEffect(() => {
    if (!authHydrated || !settingsHydrated) {
      return;
    }

    if (previousAuthenticatedRef.current !== isAuthenticated) {
      if (!isAuthenticated) {
        setLanguageConfirmedThisSession(false);
      }
    }

    previousAuthenticatedRef.current = isAuthenticated;
  }, [
    authHydrated,
    isAuthenticated,
    setLanguageConfirmedThisSession,
    settingsHydrated,
  ]);

  useEffect(() => {
    if (!settingsHydrated || !authHydrated) {
      return;
    }

    let isMounted = true;
    let cancelled = false;

    const verifySession = async () => {
      setEntryFlowReady(false);

      if (!isAuthenticated) {
        setSessionVerified(false);
        if (isMounted) {
          setEntryFlowReady(true);
        }
        return;
      }

      if (!normalizedAccessToken) {
        resetClientSession();
        setRole(null);
        setSessionVerified(false);
        if (isMounted) {
          setEntryFlowReady(true);
        }
        return;
      }

      if (isSessionBootstrapping) {
        return;
      }

      if (role && sessionVerified) {
        if (isMounted) {
          setEntryFlowReady(true);
        }
        return;
      }

      try {
        const user = await withTimeout(
          api.get<UserProfileResponse>('/users/me'),
          SESSION_VERIFY_TIMEOUT_MS,
          'Session verification timed out'
        );
        if (cancelled) {
          return;
        }

        await finalizeAuthenticatedProfile(user, mode);
        if (cancelled) {
          return;
        }

        const verifiedRole = useAuthStore.getState().role;

        if (!verifiedRole) {
          throw new Error('Profile role unavailable');
        }
      } catch (error) {
        if (cancelled) {
          return;
        }

        console.warn('[navigation-guard] Session verification failed', error);
        resetClientSession();
        setRole(null);
        setSessionVerified(false);
      } finally {
        if (!cancelled && isMounted) {
          setEntryFlowReady(true);
        }
      }
    };

    void verifySession();

    return () => {
      cancelled = true;
      isMounted = false;
    };
  }, [
    authHydrated,
    isAuthenticated,
    mode,
    normalizedAccessToken,
    role,
    sessionVerified,
    isSessionBootstrapping,
    setRole,
    setSessionVerified,
    settingsHydrated,
  ]);

  useEffect(() => {
    if (!entryFlowReady || !authHydrated || !settingsHydrated) {
      return;
    }

    const redirect = getProtectedRedirect(segments, {
      isAuthenticated,
      role,
      preferredAuthScreen,
      languageSelectionComplete,
      languageConfirmedThisSession,
      registrationModeSelected: Boolean(registrationDraft.mode),
      mode,
    });

    if (redirect && redirect !== currentRoute) {
      router.replace(redirect as any);
    }
  }, [
    authHydrated,
    currentRoute,
    entryFlowReady,
    isAuthenticated,
    languageConfirmedThisSession,
    languageSelectionComplete,
    mode,
    preferredAuthScreen,
    registrationDraft.mode,
    role,
    router,
    segments,
    settingsHydrated,
  ]);

  return null;
}
