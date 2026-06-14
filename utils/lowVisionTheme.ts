export type LowVisionPalette = {
  background: string;
  overlay: string;
  surface: string;
  surfaceRaised: string;
  card: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  primary: string;
  success: string;
  warning: string;
  info: string;
  danger: string;
  history: string;
};

type LowVisionThemeMode = 'dark' | 'light';

export function getLowVisionVisualScale(fontScale: number): number {
  if (!Number.isFinite(fontScale)) {
    return 1.18;
  }

  return Math.max(1.18, Math.min(fontScale, 1.8));
}

export function withAlpha(hexColor: string, alpha: string): string {
  if (/^#[0-9a-f]{6}$/i.test(hexColor)) {
    return `${hexColor}${alpha}`;
  }

  return hexColor;
}

export function getLowVisionPalette(
  highContrast: boolean,
  themeMode: LowVisionThemeMode = 'dark'
): LowVisionPalette {
  if (themeMode === 'light') {
    if (highContrast) {
      return {
        background: '#F4F8FC',
        overlay: 'rgba(244, 248, 252, 0.96)',
        surface: '#FFFFFF',
        surfaceRaised: '#F1F7FD',
        card: '#E8F0F8',
        border: '#58728C',
        borderStrong: '#17324D',
        textPrimary: '#081A2B',
        textSecondary: '#17324D',
        textMuted: '#39516A',
        primary: '#0F4F8C',
        success: '#0F766E',
        warning: '#915B00',
        info: '#1D4ED8',
        danger: '#B42318',
        history: '#315B8C',
      };
    }

    return {
      background: '#F5F8FC',
      overlay: 'rgba(245, 248, 252, 0.92)',
      surface: '#FFFFFF',
      surfaceRaised: '#F7FAFE',
      card: '#ECF3F9',
      border: '#C4D3E2',
      borderStrong: '#8CA4BB',
      textPrimary: '#102033',
      textSecondary: '#3A5067',
      textMuted: '#627689',
      primary: '#1E5C92',
      success: '#0F766E',
      warning: '#8A5A00',
      info: '#2563EB',
      danger: '#C24141',
      history: '#446A98',
    };
  }

  if (highContrast) {
    return {
      background: '#020B16',
      overlay: 'rgba(2, 8, 18, 0.94)',
      surface: '#07192C',
      surfaceRaised: '#0B2239',
      card: '#0E2944',
      border: '#7FA6D1',
      borderStrong: '#FFFFFF',
      textPrimary: '#FFFFFF',
      textSecondary: '#F4F8FF',
      textMuted: '#D9E6F5',
      primary: '#E3F0FF',
      success: '#A8E2FF',
      warning: '#F7FBFF',
      info: '#BEDAFF',
      danger: '#FF8B96',
      history: '#D9EAFF',
    };
  }

  return {
    background: '#061323',
    overlay: 'rgba(4, 12, 25, 0.84)',
    surface: '#0C2138',
    surfaceRaised: '#102A46',
    card: '#143251',
    border: '#2E567C',
    borderStrong: '#5F89B2',
    textPrimary: '#FFFFFF',
    textSecondary: '#E8F1FA',
    textMuted: '#C0D2E6',
    primary: '#D3E8FF',
    success: '#8FD8FF',
    warning: '#EEF7FF',
    info: '#A7CBFF',
    danger: '#FF7F8A',
    history: '#C9DDFF',
  };
}
