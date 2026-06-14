import type { LanguageCode } from '@/i18n';

const DEFAULT_LANGUAGE_HINT: LanguageCode = 'fr';

const SPEECH_LOCALE_BY_HINT: Record<string, string> = {
  ar: 'ar-SA',
  bg: 'bg-BG',
  bn: 'bn-IN',
  cs: 'cs-CZ',
  da: 'da-DK',
  de: 'de-DE',
  el: 'el-GR',
  en: 'en-US',
  es: 'es-ES',
  fa: 'fa-IR',
  fr: 'fr-FR',
  he: 'he-IL',
  hi: 'hi-IN',
  hu: 'hu-HU',
  id: 'id-ID',
  it: 'it-IT',
  ja: 'ja-JP',
  ko: 'ko-KR',
  nl: 'nl-NL',
  no: 'nb-NO',
  pl: 'pl-PL',
  pt: 'pt-PT',
  ro: 'ro-RO',
  ru: 'ru-RU',
  sv: 'sv-SE',
  ta: 'ta-IN',
  te: 'te-IN',
  th: 'th-TH',
  tr: 'tr-TR',
  uk: 'uk-UA',
  ur: 'ur-PK',
  vi: 'vi-VN',
  zh: 'zh-CN',
};

type LanguageRule = {
  hint: string;
  pattern: RegExp;
  score: number;
};

const LATIN_CHARACTER_RULES: readonly LanguageRule[] = [
  { hint: 'fr', pattern: /[àâçéèêëîïôœùûüÿ]/i, score: 4 },
  { hint: 'es', pattern: /[¿¡ñ]/i, score: 5 },
  { hint: 'pt', pattern: /[ãõ]/i, score: 5 },
  { hint: 'de', pattern: /[äöüß]/i, score: 5 },
  { hint: 'tr', pattern: /[çğıİöşü]/i, score: 5 },
  { hint: 'pl', pattern: /[ąćęłńóśźż]/i, score: 5 },
  { hint: 'ro', pattern: /[ăâîșşțţ]/i, score: 5 },
  { hint: 'hu', pattern: /[áéíóöőúüű]/i, score: 5 },
  { hint: 'cs', pattern: /[áčďéěíňóřšťúůýž]/i, score: 5 },
  { hint: 'vi', pattern: /[ăâêôơưđ]/i, score: 4 },
  { hint: 'it', pattern: /[àèéìòù]/i, score: 3 },
];

const LATIN_WORD_RULES: readonly LanguageRule[] = [
  { hint: 'fr', pattern: /\b(?:bonjour|merci|sortie|ingredients?|peremption|mode d emploi)\b/i, score: 3 },
  { hint: 'es', pattern: /\b(?:hola|gracias|salida|ingredientes?|caducidad|fecha)\b/i, score: 3 },
  { hint: 'pt', pattern: /\b(?:ola|obrigad[oa]s?|saida|ingredientes?|validade|nao)\b/i, score: 3 },
  { hint: 'de', pattern: /\b(?:hallo|danke|ausgang|zutaten|haltbar|gebrauchsanweisung)\b/i, score: 3 },
  { hint: 'it', pattern: /\b(?:ciao|grazie|uscita|ingredienti|scadenza)\b/i, score: 3 },
  { hint: 'nl', pattern: /\b(?:hallo|dank|uitgang|ingredienten|houdbaar)\b/i, score: 3 },
  { hint: 'tr', pattern: /\b(?:merhaba|tesekkur|cikis|icindekiler|son kullanma)\b/i, score: 3 },
  { hint: 'pl', pattern: /\b(?:dziekuje|wyjscie|skladniki|wazne)\b/i, score: 3 },
  { hint: 'cs', pattern: /\b(?:dekuji|vychod|slozeni|spotrebujte)\b/i, score: 3 },
  { hint: 'ro', pattern: /\b(?:multumesc|iesire|ingrediente|expira)\b/i, score: 3 },
  { hint: 'hu', pattern: /\b(?:koszonom|kijarat|osszetevok|lejar)\b/i, score: 3 },
  { hint: 'vi', pattern: /\b(?:xin chao|cam on|loi ra|thanh phan)\b/i, score: 3 },
  { hint: 'id', pattern: /\b(?:halo|terima kasih|keluar|bahan)\b/i, score: 3 },
  { hint: 'en', pattern: /\b(?:hello|thank you|exit|ingredients?|best before|use by)\b/i, score: 2 },
];

function normalizeLanguageHint(languageHint?: string | null): string {
  return (languageHint || '').trim().toLowerCase().replace(/_/g, '-');
}

function getFallbackLanguageHint(fallbackLanguage?: LanguageCode): string {
  return fallbackLanguage || DEFAULT_LANGUAGE_HINT;
}

function stripDiacritics(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae');
}

function addLanguageScore(scores: Map<string, number>, hint: string, score: number): void {
  scores.set(hint, (scores.get(hint) || 0) + score);
}

function detectArabicFamilyHint(text: string): string {
  if (/[پچژگک]/.test(text)) {
    return 'fa';
  }

  if (/[ٹڈڑںھہےی]/.test(text)) {
    return 'ur';
  }

  return 'ar';
}

