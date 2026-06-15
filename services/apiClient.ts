import Constants from 'expo-constants';
import { NativeModules, Platform } from 'react-native';

const API_PORT = '8000';
const RAW_EXPO_PUBLIC_API_URL = process.env.EXPO_PUBLIC_API_URL;

type ApiBaseUrlSource =
  | 'env'
  | 'expo-config-extra'
  | 'expo-dev-host'
  | 'android-emulator'
  | 'loopback-fallback'
  | 'production-default';

type RequestInitFactory = () => RequestInit;

export type ApiBaseUrlDiagnostics = {
  source: ApiBaseUrlSource;
  baseUrl: string;
  candidateBaseUrls: string[];
  configuredApiUrl: string | null;
  expoDevHost: string | null;
  platform: typeof Platform.OS;
  isDev: boolean;
};

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function unwrapUrlLikeValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return trimmed;
  }

  const markdownLinkMatch = trimmed.match(/^\[[^\]]*]\((.+)\)$/);
  if (markdownLinkMatch?.[1]) {
    return markdownLinkMatch[1].trim();
  }

  const angleWrappedMatch = trimmed.match(/^<(.+)>$/);
  if (angleWrappedMatch?.[1]) {
    return angleWrappedMatch[1].trim();
  }

  return trimmed;
}

export function sanitizeApiUrlValue(value?: string | null): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = unwrapUrlLikeValue(value);
  if (!normalized) {
    return null;
  }

  return trimTrailingSlash(normalized);
}

function dedupeBaseUrls(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const sanitizedValue = sanitizeApiUrlValue(value);
    if (!sanitizedValue || seen.has(sanitizedValue)) {
      continue;
    }

    seen.add(sanitizedValue);
    result.push(sanitizedValue);
  }

  return result;
}

function getConfiguredApiUrl(): string | null {
  const configuredApiUrl = sanitizeApiUrlValue(RAW_EXPO_PUBLIC_API_URL);

  if (!configuredApiUrl || configuredApiUrl.toLowerCase() === 'auto') {
    return null;
  }

  return configuredApiUrl;
}

function getConfigExtraApiUrls(): string[] {
  const constants = Constants as typeof Constants & {
    expoConfig?: {
      extra?: {
        localApiUrl?: string | null;
        localApiUrls?: readonly string[] | null;
      };
    };
    manifest2?: {
      extra?: {
        localApiUrl?: string | null;
        localApiUrls?: readonly string[] | null;
      };
    };
  };

  const expoConfigApiUrls = Array.isArray(constants.expoConfig?.extra?.localApiUrls)
    ? constants.expoConfig.extra.localApiUrls
    : [];
  const manifestApiUrls = Array.isArray(constants.manifest2?.extra?.localApiUrls)
    ? constants.manifest2.extra.localApiUrls
    : [];

  return dedupeBaseUrls([
    ...expoConfigApiUrls,
    ...manifestApiUrls,
    constants.expoConfig?.extra?.localApiUrl,
    constants.manifest2?.extra?.localApiUrl,
  ]);
}

