import { api } from '@/services/apiClient';
import { speak } from '@/services/accessibility';
import type { AppLanguage } from '@/stores/settingsStore';
import { normalizePairingCode, spellPairingCode } from '@/utils/pairingCode';

export type PairingCodeResult = {
  code: string;
  expiresAt?: string | null;
  status?: string;
  assistantName?: string | null;
};

type PairingCodeResponse = {
  pairing_code?: string | null;
  invite_code?: string | null;
  expires_at?: string | null;
};

export async function getOrCreatePairingCode(): Promise<PairingCodeResult> {
  const response = await api.post<PairingCodeResponse>('/pairing/invite', {});
  const code = normalizePairingCode(response.pairing_code ?? response.invite_code);
  if (code) {
    return {
      code,
      expiresAt: response.expires_at ?? null,
    };
  }

  throw new Error('Pairing code unavailable');
}

export function speakPairingCode(code: string, language: AppLanguage): Promise<void> {
  return speak('pairing.uniqueCodeAnnouncement', language, {
    code: spellPairingCode(code),
  });
}
