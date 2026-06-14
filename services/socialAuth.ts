import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import { api, getApiBaseUrl } from '@/services/apiClient';
import type { AppLanguage, AppMode } from '@/stores/settingsStore';
import type { AuthTokensResponse, SocialProvider } from '@/types/auth';

WebBrowser.maybeCompleteAuthSession();

type GoogleSignInModule = typeof import('@react-native-google-signin/google-signin');

type GoogleRuntimeConfig = {
  webClientId: string | null;
  iosClientId: string | null;
  iosUrlScheme: string | null;
};

function getSingleParam(
  value: string | string[] | null | undefined,
  fallback = ''
): string {
  if (Array.isArray(value)) {
    return String(value[0] ?? fallback);
  }

  return typeof value === 'string' ? value : fallback;
}

export type SocialProviderAvailability = Record<SocialProvider, boolean>;

type SocialProviderStatusResponse = {
  providers?: Partial<Record<SocialProvider, { enabled?: boolean }>>;
};

type ConstantsWithSocialConfig = typeof Constants & {
  expoConfig?: {
    extra?: {
      googleSignIn?: Partial<Record<keyof GoogleRuntimeConfig, string | null | undefined>>;
    };
  };
  manifest2?: {
    extra?: {
      googleSignIn?: Partial<Record<keyof GoogleRuntimeConfig, string | null | undefined>>;
    };
  };
};

const DEFAULT_SOCIAL_PROVIDER_AVAILABILITY: SocialProviderAvailability = {
  google: true,
  apple: true,
};

let configuredGoogleConfigSignature: string | null = null;
let googleSignInModulePromise: Promise<GoogleSignInModule> | null = null;

function getOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmedValue = value.trim();
  return trimmedValue || null;
}

function getGoogleRuntimeConfig(): GoogleRuntimeConfig {
  const constants = Constants as ConstantsWithSocialConfig;
  const configExtra = constants.expoConfig?.extra?.googleSignIn;
  const manifestExtra = constants.manifest2?.extra?.googleSignIn;

  return {
    webClientId:
      getOptionalString(process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID) ??
      getOptionalString(configExtra?.webClientId) ??
      getOptionalString(manifestExtra?.webClientId),
    iosClientId:
      getOptionalString(process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID) ??
      getOptionalString(configExtra?.iosClientId) ??
      getOptionalString(manifestExtra?.iosClientId),
    iosUrlScheme:
      getOptionalString(process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME) ??
      getOptionalString(configExtra?.iosUrlScheme) ??
      getOptionalString(manifestExtra?.iosUrlScheme),
  };
}

function getGoogleConfigErrorMessage(config: GoogleRuntimeConfig): string | null {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    return 'Google sign-in is only available on iOS and Android.';
  }

  if (!config.webClientId) {
    return 'Google sign-in is not configured in this app build.';
  }

  if (Platform.OS === 'ios' && !config.iosClientId) {
    return 'Google sign-in is missing the iOS client ID in this app build.';
  }

  if (Platform.OS === 'ios' && !config.iosUrlScheme) {
    return 'Google sign-in is missing the iOS URL scheme in this app build.';
  }

  return null;
}

async function loadGoogleSignInModule(): Promise<GoogleSignInModule> {
  if (!googleSignInModulePromise) {
    googleSignInModulePromise = import('@react-native-google-signin/google-signin').catch(
      (error) => {
        googleSignInModulePromise = null;
        throw error;
      }
    );
  }

  return googleSignInModulePromise;
}

async function ensureGoogleSignInConfigured(): Promise<GoogleSignInModule> {
  const config = getGoogleRuntimeConfig();
  const configErrorMessage = getGoogleConfigErrorMessage(config);

  if (configErrorMessage) {
    throw new Error(configErrorMessage);
  }

  const nextConfigSignature = JSON.stringify(config);
  if (configuredGoogleConfigSignature === nextConfigSignature) {
    return loadGoogleSignInModule();
  }

  const googleSignInModule = await loadGoogleSignInModule();
  googleSignInModule.GoogleSignin.configure({
    webClientId: config.webClientId ?? undefined,
    iosClientId: config.iosClientId ?? undefined,
  });
  configuredGoogleConfigSignature = nextConfigSignature;
  return googleSignInModule;
}

function normalizeSocialProviderAvailability(
  payload: SocialProviderStatusResponse | null | undefined
): SocialProviderAvailability {
  return {
    google:
      payload?.providers?.google?.enabled ??
      DEFAULT_SOCIAL_PROVIDER_AVAILABILITY.google,
    apple:
      payload?.providers?.apple?.enabled ??
      DEFAULT_SOCIAL_PROVIDER_AVAILABILITY.apple,
  };
}

export async function getSocialProviderAvailability(): Promise<SocialProviderAvailability> {
  try {
    const payload = await api.get<SocialProviderStatusResponse>('/auth/oauth/providers');
    return normalizeSocialProviderAvailability(payload);
  } catch {
    return DEFAULT_SOCIAL_PROVIDER_AVAILABILITY;
  }
}

