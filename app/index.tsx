import { Redirect } from 'expo-router';
import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { useTranslation } from '@/i18n/LanguageContext';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { resolveEntryRoute } from '@/utils/appRoutes';

export default function Index() {
  const { t } = useTranslation();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const role = useAuthStore((state) => state.role);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const languageSelectionComplete = useSettingsStore((state) => state.languageSelectionComplete);
  const languageConfirmedThisSession = useSettingsStore(
    (state) => state.languageConfirmedThisSession
  );
  const preferredAuthScreen = useSettingsStore((state) => state.preferredAuthScreen);
  const registrationDraft = useSettingsStore((state) => state.registrationDraft);
  const mode = useSettingsStore((state) => state.settings.mode);
  const settingsHydrated = useSettingsStore((state) => state.hasHydrated);

  useEffect(() => {
    const hydrationFallback = setTimeout(() => {
      const authStore = useAuthStore.getState();
      const settingsStore = useSettingsStore.getState();

      if (!authStore.hasHydrated) {
        authStore.setHasHydrated(true);
      }
      if (!settingsStore.hasHydrated) {
        settingsStore.setHasHydrated(true);
      }
    }, 1500);

    return () => clearTimeout(hydrationFallback);
  }, []);

  if (
    !authHydrated ||
    !settingsHydrated ||
    (isAuthenticated && (!role || !sessionVerified))
  ) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: '#0A0A1A',
        }}
        accessibilityLabel={t('accessibility.loadingApplication')}
        accessibilityRole="progressbar"
      >
        <ActivityIndicator size="large" color="#0066FF" />
      </View>
    );
  }

  const href = resolveEntryRoute({
    isAuthenticated,
    role,
    preferredAuthScreen,
    languageSelectionComplete,
    languageConfirmedThisSession,
    registrationModeSelected: Boolean(registrationDraft.mode),
    mode,
  });

  return <Redirect href={href as any} />;
}
