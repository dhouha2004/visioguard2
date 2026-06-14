import { useSettingsStore } from '@/stores/settingsStore';

export function useColorScheme() {
  const hasHydrated = useSettingsStore((state) => state.hasHydrated);
  const colorTheme = useSettingsStore((state) => state.settings.color_theme);

  if (!hasHydrated) {
    return 'dark';
  }

  return colorTheme;
}
