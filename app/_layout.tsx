import { AppRuntimeBootstrap } from '@/components/AppRuntimeBootstrap';
import { EmergencyCallProvider } from '@/components/EmergencyCallProvider';
import { GlobalEmergencyOverlay } from '@/components/GlobalEmergencyOverlay';
import { NavigationGuard } from '@/components/NavigationGuard';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { LanguageProvider, useLanguage } from '@/i18n/LanguageContext';
import { stopAllPageAudio } from '@/services/pageAudio';
import { hasAuthenticatedSession, useAuthStore } from '@/stores/authStore';
import { Stack, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import 'react-native-reanimated';

const SCREEN_TITLE_KEYS: Record<string, string> = {
  '/blind/history': 'home.recentActivity',
  '/blind/settings': 'settings.title',
  '/malvoyant/home': 'home.title',
  '/malvoyant/history': 'home.recentActivity',
  '/malvoyant/settings': 'settings.title',
  '/assistant/home': 'dashboard.title',
  '/assistant/history': 'dashboard.history',
  '/assistant/settings': 'assistantSettings.settings',
  '/pairing': 'pairing.title',
  '/pairing/index': 'pairing.title',
  '/pairing/code-display': 'pairing.title',
  '/assist/session': 'assist.title',
  '/voice-assistant': 'home.speakToVisioGuard',
  '/settings': 'settings.title',
  '/settings/index': 'settings.title',
  '/settings/privacy': 'settings.privacy',
  '/settings/permissions': 'settings.permissions',
};

function buildBlindHomeAnnouncement(language: string): string {
  switch (language) {
    case 'ar':
      return 'الصفحة الرئيسية. اضغط مطولاً على الميكروفون وقل الأمر المطلوب. انقر ثلاث مرات للطوارئ.';
    case 'en':
      return 'Home. Hold the microphone and say your command. Tap three times anywhere for an emergency call with your linked assistant.';
    default:
      return 'Accueil. Maintenez le microphone et dites votre commande. Appuyez trois fois n importe ou pour lancer un appel d urgence avec l assistant lie.';
  }
}

function buildNavigationAnnouncement(language: string): string {
  switch (language) {
    case 'ar':
      return 'الملاحة. اضغط مطولاً على الميكروفون وقل وجهتك.';
    case 'en':
      return 'Navigation. Hold the microphone and say your destination.';
    default:
      return 'Navigation. Maintenez le microphone et dites votre destination.';
  }
}

function buildVoiceAssistantAnnouncement(language: string): string {
  switch (language) {
    case 'ar':
      return 'المساعد الصوتي. اضغط مطولاً على الميكروفون ثم ارفع إصبعك لإرسال سؤالك.';
    case 'en':
      return 'Voice assistant. Hold the microphone, then release to send your question.';
    default:
      return 'Assistant vocal. Maintenez le microphone puis relachez pour envoyer votre question.';
  }
}

function resolveScreenAnnouncement(routeKey: string, language: string): string | null {
  switch (routeKey) {
    case '/blind/home':
      return buildBlindHomeAnnouncement(language);
    case '/navigation/route':
      return buildNavigationAnnouncement(language);
    case '/voice-assistant':
      return buildVoiceAssistantAnnouncement(language);
    case '/camera/framing':
    case '/camera/ocr':
    case '/camera/scene':
    case '/camera/expiry':
    case '/camera/hazard':
      return null;
    default:
      return SCREEN_TITLE_KEYS[routeKey] ?? null;
  }
}
function ScreenTitleAnnouncer() {
  const segments = useSegments();
  const { currentLang, speak } = useLanguage();
  const routeKey = segments.length > 0 ? `/${segments.join('/')}` : '/';
  const hasMountedRef = useRef(false);

  useLayoutEffect(() => {
    let cancelled = false;
    const announcement = resolveScreenAnnouncement(routeKey, currentLang);
    const isInitialMount = !hasMountedRef.current;
    hasMountedRef.current = true;

    if (!(isInitialMount && routeKey === '/' && !announcement)) {
      void stopAllPageAudio({ awaitHandlers: false });
    }

    if (!announcement) {
      return () => {
        cancelled = true;
      };
    }

    if (!cancelled) {
      void speak(announcement, { lang: currentLang });
    }

    return () => {
      cancelled = true;
    };
  }, [currentLang, routeKey, speak]);

  return null;
}

function AuthenticatedRuntimeServices() {
  const authHydrated = useAuthStore((state) => state.hasHydrated);
  const accessToken = useAuthStore((state) => state.accessToken);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionVerified = useAuthStore((state) => state.sessionVerified);
  const sessionReady = hasAuthenticatedSession({
    accessToken,
    hasHydrated: authHydrated,
    isAuthenticated,
    sessionVerified,
  });

  return sessionReady ? <AppRuntimeBootstrap /> : null;
}

function RootNavigator() {
  const { currentLang, isRTL } = useLanguage();
  const colorScheme = useColorScheme() ?? 'dark';
  const isDarkTheme = colorScheme === 'dark';

  return (
    <GestureHandlerRootView
      key={currentLang}
      style={{ flex: 1, direction: isRTL ? 'rtl' : 'ltr' }}
    >
      <StatusBar style={isDarkTheme ? 'light' : 'dark'} />
      <NavigationGuard />
      <EmergencyCallProvider>
        <AuthenticatedRuntimeServices />
        <ScreenTitleAnnouncer />
        <GlobalEmergencyOverlay>
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: isDarkTheme ? '#0A0A1A' : '#F5F8FC' },
              animation: isRTL ? 'slide_from_left' : 'slide_from_right',
            }}
          >
            <Stack.Screen name="index" />
            <Stack.Screen name="preauth/language" />
            <Stack.Screen name="preauth/mode" />
            <Stack.Screen name="onboarding/language" />
            <Stack.Screen name="onboarding/mode" />
            <Stack.Screen name="auth/pairing-display" />
            <Stack.Screen name="auth/permissions" />
            <Stack.Screen name="auth/forgot-password" />
            <Stack.Screen name="blind" options={{ headerShown: false }} />
            <Stack.Screen name="malvoyant" options={{ headerShown: false }} />
            <Stack.Screen name="assistant" options={{ headerShown: false }} />
            <Stack.Screen name="camera/framing" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="camera/ocr" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="camera/scene" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="camera/expiry" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="camera/hazard" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="navigation/route" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="voice-assistant" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="pairing/index" />
            <Stack.Screen name="pairing/code-display" />
            <Stack.Screen name="assist/session" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="settings/index" />
            <Stack.Screen name="settings/privacy" />
            <Stack.Screen name="settings/permissions" />
          </Stack>
        </GlobalEmergencyOverlay>
      </EmergencyCallProvider>
    </GestureHandlerRootView>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LanguageProvider>
        <RootNavigator />
      </LanguageProvider>
    </SafeAreaProvider>
  );
}
