import { hapticFeedback } from '@/services/accessibility';
import { triggerEmergency } from '@/services/emergencyService';
import type { AppLanguage, AppMode } from '@/stores/settingsStore';
import { getSettingsRouteForMode } from '@/utils/appRoutes';
import { router } from 'expo-router';
import { useCallback } from 'react';

type UseHomeFeatureHandlersOptions = {
  historyRoute: string;
  language: AppLanguage;
  userProfile: AppMode;
};

export function useHomeFeatureHandlers({
  historyRoute,
  language,
  userProfile,
}: UseHomeFeatureHandlersOptions) {
  const triggerSos = useCallback(async (triggerSource: 'button' | 'voice' = 'button') => {
    try {
      await triggerEmergency({
        triggerSource,
        navigate: true,
      });
    } catch {
      // The shared emergency service already handles user-facing failures.
    }
  }, []);

  const openSettings = useCallback(async () => {
    await hapticFeedback('medium');
    router.push(getSettingsRouteForMode(userProfile) as any);
  }, [userProfile]);

  const openVoiceAssistant = useCallback(async () => {
    await hapticFeedback('medium');
    router.push('/voice-assistant');
  }, []);

  const openNavigation = useCallback(async () => {
    await hapticFeedback('medium');
    router.push('/navigation/route');
  }, []);

  const openReadText = useCallback(async () => {
    await hapticFeedback('medium');
    router.push(`/camera/ocr?captureOnAnyTap=false&language=${encodeURIComponent(language)}` as any);
  }, [language]);

  const openObjectAnalysis = useCallback(async () => {
    await hapticFeedback('medium');
    router.push(
      `/camera/ocr?mode=object_analysis&captureOnAnyTap=true&userProfile=${encodeURIComponent(userProfile)}&language=${encodeURIComponent(language)}` as any
    );
  }, [language, userProfile]);

  const openExpiryDetection = useCallback(async () => {
    await hapticFeedback('medium');
    router.push(
      `/camera/ocr?mode=expiry_check&captureOnAnyTap=false&language=${encodeURIComponent(language)}` as any
    );
  }, [language]);

  const openAssistantCall = useCallback(async () => {
    await hapticFeedback('medium');
    router.push('/assist/session?type=help');
  }, []);

  const openHistory = useCallback(async () => {
    await hapticFeedback('medium');
    router.push(historyRoute as any);
  }, [historyRoute]);

  return {
    openAssistantCall,
    openExpiryDetection,
    openHistory,
    openNavigation,
    openObjectAnalysis,
    openReadText,
    openSettings,
    openVoiceAssistant,
    triggerSos,
  };
}