function extractHostname(value?: string | null): string | null {
  if (!value) {
    return null;
  }

  const candidate = unwrapUrlLikeValue(value);
  if (!candidate) {
    return null;
  }

  try {
    const url = new URL(candidate.includes('://') ? candidate : `http://${candidate}`);
    return url.hostname.replace(/^\[(.*)\]$/, '$1');
  } catch {
    const authority = candidate
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .split(/[/?#]/)[0]
      .split('@')
      .pop();

    if (!authority) {
      return null;
    }

    const ipv6Match = authority.match(/^\[([^\]]+)\]/);
    return ipv6Match ? ipv6Match[1] : authority.split(':')[0] || null;
  }
}

function formatHostname(hostname: string): string {
  return hostname.includes(':') ? `[${hostname}]` : hostname;
}

function createHostApiUrl(hostname: string): string {
  return `http://${formatHostname(hostname)}:${API_PORT}`;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function getNativeScriptUrl(): string | null {
  const sourceCode = NativeModules.SourceCode as { scriptURL?: string } | undefined;
  return typeof sourceCode?.scriptURL === 'string' ? sourceCode.scriptURL : null;
}

function getExpoDevHost(): string | null {
  const constants = Constants as typeof Constants & {
    manifest?: { debuggerHost?: string; hostUri?: string };
    manifest2?: { extra?: { expoClient?: { hostUri?: string } } };
    expoGoConfig?: { debuggerHost?: string };
    experienceUrl?: string;
  };

  const hostCandidates = [
    Constants.expoConfig?.hostUri,
    constants.manifest?.hostUri,
    constants.manifest?.debuggerHost,
    constants.manifest2?.extra?.expoClient?.hostUri,
    constants.expoGoConfig?.debuggerHost,
    constants.experienceUrl,
    Constants.linkingUri,
    getNativeScriptUrl(),
  ];

  for (const candidate of hostCandidates) {
    const hostname = extractHostname(candidate);
    if (hostname) {
      return hostname;
    }
  }

  return null;
}

function getDevApiDiagnostics(): ApiBaseUrlDiagnostics {
  const expoDevHost = getExpoDevHost();
  const resolvedExpoHost =
    expoDevHost && Platform.OS === 'android' && isLoopbackHostname(expoDevHost)
      ? '10.0.2.2'
      : expoDevHost;
  const expoDevBaseUrl = resolvedExpoHost ? createHostApiUrl(resolvedExpoHost) : null;
  const configExtraApiUrls = getConfigExtraApiUrls();
  const fallbackBaseUrls =
    Platform.OS === 'android'
      ? [`http://10.0.2.2:${API_PORT}`, `http://127.0.0.1:${API_PORT}`]
      : [`http://127.0.0.1:${API_PORT}`];
  const candidateBaseUrls = dedupeBaseUrls([
    expoDevBaseUrl,
    ...configExtraApiUrls,
    ...fallbackBaseUrls,
  ]);

  let source: ApiBaseUrlSource =
    Platform.OS === 'android' ? 'android-emulator' : 'loopback-fallback';
  if (expoDevBaseUrl) {
    source = 'expo-dev-host';
  } else if (configExtraApiUrls.length > 0) {
    source = 'expo-config-extra';
  }

  return {
    source,
    baseUrl: candidateBaseUrls[0] ?? fallbackBaseUrls[0],
    candidateBaseUrls,
    configuredApiUrl: null,
    expoDevHost,
    platform: Platform.OS,
    isDev: __DEV__,
  };
}

function resolveConfiguredApiUrlDiagnostics(configuredApiUrl: string): ApiBaseUrlDiagnostics {
  const devDiagnostics = __DEV__ ? getDevApiDiagnostics() : null;
  const candidateBaseUrls = dedupeBaseUrls([
    configuredApiUrl,
    ...(devDiagnostics?.candidateBaseUrls ?? []),
  ]);

  return {
    source: 'env',
    baseUrl: candidateBaseUrls[0] ?? configuredApiUrl,
    candidateBaseUrls: candidateBaseUrls.length ? candidateBaseUrls : [configuredApiUrl],
    configuredApiUrl,
    expoDevHost: devDiagnostics?.expoDevHost ?? null,
    platform: Platform.OS,
    isDev: __DEV__,
  };
}

function resolveApiBaseUrl(): ApiBaseUrlDiagnostics {
  const configuredApiUrl = getConfiguredApiUrl();
  if (configuredApiUrl) {
    return resolveConfiguredApiUrlDiagnostics(configuredApiUrl);
  }

  if (__DEV__) {
    return getDevApiDiagnostics();
  }

  return {
    source: 'production-default',
    baseUrl: 'https://api.visioguard.app',
    candidateBaseUrls: ['https://api.visioguard.app'],
    configuredApiUrl: null,
    expoDevHost: null,
    platform: Platform.OS,
    isDev: __DEV__,
  };
}

export const API_BASE_URL_DIAGNOSTICS = resolveApiBaseUrl();
export const API_BASE_URL = API_BASE_URL_DIAGNOSTICS.baseUrl;
let activeApiBaseUrl = API_BASE_URL_DIAGNOSTICS.baseUrl;

export function getApiBaseUrl(): string {
  return activeApiBaseUrl;
}

export function getApiBaseUrlCandidates(): readonly string[] {
  return dedupeBaseUrls([activeApiBaseUrl, ...API_BASE_URL_DIAGNOSTICS.candidateBaseUrls]);
}

export function rememberApiBaseUrl(baseUrl: string): void {
  const sanitizedValue = sanitizeApiUrlValue(baseUrl);
  if (sanitizedValue) {
    activeApiBaseUrl = sanitizedValue;
  }
}

const AUTH_PUBLIC_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/forgot-password',
  '/auth/forgot-password/verify',
  '/auth/forgot-password/reset',
  '/auth/oauth/providers',
  '/auth/oauth/google/native',
]);
const SESSION_BOOTSTRAP_ALLOWED_PATHS = new Set(['/users/me']);

