export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_CODE_PLACEHOLDER = '000000';

const RAW_PAIRING_CODE_REGEX = /^\d{6}$/;
const ALLOWED_PAIRING_CODE_CHARACTER_REGEX = /\d/g;

export function sanitizePairingCodeInput(value: string): string {
  return (value.match(ALLOWED_PAIRING_CODE_CHARACTER_REGEX) ?? [])
    .join('')
    .slice(0, PAIRING_CODE_LENGTH);
}

export function normalizePairingCode(value?: string | null): string | null {
  const normalized = sanitizePairingCodeInput(value ?? '');
  return RAW_PAIRING_CODE_REGEX.test(normalized) ? normalized : null;
}

export function formatPairingCode(value?: string | null): string {
  return sanitizePairingCodeInput(value ?? '');
}

export function spellPairingCode(value?: string | null): string {
  const normalized = normalizePairingCode(value);
  return normalized ? normalized.split('').join(' ') : '';
}
