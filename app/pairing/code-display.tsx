import { PairingCodeDisplay } from '@/components/PairingCodeDisplay';
import { useSettingsStore } from '@/stores/settingsStore';
import { getHomeRouteForMode } from '@/utils/appRoutes';
import { Redirect, router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function PairingCodeDisplayScreen() {
  const settings = useSettingsStore((state) => state.settings);
  const setPairingOnboardingComplete = useSettingsStore(
    (state) => state.setPairingOnboardingComplete
  );

  if (settings.mode === 'assistant') {
    return <Redirect href={getHomeRouteForMode(settings.mode)} />;
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#020817' }}>
      <PairingCodeDisplay
        mode={settings.mode}
        language={settings.language}
        onContinue={() => {
          setPairingOnboardingComplete(true);
          router.replace(getHomeRouteForMode(settings.mode) as any);
        }}
      />
    </SafeAreaView>
  );
}
