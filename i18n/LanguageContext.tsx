import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  getLanguageLocale,
  isRtlLanguage,
  loadSavedLanguage,
  setLanguage as persistLanguageChoice,
} from '@/i18n';
import { primeSpeechEngine, speak as speakTranslation } from '@/services/accessibility';
import { useSettingsStore } from '@/stores/settingsStore';

import {
  isSupportedLanguage,
  translate,
  type LanguageCode,
  type TranslationOptions,
} from './translations';

type SpeakOptions = TranslationOptions & {
  lang?: LanguageCode;
};

type LanguageContextValue = {
  currentLang: LanguageCode;
  isRTL: boolean;
  locale: string;
  setLanguage: (language: LanguageCode) => Promise<void>;
  t: (key: string, options?: TranslationOptions) => string;
  speak: (textKey: string, options?: SpeakOptions) => Promise<void>;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);
let startupAnnouncementPlayed = false;

type LanguageProviderProps = {
  children: ReactNode;
};

export function LanguageProvider({ children }: LanguageProviderProps) {
  const storeLanguage = useSettingsStore((state) => state.settings.language);
  const settingsHydrated = useSettingsStore((state) => state.hasHydrated);
  const languageSelectionComplete = useSettingsStore((state) => state.languageSelectionComplete);
  const setLanguageSelectionComplete = useSettingsStore(
    (state) => state.setLanguageSelectionComplete
  );
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const [currentLang, setCurrentLang] = useState<LanguageCode>(
    isSupportedLanguage(storeLanguage) ? storeLanguage : 'fr'
  );
  const didBootstrap = useRef(false);
  const savedLanguageRef = useRef<LanguageCode | null>(null);
  const didApplySavedLanguageAfterHydration = useRef(false);

  useLayoutEffect(() => {
    void primeSpeechEngine(currentLang);

    if (startupAnnouncementPlayed) {
      return;
    }

    startupAnnouncementPlayed = true;
    void speakTranslation('onboarding.welcome', currentLang);
  }, [currentLang]);

  const setLanguage = useCallback(
    async (language: LanguageCode) => {
      if (!isSupportedLanguage(language)) {
        return;
      }

      setCurrentLang(language);
      updateSettings({ language });
      setLanguageSelectionComplete(true);
      await persistLanguageChoice(language);
    },
    [setLanguageSelectionComplete, updateSettings]
  );

  useEffect(() => {
    if (didBootstrap.current) {
      return;
    }

    didBootstrap.current = true;
    let isMounted = true;

    const bootstrapLanguage = async () => {
      const savedLanguage = await loadSavedLanguage();

      if (isMounted && savedLanguage) {
        savedLanguageRef.current = savedLanguage;
        setCurrentLang(savedLanguage);
        updateSettings({ language: savedLanguage });
        setLanguageSelectionComplete(true);
      }
    };

    void bootstrapLanguage();

    return () => {
      isMounted = false;
    };
  }, [setLanguageSelectionComplete, updateSettings]);

  useEffect(() => {
    if (!settingsHydrated) {
      return;
    }

    const savedLanguage = savedLanguageRef.current;
    if (savedLanguage && !didApplySavedLanguageAfterHydration.current) {
      didApplySavedLanguageAfterHydration.current = true;
      setCurrentLang(savedLanguage);
      updateSettings({ language: savedLanguage });
      setLanguageSelectionComplete(true);
      void persistLanguageChoice(savedLanguage);
      return;
    }

    if (isSupportedLanguage(storeLanguage) && storeLanguage !== currentLang) {
      setCurrentLang(storeLanguage);
      if (languageSelectionComplete) {
        void persistLanguageChoice(storeLanguage);
      }
    }
  }, [
    currentLang,
    languageSelectionComplete,
    setLanguageSelectionComplete,
    settingsHydrated,
    storeLanguage,
    updateSettings,
  ]);

  const t = useCallback(
    (key: string, options?: TranslationOptions) => translate(key, currentLang, options),
    [currentLang]
  );

  const speak = useCallback(
    async (textKey: string, options?: SpeakOptions) => {
      const language = options?.lang ?? currentLang;
      try {
        await speakTranslation(textKey, language, options);
      } catch (error) {
        console.warn('[language] Speech playback failed', {
          error,
          language,
          textKey,
        });
      }
    },
    [currentLang]
  );

  const value = useMemo<LanguageContextValue>(
    () => ({
      currentLang,
      isRTL: isRtlLanguage(currentLang),
      locale: getLanguageLocale(currentLang),
      setLanguage,
      t,
      speak,
    }),
    [currentLang, setLanguage, speak, t]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const context = useContext(LanguageContext);

  if (!context) {
    throw new Error('useLanguage must be used inside LanguageProvider');
  }

  return context;
}

export function useTranslation(): Pick<LanguageContextValue, 't'> {
  const { t } = useLanguage();
  return { t };
}
