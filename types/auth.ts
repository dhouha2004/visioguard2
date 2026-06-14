import type { AppLanguage, AppMode, UserSettings } from '@/stores/settingsStore';

export interface AuthTokensResponse {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  role?: string | null;
  language?: AppLanguage | null;
  mode?: AppMode | null;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ForgotPasswordResponse {
  accepted: boolean;
  detail: string;
  retry_after_seconds: number;
}

export interface VerifyPasswordResetCodeRequest {
  email: string;
  code: string;
}

export interface VerifyPasswordResetCodeResponse {
  valid: boolean;
  detail: string;
  reset_token: string;
}

export interface ResetPasswordRequest {
  reset_token: string;
  password: string;
}

export interface ResetPasswordResponse {
  reset: boolean;
  detail: string;
}

export interface UserProfileResponse {
  id: string;
  email: string;
  full_name: string;
  avatar_url?: string | null;
  role: string;
  language: AppLanguage;
  is_active: boolean;
  created_at: string;
  pairing_code?: string | null;
  pairing_code_expires_at?: string | null;
  connection_status?: 'pending' | 'active' | string | null;
  assistant_id?: string | null;
  assistant_name?: string | null;
  settings: UserSettings | null;
  permission_status?: {
    camera_status: 'granted' | 'denied' | 'undetermined';
    microphone_status: 'granted' | 'denied' | 'undetermined';
    location_status: 'granted' | 'denied' | 'undetermined';
    updated_at: string;
  } | null;
}

export interface RegisterPayload {
  email: string;
  password: string;
  full_name: string;
  language: AppLanguage;
  mode: AppMode;
}

export type SocialProvider = 'google' | 'apple';
