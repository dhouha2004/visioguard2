export type VoiceCommandDescriptor<TCommand> = {
  command: TCommand;
  phrases: readonly string[];
};

export type VoiceCommandMatch<TCommand> = {
  command: TCommand;
  normalizedTranscript: string;
  phrase: string;
  score: number;
};

const TOKEN_ALIASES: Record<string, string> = {
  analyser: 'analyse',
  analyzes: 'analyze',
  analyzing: 'analyze',
  description: 'describe',
  decrire: 'decris',
  decrit: 'decris',
  describe: 'decris',
  describes: 'decris',
  assistance: 'assistant',
  dates: 'date',
  dlc: 'date',
  dlu: 'date',
  emergencys: 'emergency',
  exp: 'date',
  expiration: 'date',
  expirations: 'date',
  expire: 'date',
  expired: 'date',
  expiry: 'date',
  gbs: 'gps',
  historique: 'history',
  nav: 'navigate',
  navagation: 'navigate',
  navegacion: 'navigate',
  navegation: 'navigate',
  navigation: 'navigate',
  navigasion: 'navigate',
  navigassion: 'navigate',
  naviguation: 'navigate',
  navigue: 'navigate',
  navigues: 'navigate',
  navigateur: 'navigate',
  naviger: 'navigate',
  naviguer: 'navigate',
  guidage: 'navigate',
  chemin: 'navigate',
  objet: 'object',
  objets: 'object',
  ocr: 'text',
  peremption: 'date',
  perime: 'date',
  perimee: 'date',
  perimer: 'date',
  perimes: 'date',
  parametre: 'settings',
  parametres: 'settings',
  reglage: 'settings',
  reglages: 'settings',
  route: 'navigate',
  routes: 'navigate',
  setting: 'settings',
  textes: 'text',
  texte: 'text',
  texts: 'text',
  trajet: 'navigate',
  txt: 'text',
  urgence: 'emergency',
  urgent: 'emergency',
  verif: 'check',
  verife: 'check',
  verifi: 'check',
  verifie: 'check',
  verifier: 'check',
  verifiez: 'check',
  verifies: 'check',
  verify: 'check',
};
const MATCH_SCORE_EPSILON = 0.0001;

const IGNORED_TOKENS = new Set([
  'a',
  'an',
  'd',
  'de',
  'des',
  'du',
  'l',
  'la',
  'le',
  'les',
  'stp',
  'svp',
  'the',
  'to',
]);

function containsWholePhrase(source: string, target: string): boolean {
  return (
    source === target ||
    source.startsWith(`${target} `) ||
    source.endsWith(` ${target}`) ||
    source.includes(` ${target} `)
  );
}

function tokenize(value: string): string[] {
  return value.split(' ').filter(Boolean);
}

function mergeLetterTokens(tokens: string[]): string[] {
  const mergedTokens: string[] = [];
  let currentAcronym = '';

  for (const token of tokens) {
    if (/^[a-z]$/i.test(token)) {
      currentAcronym += token;
      continue;
    }

    if (currentAcronym) {
      mergedTokens.push(currentAcronym);
      currentAcronym = '';
    }

    mergedTokens.push(token);
  }

  if (currentAcronym) {
    mergedTokens.push(currentAcronym);
  }

  return mergedTokens;
}

function collapseRepeatedTokens(tokens: string[]): string[] {
  const collapsedTokens: string[] = [];

  for (const token of tokens) {
    if (!token || collapsedTokens[collapsedTokens.length - 1] === token) {
      continue;
    }

    collapsedTokens.push(token);
  }

  return collapsedTokens;
}

function normalizeToken(value: string): string {
  if (!value) {
    return value;
  }

  const collapsed = value.replace(/(.)\1{2,}/g, '$1$1');
  const directAlias = TOKEN_ALIASES[collapsed];
  if (directAlias) {
    return directAlias;
  }

  if (collapsed.length > 4 && collapsed.endsWith('s') && collapsed !== 'gps' && !collapsed.endsWith('ss')) {
    const singular = collapsed.slice(0, -1);
    return TOKEN_ALIASES[singular] ?? singular;
  }

  return collapsed;
}

function buildTranscriptCandidates(transcript: string, maxWindowSize: number): string[] {
  const tokens = tokenize(transcript);
  if (tokens.length === 0) {
    return [];
  }

  const safeWindowSize = Math.max(1, maxWindowSize);
  const candidates = new Set<string>([transcript]);

  for (let start = 0; start < tokens.length; start += 1) {
    const remainingTokens = tokens.length - start;
    const upperBound = Math.min(remainingTokens, safeWindowSize);

    for (let size = 1; size <= upperBound; size += 1) {
      candidates.add(tokens.slice(start, start + size).join(' '));
    }
  }

  return Array.from(candidates);
}

function levenshteinDistance(left: string, right: string): number {
  if (!left) {
    return right.length;
  }

  if (!right) {
    return left.length;
  }

  const row = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0];
    row[0] = i;

    for (let j = 1; j <= right.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (left[i - 1] === right[j - 1] ? 0 : 1)
      );
      previous = current;
    }
  }

  return row[right.length];
}

function getSharedPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;

  while (index < limit && left[index] === right[index]) {
    index += 1;
  }

  return index;
}

function getSingleTokenApproximateScore(left: string, right: string): number {
  if (!left || !right) {
    return 0;
  }

  const maxLength = Math.max(left.length, right.length);
  const minLength = Math.min(left.length, right.length);
  const sharedPrefixLength = getSharedPrefixLength(left, right);

  if (minLength >= 3 && (left.startsWith(right) || right.startsWith(left))) {
    return 0.9 + Math.min(0.06, (minLength / maxLength) * 0.06);
  }

  const editDistance = levenshteinDistance(left, right);
  if (maxLength <= 6 && editDistance <= 1 && sharedPrefixLength >= 2) {
    return 0.88 + Math.min(0.05, (sharedPrefixLength / maxLength) * 0.05);
  }

  if (maxLength <= 10 && editDistance <= 2 && sharedPrefixLength >= 3) {
    return 0.8 + Math.min(0.08, (sharedPrefixLength / maxLength) * 0.08);
  }

  return 0;
}

export function normalizeSpokenPhrase(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) {
    return '';
  }

  return collapseRepeatedTokens(
    mergeLetterTokens(tokenize(normalized))
      .map((token) => normalizeToken(token))
      .filter((token) => token && !IGNORED_TOKENS.has(token))
  )
    .join(' ');
}

export function scoreVoiceCommandPhrase(
  transcript: string,
  candidatePhrase: string
): number {
  if (!transcript || !candidatePhrase) {
    return 0;
  }

  if (transcript === candidatePhrase) {
    return 1;
  }

  const transcriptTokens = tokenize(transcript);
  const phraseTokens = tokenize(candidatePhrase);

  if (transcriptTokens.length === 1 && phraseTokens.length === 1) {
    const approximateSingleTokenScore = getSingleTokenApproximateScore(
      transcriptTokens[0],
      phraseTokens[0]
    );

    if (approximateSingleTokenScore > 0) {
      return approximateSingleTokenScore;
    }
  }

  const transcriptTokenSet = new Set(transcriptTokens);
  const sharedTokenCount = phraseTokens.filter((token) => transcriptTokenSet.has(token)).length;
  const phraseCoverage = sharedTokenCount / Math.max(phraseTokens.length, 1);
  const transcriptCoverage = sharedTokenCount / Math.max(transcriptTokens.length, 1);

  if (containsWholePhrase(transcript, candidatePhrase)) {
    return 0.92 + Math.min(0.08, phraseCoverage * 0.08);
  }

  if (transcriptTokens.length >= 2 && containsWholePhrase(candidatePhrase, transcript)) {
    return 0.84 + Math.min(0.08, transcriptCoverage * 0.08);
  }

  const editDistance = levenshteinDistance(transcript, candidatePhrase);
  const maxLength = Math.max(transcript.length, candidatePhrase.length, 1);
  const editScore = 1 - editDistance / maxLength;
  const tokenScore = phraseCoverage * 0.8 + transcriptCoverage * 0.12;

  return Math.max(tokenScore, editScore * 0.82);
}

export function findBestVoiceCommandMatch<TCommand>(
  transcript: string,
  descriptors: readonly VoiceCommandDescriptor<TCommand>[]
): VoiceCommandMatch<TCommand> | null {
  const normalizedTranscript = normalizeSpokenPhrase(transcript);
  if (!normalizedTranscript) {
    return null;
  }

  let bestMatch: VoiceCommandMatch<TCommand> | null = null;

  for (const descriptor of descriptors) {
    const dedupedPhrases = Array.from(
      new Set(
        descriptor.phrases
          .map((phrase) => normalizeSpokenPhrase(phrase))
          .filter(Boolean)
      )
    );

    for (const phrase of dedupedPhrases) {
      const phraseTokenCount = tokenize(phrase).length;
      const candidateWindows = buildTranscriptCandidates(normalizedTranscript, phraseTokenCount + 3);

      for (const candidateTranscript of candidateWindows) {
        const score = scoreVoiceCommandPhrase(candidateTranscript, phrase);
        const nextMatch: VoiceCommandMatch<TCommand> = {
          command: descriptor.command,
          normalizedTranscript: candidateTranscript,
          phrase,
          score,
        };

        if (
          !bestMatch ||
          score > bestMatch.score + MATCH_SCORE_EPSILON ||
          (Math.abs(score - bestMatch.score) <= MATCH_SCORE_EPSILON &&
            (tokenize(nextMatch.phrase).length > tokenize(bestMatch.phrase).length ||
              (tokenize(nextMatch.phrase).length === tokenize(bestMatch.phrase).length &&
                (tokenize(nextMatch.normalizedTranscript).length >
                  tokenize(bestMatch.normalizedTranscript).length ||
                  (tokenize(nextMatch.normalizedTranscript).length ===
                    tokenize(bestMatch.normalizedTranscript).length &&
                    nextMatch.phrase.length > bestMatch.phrase.length)))))
        ) {
          bestMatch = nextMatch;
        }
      }
    }
  }

  return bestMatch;
}