async function authenticateWithBrowserProvider(
  provider: Exclude<SocialProvider, 'google'>,
  options: {
    language: AppLanguage;
    mode: AppMode;
  }
): Promise<AuthTokensResponse> {
  const redirectUri = 'visioguard://auth/callback';
  const startUrl =
    `${getApiBaseUrl()}/auth/oauth/${provider}/start?` +
    `app_redirect=${encodeURIComponent(redirectUri)}` +
    `&language=${encodeURIComponent(options.language)}` +
    `&mode=${encodeURIComponent(options.mode)}`;

  const result = await WebBrowser.openAuthSessionAsync(startUrl, redirectUri);
  if (result.type !== 'success' || !result.url) {
    throw new Error('Authentication was cancelled before completion.');
  }

  const parsed = Linking.parse(result.url);
  const accessToken = getSingleParam(parsed.queryParams?.access_token);
  const refreshToken = getSingleParam(parsed.queryParams?.refresh_token);
  const errorMessage = getSingleParam(parsed.queryParams?.error);

  if (errorMessage) {
    throw new Error(errorMessage);
  }

  if (!accessToken || !refreshToken) {
    throw new Error('Authentication did not return a valid session.');
  }

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'bearer',
    role: getSingleParam(parsed.queryParams?.role) || undefined,
    language: (getSingleParam(parsed.queryParams?.language) || undefined) as
      | AppLanguage
      | undefined,
    mode: (getSingleParam(parsed.queryParams?.mode) || undefined) as AppMode | undefined,
  };
}

function normalizeGoogleSignInError(
  error: unknown,
  googleSignInModule: GoogleSignInModule | null = null
): Error {
  if (googleSignInModule?.isErrorWithCode(error)) {
    if (error.code === googleSignInModule.statusCodes.SIGN_IN_CANCELLED) {
      return new Error('Google sign-in was cancelled.');
    }

    if (error.code === googleSignInModule.statusCodes.IN_PROGRESS) {
      return new Error('Google sign-in is already in progress.');
    }

    if (error.code === googleSignInModule.statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
      return new Error('Google Play Services is not available on this device.');
    }
  }

  if (error instanceof Error) {
    if (
      /RNGoogleSignin/i.test(error.message) ||
      /TurboModuleRegistry\.getEnforcing/i.test(error.message) ||
      /could not be found/i.test(error.message)
    ) {
      return new Error(
        'Google sign-in is not available in this app build. Use another sign-in method or rebuild the app with Google sign-in support.'
      );
    }

    if (/missing support for the following url schemes/i.test(error.message)) {
      return new Error(
        'Google sign-in is missing the iOS URL scheme. Rebuild the app after setting EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME.'
      );
    }

    if (/developer_error/i.test(error.message)) {
      return new Error(
        'Google sign-in is misconfigured. Check the Google client IDs and native package identifiers.'
      );
    }

    return error;
  }

  return new Error('Unable to sign in with Google right now.');
}

async function authenticateWithGoogleProvider(options: {
  language: AppLanguage;
  mode: AppMode;
}): Promise<AuthTokensResponse> {
  let googleSignInModule: GoogleSignInModule | null = null;

  try {
    googleSignInModule = await ensureGoogleSignInConfigured();
    const { GoogleSignin } = googleSignInModule;

    if (Platform.OS === 'android') {
      await GoogleSignin.hasPlayServices({
        showPlayServicesUpdateDialog: true,
      });
    }

    if (GoogleSignin.hasPreviousSignIn()) {
      await GoogleSignin.signOut().catch(() => null);
    }

    const signInResult = await GoogleSignin.signIn();
    if (signInResult.type !== 'success') {
      throw new Error('Google sign-in was cancelled.');
    }

    let idToken = signInResult.data.idToken;
    if (!idToken) {
      const tokens = await GoogleSignin.getTokens().catch(() => null);
      idToken = tokens?.idToken ?? null;
    }

    if (!idToken) {
      throw new Error('Google sign-in did not return a valid identity token.');
    }

    return await api.post<AuthTokensResponse>('/auth/oauth/google/native', {
      id_token: idToken,
      full_name: signInResult.data.user.name ?? undefined,
      photo_url: signInResult.data.user.photo ?? undefined,
      language: options.language,
      mode: options.mode,
    });
  } catch (error) {
    throw normalizeGoogleSignInError(error, googleSignInModule);
  }
}

export async function authenticateWithSocialProvider(
  provider: SocialProvider,
  options: {
    language: AppLanguage;
    mode: AppMode;
  }
): Promise<AuthTokensResponse> {
  if (provider === 'google') {
    return authenticateWithGoogleProvider(options);
  }

  return authenticateWithBrowserProvider(provider, options);
}
