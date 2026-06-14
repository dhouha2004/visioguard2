import { useSettingsStore } from '@/stores/settingsStore';
import { Redirect } from 'expo-router';

export default function PairingDisplayScreen() {
  const mode = useSettingsStore((state) => state.settings.mode);

  return <Redirect href={mode === 'assistant' ? '/assistant/home' : '/pairing/code-display'} />;
}