export class AuthenticationRequiredError extends Error {
  readonly status = 401;

  constructor(message = 'Not authenticated') {
    super(message);
    this.name = 'AuthenticationRequiredError';
  }
}

export function isAuthenticationRequiredError(
  error: unknown
): error is AuthenticationRequiredError {
  return error instanceof AuthenticationRequiredError;
}

export class ApiRequestError extends Error {
  readonly body: unknown;
  readonly path: string;
  readonly status: number;

  constructor(path: string, status: number, body: unknown, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = 'ApiRequestError';
    this.path = path;
    this.status = status;
    this.body = body;
  }
}

export function isApiRequestError(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError;
}

function normalizeAuthToken(token?: string | null): string | null {
  if (typeof token !== 'string') {
    return null;
  }

  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }

  const lowerCased = trimmed.toLowerCase();
  return lowerCased === 'null' || lowerCased === 'undefined' ? null : trimmed;
}

function getAuthStore() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('../stores/authStore').useAuthStore;
}

function resetClientSessionForAuthFailure() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../utils/authSession').resetClientSession();
}

class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private getCandidateBaseUrls(): string[] {
    return dedupeBaseUrls([
      this.baseUrl,
      getApiBaseUrl(),
      ...API_BASE_URL_DIAGNOSTICS.candidateBaseUrls,
    ]);
  }

  private isRetriableNetworkError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    const message = error.message.toLowerCase();
    return (
      error.name === 'TypeError' ||
      message.includes('network request failed') ||
      message.includes('failed to fetch') ||
      message.includes('fetch failed') ||
      message.includes('load failed') ||
      message.includes('network error') ||
      message.includes('networkerror')
    );
  }

  private createConnectivityError(path: string, attemptedBaseUrls: readonly string[]): Error {
    const configuredUrl = API_BASE_URL_DIAGNOSTICS.configuredApiUrl ?? 'auto';
    return new Error(
      [
        `Unable to reach the backend for ${path}.`,
        `Tried: ${attemptedBaseUrls.join(', ')}.`,
        `Configured EXPO_PUBLIC_API_URL: ${configuredUrl}.`,
      ].join(' ')
    );
  }

  private requiresAuthentication(path: string): boolean {
    return !AUTH_PUBLIC_PATHS.has(path);
  }

  private getErrorDetail(data: unknown, status: number): string {
    if (data && typeof data === 'object' && 'detail' in data) {
      return String((data as { detail: unknown }).detail);
    }

    if (data && typeof data === 'object' && 'message' in data) {
      return String((data as { message: unknown }).message);
    }

    return `HTTP ${status}`;
  }

  private handleAuthenticationFailure(message = 'Not authenticated'): AuthenticationRequiredError {
    const authStore = getAuthStore().getState();
    const hadSession =
      Boolean(authStore.accessToken) ||
      Boolean(authStore.refreshToken) ||
      authStore.isAuthenticated;

    if (hadSession) {
      resetClientSessionForAuthFailure();
    } else {
      authStore.logout();
    }

    return new AuthenticationRequiredError(message);
  }

  private shouldBlockUnauthenticatedRequest(path: string): boolean {
    if (!this.requiresAuthentication(path)) {
      return false;
    }

    const authState = getAuthStore().getState();
    if (!authState.hasHydrated) {
      return false;
    }

    if (!authState.isAuthenticated || !normalizeAuthToken(authState.accessToken)) {
      return true;
    }

    if (
      !authState.sessionVerified &&
      !SESSION_BOOTSTRAP_ALLOWED_PATHS.has(path)
    ) {
      return true;
    }

    return false;
  }

  private getHeaders(isFormData = false): HeadersInit {
    const headers: Record<string, string> = {};
    if (!isFormData) {
      headers['Content-Type'] = 'application/json';
    }

    const token = normalizeAuthToken(getAuthStore().getState().accessToken);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return headers;
  }

  private buildRequestInit(init: RequestInit, isFormData: boolean): RequestInit {
    const headers = new Headers(init.headers ?? undefined);
    const authHeaders = this.getHeaders(isFormData) as Record<string, string>;

    for (const [key, value] of Object.entries(authHeaders)) {
      headers.set(key, value);
    }

    return {
      ...init,
      headers,
    };
  }

  private async parseBody(response: Response): Promise<any> {
    if (response.status === 204) {
      return null;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      return response.json();
    }

    const text = await response.text();
    return text ? { detail: text } : null;
  }

  private async handleResponse<TResponse = any>(
    path: string,
    response: Response
  ): Promise<TResponse> {
    if (response.status === 401) {
      const data = await this.parseBody(response);
      const detail = this.getErrorDetail(data, response.status);

      if (this.requiresAuthentication(path)) {
        throw this.handleAuthenticationFailure(detail);
      }

      throw new Error(detail);
    }

    const data = await this.parseBody(response);
    if (!response.ok) {
      throw new ApiRequestError(
        path,
        response.status,
        data,
        this.getErrorDetail(data, response.status)
      );
    }

    return data as TResponse;
  }

  private async request<TResponse = any>(
    path: string,
    init: RequestInit | RequestInitFactory,
    options?: {
      isFormData?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<TResponse> {
    const isFormData = options?.isFormData ?? false;

    if (this.shouldBlockUnauthenticatedRequest(path)) {
      throw this.handleAuthenticationFailure('Not authenticated');
    }

    const attemptedBaseUrls: string[] = [];
    let lastError: unknown;

    for (const candidateBaseUrl of this.getCandidateBaseUrls()) {
      attemptedBaseUrls.push(candidateBaseUrl);

      try {
        const requestInit = typeof init === 'function' ? init() : init;
        const response = await fetch(
          `${candidateBaseUrl}${path}`,
          this.buildRequestInit(
            options?.signal
              ? {
                  ...requestInit,
                  signal: options.signal,
                }
              : requestInit,
            isFormData
          )
        );
        this.baseUrl = candidateBaseUrl;
        rememberApiBaseUrl(candidateBaseUrl);
        return this.handleResponse<TResponse>(path, response);
      } catch (error) {
        lastError = error;

        if (!this.isRetriableNetworkError(error)) {
          throw error;
        }
      }
    }

    if (this.isRetriableNetworkError(lastError)) {
      throw this.createConnectivityError(path, attemptedBaseUrls);
    }

    throw lastError instanceof Error ? lastError : new Error('Request failed');
  }

  async post<TResponse = any>(path: string, body: unknown): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async postForm<TResponse = any>(
    path: string,
    fields: Record<string, string | number | boolean | null | undefined>,
    options?: {
      signal?: AbortSignal;
    }
  ): Promise<TResponse> {
    const buildFormData = () => {
      const formData = new FormData();

      for (const [key, value] of Object.entries(fields)) {
        if (value == null) {
          continue;
        }

        formData.append(key, String(value));
      }

      return formData;
    };

    return this.request<TResponse>(
      path,
      () => ({
        method: 'POST',
        body: buildFormData(),
      }),
      {
        isFormData: true,
        signal: options?.signal,
      }
    );
  }

  async get<TResponse = any>(path: string): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: 'GET',
    });
  }

  async patch<TResponse = any>(path: string, body: unknown): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  async delete<TResponse = any>(path: string): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: 'DELETE',
    });
  }

  async uploadFile<TResponse = any>(
    path: string,
    fileUri: string,
    fieldName: string,
    extras?: Record<string, string>,
    options?: {
      signal?: AbortSignal;
    }
  ): Promise<TResponse> {
    const filename = fileUri.split('/').pop() || 'file';
    const ext = filename.split('.').pop()?.toLowerCase();
    const mimeTypes: Record<string, string> = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      wav: 'audio/wav',
      m4a: 'audio/mp4',
      mp4: 'audio/mp4',
      mp3: 'audio/mpeg',
      aac: 'audio/aac',
      webm: 'audio/webm',
      ogg: 'audio/ogg',
      flac: 'audio/flac',
      caf: 'audio/x-caf',
    };

    const buildFormData = () => {
      const formData = new FormData();

      formData.append(
        fieldName,
        {
          uri: fileUri,
          name: filename,
          type: mimeTypes[ext || ''] || 'application/octet-stream',
        } as any
      );

      if (extras) {
        for (const [key, value] of Object.entries(extras)) {
          formData.append(key, value);
        }
      }

      return formData;
    };

    return this.request<TResponse>(
      path,
      () => ({
        method: 'POST',
        body: buildFormData(),
      }),
      {
        isFormData: true,
        signal: options?.signal,
      }
    );
  }
}

export const api = new ApiClient(API_BASE_URL);