function detectTextScriptHint(text: string): string | null {
  if (/[\u0600-\u06FF]/.test(text)) {
    return detectArabicFamilyHint(text);
  }

  if (/[\u0590-\u05FF]/.test(text)) {
    return 'he';
  }

  if (/[\u0400-\u04FF]/.test(text)) {
    return /[ЇїЄєҐґІі]/.test(text) ? 'uk' : 'ru';
  }

  if (/[\u0370-\u03FF]/.test(text)) {
    return 'el';
  }

  if (/[\u0900-\u097F]/.test(text)) {
    return 'hi';
  }

  if (/[\u0980-\u09FF]/.test(text)) {
    return 'bn';
  }

  if (/[\u0B80-\u0BFF]/.test(text)) {
    return 'ta';
  }

  if (/[\u0C00-\u0C7F]/.test(text)) {
    return 'te';
  }

  if (/[\u0C80-\u0CFF]/.test(text)) {
    return 'kn';
  }

  if (/[\u0E00-\u0E7F]/.test(text)) {
    return 'th';
  }

  if (/[\uAC00-\uD7AF]/.test(text)) {
    return 'ko';
  }

  if (/[\u3040-\u30FF]/.test(text)) {
    return 'ja';
  }

  if (/[\u4E00-\u9FFF]/.test(text)) {
    return 'zh';
  }

  return null;
}

function detectLatinTextLanguageHint(
  text: string,
  preferredLanguageHint?: string | null
): string | null {
  const scores = new Map<string, number>();

  for (const rule of LATIN_CHARACTER_RULES) {
    if (rule.pattern.test(text)) {
      addLanguageScore(scores, rule.hint, rule.score);
    }
  }

  const foldedText = stripDiacritics(text).toLowerCase();
  for (const rule of LATIN_WORD_RULES) {
    if (rule.pattern.test(foldedText)) {
      addLanguageScore(scores, rule.hint, rule.score);
    }
  }

  const normalizedPreferredHint = normalizeLanguageHint(preferredLanguageHint);
  if (normalizedPreferredHint && normalizedPreferredHint !== 'auto') {
    const baseHint = normalizedPreferredHint.split('-', 1)[0];
    addLanguageScore(scores, baseHint, 1);
  }

  let bestHint: string | null = null;
  let bestScore = 0;

  for (const [hint, score] of scores.entries()) {
    if (score > bestScore) {
      bestHint = hint;
      bestScore = score;
    }
  }

  return bestScore >= 2 ? bestHint : null;
}

export function resolveSpeechLocaleFromHint(
  languageHint?: string | null,
  fallbackLanguage?: LanguageCode
): string {
  const normalizedHint = normalizeLanguageHint(languageHint);
  if (!normalizedHint || normalizedHint === 'auto') {
    return SPEECH_LOCALE_BY_HINT[getFallbackLanguageHint(fallbackLanguage)] || 'fr-FR';
  }

  if (normalizedHint.includes('-')) {
    const [languagePart, regionPart] = normalizedHint.split('-', 2);
    return regionPart ? `${languagePart}-${regionPart.toUpperCase()}` : languagePart;
  }

  return (
    SPEECH_LOCALE_BY_HINT[normalizedHint] ||
    SPEECH_LOCALE_BY_HINT[getFallbackLanguageHint(fallbackLanguage)] ||
    'fr-FR'
  );
}

export function detectTextLanguageHint(
  text: string,
  preferredLanguageHint?: string | null,
  fallbackLanguage?: LanguageCode
): string {
  const trimmedText = text.trim();
  const normalizedPreferredHint = normalizeLanguageHint(preferredLanguageHint);
  const fallbackHint = getFallbackLanguageHint(fallbackLanguage);

  if (!trimmedText) {
    if (normalizedPreferredHint && normalizedPreferredHint !== 'auto') {
      return normalizedPreferredHint;
    }
    return fallbackHint;
  }

  const scriptHint = detectTextScriptHint(trimmedText);
  if (scriptHint) {
    return scriptHint;
  }

  const latinHint = detectLatinTextLanguageHint(trimmedText, normalizedPreferredHint);
  if (latinHint) {
    return latinHint;
  }

  if (/[A-Za-z]/.test(trimmedText)) {
    if (normalizedPreferredHint && normalizedPreferredHint !== 'auto') {
      return normalizedPreferredHint.split('-', 1)[0];
    }
    return 'en';
  }

  if (normalizedPreferredHint && normalizedPreferredHint !== 'auto') {
    return normalizedPreferredHint.split('-', 1)[0];
  }

  return fallbackHint;
}

export function resolveSpeechLocaleForText(
  text: string,
  preferredLanguageHint?: string | null,
  fallbackLanguage?: LanguageCode
): string {
  const detectedLanguageHint = detectTextLanguageHint(
    text,
    preferredLanguageHint,
    fallbackLanguage
  );
  return resolveSpeechLocaleFromHint(detectedLanguageHint, fallbackLanguage);
}
