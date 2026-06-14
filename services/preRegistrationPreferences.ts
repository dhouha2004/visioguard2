import { setLanguage } from '@/i18n';
import type { AppLanguage, AppMode } from '@/stores/settingsStore';
import { useSettingsStore } from '@/stores/settingsStore';

const SUPPORTED_LANGUAGES = new Set<AppLanguage>(['fr', 'en', 'ar']);
const SUPPORTED_MODES = new Set<AppMode>(['blind', 'low_vision', 'assistant']);

export type PreRegistrationPreferences = {
  languageSelected: boolean;
  language: AppLanguage | null;
  mode: AppMode | null;
};

export function getPreRegistrationPreferences(): PreRegistrationPreferences {
  const { languageSelectionComplete, registrationDraft, settings } = useSettingsStore.getState();
  return {
    languageSelected: languageSelectionComplete,
    language: languageSelectionComplete ? settings.language : null,
    mode: registrationDraft.mode,
  };
}

export function hasCompletedPreRegistration(
  preferences: PreRegistrationPreferences = getPreRegistrationPreferences()
): boolean {
  return preferences.languageSelected && Boolean(preferences.mode);
}

export function getNextPreRegistrationRoute(
  preferences: PreRegistrationPreferences = getPreRegistrationPreferences()
): '/preauth/language' | '/preauth/mode' | '/preauth/register' {
  if (!preferences.languageSelected) {
    return '/preauth/language';
  }

  if (!preferences.mode) {
    return '/preauth/mode';
  }

  return '/preauth/register';
}

export async function savePreRegistrationLanguage(language: AppLanguage): Promise<void> {
  if (!SUPPORTED_LANGUAGES.has(language)) {
    throw new Error('Unsupported language');
  }

  const settingsStore = useSettingsStore.getState();
  settingsStore.setLanguageSelectionComplete(true);
  settingsStore.setLanguageConfirmedThisSession(true);
  settingsStore.setRegistrationDraftLanguage(language);
  settingsStore.setRegistrationDraftMode(null);
  settingsStore.updateSettings({ language });
  await setLanguage(language);
}

export async function savePreRegistrationMode(mode: AppMode): Promise<void> {
  if (!SUPPORTED_MODES.has(mode)) {
    throw new Error('Unsupported mode');
  }

  const settingsStore = useSettingsStore.getState();
  settingsStore.setRegistrationDraftMode(mode);
  settingsStore.updateSettings({ mode });
}

export async function loadPreRegistrationPreferences(): Promise<PreRegistrationPreferences> {
  return getPreRegistrationPreferences();
}

export async function clearPreRegistrationPreferences(): Promise<void> {
  useSettingsStore.getState().clearRegistrationDraft();
}
