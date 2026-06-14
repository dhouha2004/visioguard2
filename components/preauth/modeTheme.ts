import type { AppMode } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';

export type PreAuthModeTheme = {
  accent: string;
  background: string;
  panel: string;
  border: string;
  text: string;
  mutedText: string;
  inputBackground: string;
  inputTextSize: number;
  labelTextSize: number;
  titleTextSize: number;
  buttonHeight: number;
};

export function getPreAuthModeTheme(mode: AppMode): PreAuthModeTheme {
  const compactButtonHeight = STANDARD_BUTTON_HEIGHT - 8;
  const palette = {
    accent: '#0F3D91',
    background: '#06152F',
    panel: '#0D2347',
    border: '#2A5699',
    text: '#FFFFFF',
    mutedText: '#D9E6FA',
    inputBackground: '#081A36',
  } as const;

  switch (mode) {
    case 'assistant':
      return {
        ...palette,
        inputTextSize: 17,
        labelTextSize: 14,
        titleTextSize: 28,
        buttonHeight: compactButtonHeight,
      };
    case 'low_vision':
      return {
        ...palette,
        inputTextSize: 19,
        labelTextSize: 15,
        titleTextSize: 30,
        buttonHeight: compactButtonHeight,
      };
    case 'blind':
    default:
      return {
        ...palette,
        inputTextSize: 18,
        labelTextSize: 15,
        titleTextSize: 30,
        buttonHeight: compactButtonHeight,
      };
  }
}
