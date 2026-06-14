import { api } from '@/services/apiClient';

const GEMINI_API_VERSION = 'v1beta';
const GEMINI_FLASH_MODEL = 'gemini-2.5-flash';
const GEMINI_FLASH_LITE_MODEL = 'gemini-2.5-flash-lite';
const GEMINI_FLASH_LITE_LATEST_MODEL = 'gemini-flash-lite-latest';
const GEMINI_2_0_FLASH_LITE_MODEL = 'gemini-2.0-flash-lite';
const GEMINI_VISION_MODELS = [
  GEMINI_FLASH_MODEL,
  GEMINI_FLASH_LITE_MODEL,
  GEMINI_FLASH_LITE_LATEST_MODEL,
  GEMINI_2_0_FLASH_LITE_MODEL,
] as const;
const GEMINI_QUOTA_RETRY_DELAY_MS = 2000;
const GEMINI_UNAVAILABLE_RETRY_DELAY_MS = 1500;
const NO_TEXT_SENTINEL = 'NO_TEXT_DETECTED';
const FLASH_ENVIRONMENT_ANALYSIS_SYSTEM_PROMPT = [
  'You are a real-time mobility assistant for blind and low-vision users.',
  'Analyze the camera image for nearby objects, walkable space, obstacles, and immediate dangers.',
  'Prioritize hazards that affect safe movement such as stairs, drop-offs, vehicles, people blocking the path, construction zones, scaffolding, debris, fire, smoke, poles, cables, glass, and blocked paths.',
  'Only mention details that are clearly visible. Never invent unseen hazards.',
  'Return concise structured output that the app can speak immediately.',
].join('\n');

type GeminiModelName = (typeof GEMINI_VISION_MODELS)[number];

export type ObjectAnalysisUserProfile = 'blind' | 'low_vision';
export type ObjectAnalysisLanguage = 'ar' | 'en' | 'fr';

type GeminiCandidatePart = {
  text?: string;
};

type GeminiCandidate = {
  content?: {
    parts?: GeminiCandidatePart[];
  };
};

type GeminiErrorResponse = {
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
  candidates?: GeminiCandidate[];
};

type GeminiVisionContentResponse = {
  model: GeminiModelName;
  text: string;
};

type GeminiVisionRequestFailure = {
  error: VisionApiError;
  ok: false;
  status: number;
};

type GeminiVisionRequestResult =
  | {
      ok: true;
      response: GeminiVisionContentResponse;
    }
  | GeminiVisionRequestFailure;

export type VisionOcrResult = {
  model: string;
  noTextDetected: boolean;
  provider: 'gemini';
  text: string;
};

export type VisionObjectAnalysisResult = {
  description: string;
  model: string;
  provider: 'gemini';
};

export type VisionExpiryCheckResult = {
  model: string;
  provider: 'gemini';
  summary: string;
};

export type VisionUnifiedAnalysisResult = {
  model: string;
  provider: 'gemini';
  summary: string;
};

export type EnvironmentRiskLevel = 'none' | 'low' | 'medium' | 'high' | 'critical';
export type EnvironmentAnalysisMode = 'standard' | 'realtime';

export type VisionEnvironmentEntity = {
  distance: string;
  name: string;
  position: string;
};

export type VisionEnvironmentHazard = {
  position: string;
  reason: string;
  severity: EnvironmentRiskLevel;
  type: string;
};

export type VisionEnvironmentAnalysisResult = {
  hazards: VisionEnvironmentHazard[];
  model: string;
  objects: VisionEnvironmentEntity[];
  obstacles: VisionEnvironmentEntity[];
  provider: 'backend' | 'gemini';
  recommendedAction: string;
  riskLevel: EnvironmentRiskLevel;
  spokenAlert: string;
  summary: string;
};

function getEnvironmentUnavailableFallback(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return 'The scene is visible, but the detailed description is not available right now.';
    case 'fr':
      return "La scene est visible, mais la description detaillee n'est pas disponible pour le moment.";
    default:
      return 'The scene is visible, but the detailed description is not available right now.';
  }
}

export type VisionApiErrorCode =
  | 'missing_api_key'
  | 'invalid_api_key'
  | 'invalid_response'
  | 'quota_exceeded'
  | 'request_failed';

export class VisionApiError extends Error {
  readonly code: VisionApiErrorCode;

  constructor(code: VisionApiErrorCode, message: string) {
    super(message);
    this.name = 'VisionApiError';
    this.code = code;
  }
}

type ExtractTextOptions = {
  base64: string;
  mimeType: string;
  signal?: AbortSignal;
};

type AnalyzeObjectOptions = {
  language: ObjectAnalysisLanguage;
  mimeType?: string;
  signal?: AbortSignal;
  userProfile: ObjectAnalysisUserProfile;
};

type AnalyzeEverythingOptions = {
  language: ObjectAnalysisLanguage;
  mimeType?: string;
  signal?: AbortSignal;
  userProfile: ObjectAnalysisUserProfile;
};

type AnalyzeEnvironmentOptions = {
  analysisMode?: EnvironmentAnalysisMode;
  language: ObjectAnalysisLanguage;
  mimeType?: string;
  signal?: AbortSignal;
  userProfile: ObjectAnalysisUserProfile;
};

type AnalyzeEnvironmentCaptureOptions = AnalyzeEnvironmentOptions & {
  fileUri: string;
};

type GeminiGenerationConfig = {
  maxOutputTokens: number;
  temperature: number;
};

type GeminiVisionRequestOptions = {
  base64: string;
  generationConfig: GeminiGenerationConfig;
  mimeType: string;
  prompt: string;
  signal?: AbortSignal;
  systemInstruction?: string;
};

type CheckExpiryDateOptions = {
  mimeType?: string;
  signal?: AbortSignal;
};

type BackendEnvironmentAnalysisResponse = {
  confidence?: number;
  message?: string;
  ok: boolean;
  result?: {
    hazards?: Array<{
      position?: string;
      reason?: string;
      severity?: EnvironmentRiskLevel;
      type?: string;
    }>;
    objects?: Array<{
      distance?: string;
      name?: string;
      position?: string;
    }>;
    obstacles?: Array<{
      distance?: string;
      name?: string;
      position?: string;
    }>;
    recommended_action?: string;
    risk_level?: EnvironmentRiskLevel;
    spoken_alert?: string;
    summary?: string;
  };
};

function getExpiryReferenceDate(): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date());
}

function buildAnalyzeEverythingSystemPrompt(): string {
  return [
    `You are a high-speed assistant for the blind using Gemini 2.5 Flash. Today is ${getExpiryReferenceDate()}. Your task is to analyze the image and:`,
    '',
    'If there is an expiry date (EXP/PD), extract it and calculate the days remaining from today.',
    '',
    'If there is text, read it aloud.',
    '',
    'If the image shows an environment, describe the surroundings, the path, and any important nearby hazards or landmarks.',
    'Prioritize the expiration date calculation above all else if found. Be extremely precise with numbers.',
  ].join('\n');
}

function getConfiguredVisionApiKey(): string | null {
  const apiKey = process.env.EXPO_PUBLIC_VISION_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }

  if (apiKey === 'TON_API_KEY_GEMINI_ICI') {
    return null;
  }

  return apiKey;
}

export function isVisionApiConfigured(): boolean {
  return Boolean(getConfiguredVisionApiKey());
}

function getVisionApiKeyOrThrow(): string {
  const apiKey = getConfiguredVisionApiKey();

  if (!apiKey) {
    throw new VisionApiError('missing_api_key', 'Vision API key is missing.');
  }

  return apiKey;
}

function getGeminiGenerateContentUrl(model: GeminiModelName, apiKey: string): string {
  return `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

function buildOcrPrompt(): string {
  return [
    'Extrais tout le texte visible dans cette image et renvoie-le moi sous forme de texte simple.',
    "Inspecte attentivement le petit texte imprime et copie les chiffres exactement comme ils apparaissent.",
    "Conserve la langue originale, l'alphabet original, les accents, la ponctuation et les retours a la ligne.",
    "Respecte l'ordre de lecture naturel.",
    "N'ajoute aucun commentaire, aucune traduction, aucune transcription phonétique et aucun formatage Markdown.",
    "Si une partie est illisible, ne l'invente pas.",
    `S'il n'y a aucun texte lisible, reponds exactement par ${NO_TEXT_SENTINEL}.`,
  ].join(' ');
}

function normalizeVisionLanguage(language?: string): ObjectAnalysisLanguage {
  if (language === 'ar' || language === 'en' || language === 'fr') {
    return language;
  }

  return 'fr';
}

function getObjectAnalysisLanguageName(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return 'Arabic';
    case 'en':
      return 'English';
    default:
      return 'French';
  }
}

function buildObjectAnalysisPrompt(
  userProfile: ObjectAnalysisUserProfile,
  language: ObjectAnalysisLanguage
): string {
  const languageName = getObjectAnalysisLanguageName(language);

  if (userProfile === 'blind') {
    return [
      'Describe the environment in front of the user and mention the most important nearby objects only when they help navigation.',
      `Use the ${languageName} language.`,
      `Respond strictly in ${languageName}. Do not use any other language.`,
      'Focus on free path, obstacles, entrances, stairs, people, vehicles, and immediate spatial context.',
      'Mention only details you can see clearly. Do not guess hidden or uncertain objects.',
      'Keep it concise and use one or two simple sentences.',
    ].join(' ');
  }

  return [
    'Describe the environment in front of the user in a practical way for a person with low vision.',
    `Use the ${languageName} language.`,
    `Respond strictly in ${languageName}. Do not use any other language.`,
    'Focus on nearby layout, obstacles, walkable space, entrances, stairs, hazards, and important visible landmarks.',
    'Do not focus on colors unless they are essential for safety or identification.',
    'Mention only details you can see clearly. Do not guess hidden or uncertain objects.',
    'Keep it concise and use one or two simple sentences.',
  ].join(' ');
}

function getExpiryUnreadableMessage(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return '\u0639\u0630\u0631\u064b\u0627\u060c \u0644\u0627 \u0623\u062c\u062f \u062a\u0627\u0631\u064a\u062e \u0627\u0646\u062a\u0647\u0627\u0621 \u0635\u0644\u0627\u062d\u064a\u0629 \u0648\u0627\u0636\u062d\u064b\u0627 \u0639\u0644\u0649 \u0647\u0630\u0627 \u0627\u0644\u0645\u0646\u062a\u062c';
    case 'en':
      return "Sorry, I can't find a clear expiry date on this product.";
    default:
      return 'D\u00e9sol\u00e9, je ne trouve pas de date de p\u00e9remption claire sur ce produit';
  }
}

function buildExpiryCheckPrompt(language: ObjectAnalysisLanguage): string {
  const languageName = getObjectAnalysisLanguageName(language);
  const noDateMessage = getExpiryUnreadableMessage(language);

  return [
    'Analyze the image for an expiry date.',
    `Today is ${getExpiryReferenceDate()}.`,
    'Inspect small printed text carefully and extract the expiration date from the image.',
    'Use the expiry date only and ignore production, manufacturing, packaging, or lot dates.',
    'Look near labels such as "EXP", "E", "PD", "Best Before", "Date de peremption", or "\u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0627\u0646\u062a\u0647\u0627\u0621".',
    'If a month and year are shown without a day, assume the expiry date is the last day of that month.',
    'Calculate exactly how many days are left between today and the expiry date.',
    'If the date is passed, say that the product is expired and include how many days ago it expired.',
    'If the date is in the future, say exactly how many days remain before expiry.',
    'Be extremely precise with numbers and dates.',
    'Always include the found expiry date in the final natural sentence.',
    `If no clear expiry date is found, return exactly this sentence in ${languageName}: "${noDateMessage}".`,
    `Return the result as one natural sentence strictly in ${languageName}.`,
    'Do not return JSON, labels, markdown, or reasoning.',
  ].join(' ');
}

function getUnifiedAnalysisUnavailableMessage(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return '\u0639\u0630\u0631\u064b\u0627\u060c \u0644\u0627 \u0623\u062c\u062f \u062a\u0627\u0631\u064a\u062e \u0627\u0646\u062a\u0647\u0627\u0621 \u0648\u0627\u0636\u062d\u064b\u0627 \u0623\u0648 \u0646\u0635\u064b\u0627 \u0645\u0642\u0631\u0648\u0621\u064b\u0627 \u0623\u0648 \u0623\u062c\u0633\u0627\u0645\u064b\u0627 \u0645\u0645\u064a\u0632\u0629 \u0641\u064a \u0647\u0630\u0647 \u0627\u0644\u0635\u0648\u0631\u0629.';
    case 'en':
      return "Sorry, I can't find a clear expiry date, readable text, or a clear environment description in this image.";
    default:
      return "Desole, je ne trouve pas de date de peremption claire, de texte lisible ou de description claire de l'environnement dans cette image.";
  }
}

function buildAnalyzeEverythingPrompt(
  userProfile: ObjectAnalysisUserProfile,
  language: ObjectAnalysisLanguage
): string {
  const languageName = getObjectAnalysisLanguageName(language);
  const fallbackMessage = getUnifiedAnalysisUnavailableMessage(language);
  const objectInstruction =
    userProfile === 'blind'
      ? 'If the image shows an environment, describe the path, obstacles, and important objects with simple relative positions.'
      : 'If the image shows an environment, describe the nearby layout, hazards, and important visible landmarks. Do not focus on colors unless they are necessary for safety.';

  return [
    `Respond strictly in ${languageName}. Do not use any other language.`,
    'Return plain text only with no JSON, markdown, labels, or reasoning.',
    'Use up to four short sentences.',
    'If you find an expiry date, mention it first and state the exact number of days remaining or how many days ago it expired.',
    'If there is readable text, read it after the expiry-date sentence.',
    objectInstruction,
    'Skip categories that are not clearly present instead of guessing.',
    'Be extremely precise with numbers, dates, and short printed text.',
    `If you cannot find a clear expiry date, readable text, or a meaningful environment description, return exactly this sentence: "${fallbackMessage}".`,
  ].join(' ');
}

function buildAnalyzeEnvironmentPrompt(
  userProfile: ObjectAnalysisUserProfile,
  language: ObjectAnalysisLanguage
): string {
  const languageName = getObjectAnalysisLanguageName(language);
  const mobilityFocus =
    userProfile === 'blind'
      ? 'Focus on navigation, free path, immediate obstacles, and dangerous changes in elevation.'
      : 'Focus on nearby objects, hazards, contrast, visibility, and what may block the user.';

  return [
    `Respond with valid JSON only. All natural-language string values must be in ${languageName}.`,
    mobilityFocus,
    'Analyze the image as an environment around the user, not as a photo caption.',
    'Identify nearby objects, obstacles, and hazards that matter for safe movement.',
    'Use objects for visible items that do not block movement.',
    'Use obstacles only for items that actually block, narrow, or interfere with the walking path.',
    'Detect risks such as stairs, steps, drop-offs, curbs, vehicles, bicycles, people blocking the path, construction zones, scaffolding, debris, fire, smoke, wet floors, poles, cables, low ceilings, glass doors, and blocked paths when clearly visible.',
    'Do not guess hidden items or distances. Mention only what is visible.',
    'If the path is clear, or if an item is only visible beside the user, keep risk_level as none and leave hazards empty.',
    'Return a JSON object with this exact schema:',
    '{"summary":"", "spoken_alert":"", "risk_level":"none|low|medium|high|critical", "recommended_action":"", "objects":[{"name":"","position":"","distance":""}], "obstacles":[{"name":"","position":"","distance":""}], "hazards":[{"type":"","severity":"none|low|medium|high|critical","position":"","reason":""}]}',
    'Keep "summary" to one or two short sentences.',
    'Keep "spoken_alert" to one short sentence suitable for immediate speech output. Prioritize urgent danger first.',
    'If no danger is visible, still describe the immediate surroundings briefly in "spoken_alert".',
    'Use simple relative positions such as left, center, right, ahead, near left, near right.',
    'Use simple distance words such as immediate, near, a few steps, mid, far.',
    'Limit objects to the most important 6 items, obstacles to 4 items, and hazards to 4 items.',
  ].join(' ');
}

function stripMarkdownFence(value: string): string {
  return value
    .replace(/^```[\w-]*\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function normalizeGeminiText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim();
}

type EnvironmentAnalysisTextExtraction = {
  extracted: boolean;
  text: string;
};

type EnvironmentAnalysisField =
  | 'analysis'
  | 'caption'
  | 'content'
  | 'description'
  | 'message'
  | 'recommended_action'
  | 'result'
  | 'spoken_alert'
  | 'summary'
  | 'text';

const ENVIRONMENT_ANALYSIS_FIELD_PATTERN =
  /\b(summary|caption|description|analysis|content|text|message|result|spoken[_\s-]?alert|recommended[_\s-]?action)\b/gi;

function extractBalancedBraceBlock(value: string, openingBraceIndex: number): string | null {
  if (openingBraceIndex < 0 || value[openingBraceIndex] !== '{') {
    return null;
  }

  let depth = 0;
  for (let index = openingBraceIndex; index < value.length; index += 1) {
    const character = value[index];
    if (character === '{') {
      depth += 1;
      continue;
    }

    if (character !== '}') {
      continue;
    }

    depth -= 1;
    if (depth === 0) {
      return value.slice(openingBraceIndex, index + 1);
    }
  }

  return null;
}

function extractBalancedBraceContent(value: string, openingBraceIndex: number): string | null {
  const balancedBlock = extractBalancedBraceBlock(value, openingBraceIndex);
  if (!balancedBlock) {
    return null;
  }

  return balancedBlock.slice(1, -1).trim();
}

function cleanExtractedEnvironmentContent(value: string): string {
  return normalizeGeminiText(
    stripMarkdownFence(value)
      .replace(/^[\s"'`[{(]+/, '')
      .replace(/[\s"'`}\])]+$/, '')
      .replace(/\s+/g, ' ')
  );
}

function unwrapEnvironmentSummaryWrapper(value: string): string {
  let currentValue = stripMarkdownFence(value).trim();

  while (currentValue) {
    const wrapperMatch = currentValue.match(
      /^\{?\s*(summary|caption|description|analysis|content|text|message|result|spoken[_\s-]?alert|recommended[_\s-]?action)\s*\{/i
    );
    if (!wrapperMatch) {
      return currentValue;
    }

    const fieldLabel = wrapperMatch[1];
    const fieldIndex = currentValue.search(new RegExp(fieldLabel, 'i'));
    if (fieldIndex < 0) {
      return currentValue;
    }

    const contentBraceIndex = currentValue.indexOf('{', fieldIndex + fieldLabel.length);
    if (contentBraceIndex < 0) {
      return currentValue;
    }

    const balancedContent = extractBalancedBraceContent(currentValue, contentBraceIndex);
    if (balancedContent) {
      currentValue = balancedContent.trim();
      continue;
    }

    return currentValue.slice(contentBraceIndex + 1).trim();
  }

  return currentValue;
}

function resolveEnvironmentFieldContentStart(
  value: string,
  labelEndIndex: number
): number | null {
  let index = labelEndIndex;

  while (index < value.length && /\s/.test(value[index] ?? '')) {
    index += 1;
  }

  const delimiter = value[index];
  if (
    delimiter === '{' ||
    delimiter === '"' ||
    delimiter === "'" ||
    delimiter === '`'
  ) {
    return index;
  }

  if (delimiter === ':' || delimiter === '=' || delimiter === '-') {
    index += 1;

    while (index < value.length && /\s/.test(value[index] ?? '')) {
      index += 1;
    }

    return index < value.length ? index : null;
  }

  return null;
}

function findNextEnvironmentFieldIndex(value: string, startIndex: number): number {
  const fieldPattern = new RegExp(ENVIRONMENT_ANALYSIS_FIELD_PATTERN.source, 'gi');
  fieldPattern.lastIndex = startIndex;

  let match: RegExpExecArray | null;
  while ((match = fieldPattern.exec(value)) !== null) {
    const contentStart = resolveEnvironmentFieldContentStart(
      value,
      match.index + match[0].length
    );
    if (contentStart !== null) {
      return match.index;
    }
  }

  return -1;
}

function extractEnvironmentFieldText(
  value: string,
  fields: readonly EnvironmentAnalysisField[]
): string | null {
  const normalizedValue = value.trim();
  if (!normalizedValue) {
    return null;
  }

  for (const field of fields) {
    const fieldSource =
      field === 'spoken_alert'
        ? String.raw`\bspoken[_\s-]?alert\b`
        : field === 'recommended_action'
          ? String.raw`\brecommended[_\s-]?action\b`
          : field === 'description'
            ? String.raw`\bdescription\b`
            : field === 'analysis'
              ? String.raw`\banalysis\b`
              : field === 'content'
                ? String.raw`\bcontent\b`
                : field === 'text'
                  ? String.raw`\btext\b`
                  : field === 'message'
                    ? String.raw`\bmessage\b`
                    : field === 'result'
                      ? String.raw`\bresult\b`
          : field === 'caption'
            ? String.raw`\bcaption\b`
            : String.raw`\bsummary\b`;
    const fieldPattern = new RegExp(fieldSource, 'gi');

    let match: RegExpExecArray | null;
    while ((match = fieldPattern.exec(normalizedValue)) !== null) {
      const contentStart = resolveEnvironmentFieldContentStart(
        normalizedValue,
        match.index + match[0].length
      );
      if (contentStart === null || contentStart >= normalizedValue.length) {
        continue;
      }

      const openingCharacter = normalizedValue[contentStart];
      if (openingCharacter === '{') {
        const balancedContent = extractBalancedBraceContent(normalizedValue, contentStart);
        if (balancedContent) {
          const cleanedBalancedContent = cleanExtractedEnvironmentContent(balancedContent);
          if (cleanedBalancedContent) {
            return cleanedBalancedContent;
          }
        }

        const nextFieldIndex = findNextEnvironmentFieldIndex(normalizedValue, contentStart + 1);
        const unbalancedContent = normalizedValue.slice(
          contentStart + 1,
          nextFieldIndex >= 0 ? nextFieldIndex : undefined
        );
        const cleanedUnbalancedContent = cleanExtractedEnvironmentContent(unbalancedContent);
        if (cleanedUnbalancedContent) {
          return cleanedUnbalancedContent;
        }
        continue;
      }

      if (
        openingCharacter === '"' ||
        openingCharacter === "'" ||
        openingCharacter === '`'
      ) {
        const closingQuoteIndex = normalizedValue.indexOf(openingCharacter, contentStart + 1);
        const quotedContent =
          closingQuoteIndex >= 0
            ? normalizedValue.slice(contentStart + 1, closingQuoteIndex)
            : normalizedValue.slice(contentStart + 1);
        const cleanedQuotedContent = cleanExtractedEnvironmentContent(quotedContent);
        if (cleanedQuotedContent) {
          return cleanedQuotedContent;
        }
        continue;
      }

      const nextFieldIndex = findNextEnvironmentFieldIndex(normalizedValue, contentStart);
      const plainTextContent = normalizedValue.slice(
        contentStart,
        nextFieldIndex >= 0 ? nextFieldIndex : undefined
      );
      const cleanedPlainTextContent = cleanExtractedEnvironmentContent(plainTextContent);
      if (cleanedPlainTextContent) {
        return cleanedPlainTextContent;
      }
    }
  }

  return null;
}

function extractBracketWrappedEnvironmentContent(
  value: string
): EnvironmentAnalysisTextExtraction {
  const normalizedValue = stripMarkdownFence(value).trim();
  if (!normalizedValue) {
    return { extracted: false, text: '' };
  }

  const summaryText = extractEnvironmentFieldText(normalizedValue, [
    'summary',
    'caption',
    'description',
    'analysis',
    'content',
    'text',
    'message',
    'result',
  ]);
  if (summaryText) {
    return { extracted: true, text: summaryText };
  }

  const supportingText = extractEnvironmentFieldText(normalizedValue, [
    'spoken_alert',
    'recommended_action',
  ]);
  if (supportingText) {
    return { extracted: true, text: supportingText };
  }

  if (normalizedValue.startsWith('{')) {
    const balancedBlock = extractBalancedBraceBlock(normalizedValue, 0);
    if (balancedBlock && balancedBlock.length === normalizedValue.length) {
      const extractedContent = cleanExtractedEnvironmentContent(balancedBlock.slice(1, -1));
      if (extractedContent) {
        return { extracted: true, text: extractedContent };
      }
    }
  }

  return { extracted: false, text: cleanExtractedEnvironmentContent(normalizedValue) };
}

export function sanitizeEnvironmentAnalysisText(value: string): string {
  return extractBracketWrappedEnvironmentContent(
    unwrapEnvironmentSummaryWrapper(normalizeGeminiText(value))
  ).text;
}

function extractJsonObject(value: string): string | null {
  const normalizedValue = stripMarkdownFence(value).trim();
  if (!normalizedValue) {
    return null;
  }

  if (normalizedValue.startsWith('{') && normalizedValue.endsWith('}')) {
    return normalizedValue;
  }

  const jsonStart = normalizedValue.indexOf('{');
  if (jsonStart >= 0) {
    return extractBalancedBraceBlock(normalizedValue, jsonStart);
  }

  return null;
}

function createAbortError(): Error {
  const error = new Error('The request was aborted.');
  error.name = 'AbortError';
  return error;
}

function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const timeoutId = setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort);
      resolve();
    }, ms);

    function handleAbort() {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', handleAbort);
      reject(createAbortError());
    }

    signal?.addEventListener('abort', handleAbort, { once: true });
  });
}

function isQuotaExceededMessage(message: string): boolean {
  return /quota exceeded|resource exhausted|too many requests/i.test(message);
}

function isServiceUnavailableMessage(message: string): boolean {
  return /high demand|unavailable|overloaded|try again later|temporarily unavailable/i.test(message);
}

function shouldTryNextGeminiVisionModel(result: GeminiVisionRequestFailure): boolean {
  const message = result.error.message.toLowerCase();

  return (
    result.status === 404 ||
    result.status === 429 ||
    result.status === 503 ||
    /not found/.test(message) ||
    /quota|rate limit|resource exhausted/.test(message) ||
    isServiceUnavailableMessage(message)
  );
}

function getGeminiRetryDelayMs(result: GeminiVisionRequestFailure): number {
  if (result.status === 429 || result.error.code === 'quota_exceeded') {
    return GEMINI_QUOTA_RETRY_DELAY_MS;
  }

  if (result.status === 503 || isServiceUnavailableMessage(result.error.message)) {
    return GEMINI_UNAVAILABLE_RETRY_DELAY_MS;
  }

  return 0;
}

function extractTextFromResponse(data: GeminiErrorResponse): string {
  const parts =
    data.candidates?.flatMap((candidate) =>
      candidate.content?.parts
        ?.map((part) => part.text?.trim())
        .filter((part): part is string => Boolean(part))
    ) ?? [];

  return stripMarkdownFence(parts.join('\n').trim());
}

function extractExpirySummaryFromResponse(
  value: string,
  language: ObjectAnalysisLanguage
): string {
  const normalizedValue = normalizeGeminiText(value);
  if (!normalizedValue) {
    return getExpiryUnreadableMessage(language);
  }

  const jsonPrefixMatch = normalizedValue.match(/^\s*\{[\s\S]*?\}\s*(.+)$/);
  if (jsonPrefixMatch?.[1]) {
    const summary = normalizeGeminiText(jsonPrefixMatch[1]);
    if (summary) {
      return summary;
    }
  }

  const lines = normalizedValue
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const naturalLine = [...lines].reverse().find((line) => !line.startsWith('{'));
  if (naturalLine) {
    return naturalLine;
  }

  return normalizedValue;
}

function normalizeEnvironmentRiskLevel(value: unknown): EnvironmentRiskLevel {
  if (typeof value !== 'string') {
    return 'none';
  }

  switch (value.trim().toLowerCase()) {
    case 'critical':
      return 'critical';
    case 'high':
      return 'high';
    case 'medium':
      return 'medium';
    case 'low':
      return 'low';
    default:
      return 'none';
  }
}

function normalizeMeaningfulEnvironmentText(value: string): string {
  const normalizedValue = sanitizeEnvironmentAnalysisText(value)
    .replace(/^[\s:;,.!?|/\\-]+/, '')
    .replace(/[\s:;,.!?|/\\-]+$/, '')
    .trim();

  if (
    /^(analyse impossible|analysis unavailable|analysis failed(?: please try again)?|l analyse a echoue veuillez reessayer)$/i.test(
      normalizedValue
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
  ) {
    return '';
  }

  return normalizedValue;
}

function isMeaningfulEnvironmentAnalysisText(value: string): boolean {
  const normalizedValue = normalizeMeaningfulEnvironmentText(value);
  if (!normalizedValue) {
    return false;
  }

  if (!/[\p{L}\p{N}]/u.test(normalizedValue)) {
    return false;
  }

  if (
    /^(summary|caption|spoken alert|spoken_alert|recommended action|recommended_action|null|none|n\/a|na|undefined|unknown)$/i.test(
      normalizedValue
    )
  ) {
    return false;
  }

  return normalizedValue.length > 1;
}

function getFirstMeaningfulEnvironmentText(...values: Array<string | null | undefined>): string {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }

    const normalizedValue = normalizeMeaningfulEnvironmentText(value);
    if (isMeaningfulEnvironmentAnalysisText(normalizedValue)) {
      return normalizedValue;
    }
  }

  return '';
}

function extractMeaningfulEnvironmentTextFromUnknown(
  value: unknown,
  seen = new Set<unknown>()
): string {
  if (typeof value === 'string') {
    return getFirstMeaningfulEnvironmentText(value);
  }

  if (value === null || value === undefined) {
    return '';
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return getFirstMeaningfulEnvironmentText(String(value));
  }

  if (seen.has(value)) {
    return '';
  }

  if (Array.isArray(value)) {
    seen.add(value);
    for (const entry of value) {
      const extractedText = extractMeaningfulEnvironmentTextFromUnknown(entry, seen);
      if (extractedText) {
        return extractedText;
      }
    }
    return '';
  }

  if (typeof value === 'object') {
    seen.add(value);
    const candidate = value as Record<string, unknown>;
    const preferredKeys = [
      'summary',
      'spoken_alert',
      'caption',
      'description',
      'analysis',
      'content',
      'text',
      'message',
      'result',
      'value',
      'label',
      'title',
      'name',
      'reason',
      'position',
      'distance',
      'action',
      'guidance',
      'advice',
    ] as const;

    for (const key of preferredKeys) {
      if (!(key in candidate)) {
        continue;
      }

      const extractedText = extractMeaningfulEnvironmentTextFromUnknown(candidate[key], seen);
      if (extractedText) {
        return extractedText;
      }
    }

    for (const nestedValue of Object.values(candidate)) {
      const extractedText = extractMeaningfulEnvironmentTextFromUnknown(nestedValue, seen);
      if (extractedText) {
        return extractedText;
      }
    }
  }

  return '';
}

function sanitizeEnvironmentText(value: unknown): string {
  return extractMeaningfulEnvironmentTextFromUnknown(value);
}

function buildEnvironmentEntityFallbackText(
  result: Omit<VisionEnvironmentAnalysisResult, 'model' | 'provider'>
): string {
  for (const hazard of result.hazards) {
    const hazardText = [
      getFirstMeaningfulEnvironmentText(hazard.type),
      getFirstMeaningfulEnvironmentText(hazard.position),
      getFirstMeaningfulEnvironmentText(hazard.reason),
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (isMeaningfulEnvironmentAnalysisText(hazardText)) {
      return hazardText;
    }
  }

  for (const entity of [...result.obstacles, ...result.objects]) {
    const entityText = [
      getFirstMeaningfulEnvironmentText(entity.name),
      getFirstMeaningfulEnvironmentText(entity.position),
      getFirstMeaningfulEnvironmentText(entity.distance),
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (isMeaningfulEnvironmentAnalysisText(entityText)) {
      return entityText;
    }
  }

  return '';
}

function normalizeEnvironmentAnalysisResult(
  result: Omit<VisionEnvironmentAnalysisResult, 'model' | 'provider'>
): Omit<VisionEnvironmentAnalysisResult, 'model' | 'provider'> | null {
  const entityFallbackText = buildEnvironmentEntityFallbackText(result);
  const summary = getFirstMeaningfulEnvironmentText(
    result.summary,
    result.spokenAlert,
    entityFallbackText
  );
  const spokenAlert = getFirstMeaningfulEnvironmentText(
    result.spokenAlert,
    result.summary,
    entityFallbackText
  );

  if (!summary && !spokenAlert) {
    return null;
  }

  return {
    ...result,
    recommendedAction: getFirstMeaningfulEnvironmentText(result.recommendedAction),
    spokenAlert: spokenAlert || summary,
    summary: summary || spokenAlert,
  };
}

function mapBackendEnvironmentAnalysisResult(
  payload: BackendEnvironmentAnalysisResponse
): VisionEnvironmentAnalysisResult | null {
  const summary = sanitizeEnvironmentAnalysisText(payload.result?.summary ?? '');
  const spokenAlert = sanitizeEnvironmentAnalysisText(payload.result?.spoken_alert ?? '');
  const normalizedResult = normalizeEnvironmentAnalysisResult({
    hazards: sanitizeEnvironmentHazards(payload.result?.hazards),
    objects: sanitizeEnvironmentEntities(payload.result?.objects),
    obstacles: sanitizeEnvironmentEntities(payload.result?.obstacles).slice(0, 4),
    recommendedAction: sanitizeEnvironmentAnalysisText(
      payload.result?.recommended_action ?? ''
    ),
    riskLevel: normalizeEnvironmentRiskLevel(payload.result?.risk_level),
    spokenAlert,
    summary,
  });

  if (!normalizedResult) {
    return null;
  }

  return {
    ...normalizedResult,
    model: 'backend-environment',
    provider: 'backend',
  };
}

function buildAnalyzeEnvironmentRetryPrompt(
  userProfile: ObjectAnalysisUserProfile,
  language: ObjectAnalysisLanguage
): string {
  return [
    buildAnalyzeEnvironmentPrompt(userProfile, language),
    'Previous response was empty or invalid.',
    'Retry with valid JSON only.',
    'The "summary" or "spoken_alert" field must contain one concrete sentence describing visible surroundings.',
    'Do not return empty strings, placeholders, ":", or wrapper-only text.',
  ].join(' ');
}

function getEnvironmentAnalysisFailureMessage(language: ObjectAnalysisLanguage): string {
  switch (language) {
    case 'ar':
      return 'فشل التحليل، يرجى المحاولة مرة أخرى';
    case 'fr':
      return "L'analyse a échoué, veuillez réessayer";
    default:
      return 'Analysis failed, please try again';
  }
}

function sanitizeEnvironmentEntities(value: unknown): VisionEnvironmentEntity[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const candidate = entry as Record<string, unknown>;
      const name = sanitizeEnvironmentText(candidate.name);
      if (!name) {
        return null;
      }

      return {
        distance: sanitizeEnvironmentText(candidate.distance),
        name,
        position: sanitizeEnvironmentText(candidate.position),
      };
    })
    .filter((entry): entry is VisionEnvironmentEntity => Boolean(entry))
    .slice(0, 6);
}

function sanitizeEnvironmentHazards(value: unknown): VisionEnvironmentHazard[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const candidate = entry as Record<string, unknown>;
      const type = sanitizeEnvironmentText(candidate.type);
      if (!type) {
        return null;
      }

      return {
        position: sanitizeEnvironmentText(candidate.position),
        reason: sanitizeEnvironmentText(candidate.reason),
        severity: normalizeEnvironmentRiskLevel(candidate.severity),
        type,
      };
    })
    .filter((entry): entry is VisionEnvironmentHazard => Boolean(entry))
    .slice(0, 4);
}

function extractEnvironmentTextFromParsedObject(
  source: Record<string, unknown>,
  keys: readonly string[]
): string {
  for (const key of keys) {
    const normalizedValue = sanitizeEnvironmentText(source[key]);
    if (isMeaningfulEnvironmentAnalysisText(normalizedValue)) {
      return normalizedValue;
    }
  }

  return '';
}

function parseEnvironmentAnalysisResponse(
  value: string
): Omit<VisionEnvironmentAnalysisResult, 'model' | 'provider'> {
  const jsonText = extractJsonObject(value);
  const normalizedValue = normalizeGeminiText(value);
  const extractedSummaryField = extractEnvironmentFieldText(normalizedValue, [
    'summary',
    'caption',
    'description',
    'analysis',
    'content',
    'text',
    'message',
    'result',
  ]);
  const extractedSpokenAlertField = extractEnvironmentFieldText(normalizedValue, ['spoken_alert']);
  const extractedRecommendedActionField = extractEnvironmentFieldText(normalizedValue, [
    'recommended_action',
  ]);
  const fallbackTextExtraction = extractBracketWrappedEnvironmentContent(normalizedValue);
  const extractedFallbackText =
    extractedSummaryField ||
    extractedSpokenAlertField ||
    fallbackTextExtraction.text;
  if (!jsonText) {
    return {
      hazards: [],
      objects: [],
      obstacles: [],
      recommendedAction: extractedRecommendedActionField || '',
      riskLevel: 'none',
      spokenAlert: extractedSummaryField || extractedSpokenAlertField || extractedFallbackText,
      summary: extractedFallbackText,
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonText) as Record<string, unknown>;
  } catch {
    return {
      hazards: [],
      objects: [],
      obstacles: [],
      recommendedAction: extractedRecommendedActionField || '',
      riskLevel: 'none',
      spokenAlert: extractedFallbackText,
      summary: extractedFallbackText,
    };
  }

  const summary = extractEnvironmentTextFromParsedObject(parsed, [
    'summary',
    'caption',
    'description',
    'analysis',
    'content',
    'text',
    'message',
    'result',
  ]);
  const spokenAlert = extractEnvironmentTextFromParsedObject(parsed, [
    'spoken_alert',
    'summary',
    'caption',
    'description',
    'analysis',
    'content',
    'text',
    'message',
    'result',
  ]);
  const recommendedAction = extractEnvironmentTextFromParsedObject(parsed, [
    'recommended_action',
    'action',
    'guidance',
    'advice',
  ]);
  const hazards = sanitizeEnvironmentHazards(parsed.hazards);
  const obstacles = sanitizeEnvironmentEntities(parsed.obstacles).slice(0, 4);
  const objects = sanitizeEnvironmentEntities(parsed.objects);
  const explicitRiskLevel = normalizeEnvironmentRiskLevel(parsed.risk_level);
  const highestHazardRiskLevel = hazards.reduce<EnvironmentRiskLevel>((current, hazard) => {
    const ranking: Record<EnvironmentRiskLevel, number> = {
      none: 0,
      low: 1,
      medium: 2,
      high: 3,
      critical: 4,
    };

    return ranking[hazard.severity] > ranking[current] ? hazard.severity : current;
  }, 'none');

  return {
    hazards,
    objects,
    obstacles,
    recommendedAction,
    riskLevel: explicitRiskLevel === 'none' ? highestHazardRiskLevel : explicitRiskLevel,
    spokenAlert,
    summary,
  };
}

function extractInlineImage(base64: string, mimeType: string): { data: string; mimeType: string } {
  const normalizedBase64 = base64.trim();
  const dataUriMatch = normalizedBase64.match(/^data:(.*?);base64,(.+)$/i);

  if (dataUriMatch?.[1] && dataUriMatch[2]) {
    return {
      data: dataUriMatch[2],
      mimeType: dataUriMatch[1],
    };
  }

  return {
    data: normalizedBase64,
    mimeType,
  };
}

function getApiErrorMessage(data: GeminiErrorResponse, status: number): string {
  if (data.error?.message) {
    return data.error.message;
  }

  return `Vision API request failed with status ${status}.`;
}

function isInvalidApiKeyMessage(message: string): boolean {
  return /api key not valid|invalid api key|api_key_invalid/i.test(message);
}

async function requestGeminiVisionModel({
  apiKey,
  base64,
  generationConfig,
  model,
  mimeType,
  prompt,
  signal,
  systemInstruction,
}: GeminiVisionRequestOptions & {
  apiKey: string;
  model: GeminiModelName;
}): Promise<GeminiVisionRequestResult> {
  const inlineImage = extractInlineImage(base64, mimeType);
  const requestBody: Record<string, unknown> = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          {
            inlineData: {
              data: inlineImage.data,
              mimeType: inlineImage.mimeType,
            },
          },
        ],
      },
    ],
    generationConfig,
  };

  if (systemInstruction?.trim()) {
    requestBody.systemInstruction = {
      parts: [{ text: systemInstruction.trim() }],
    };
  }

  const response = await fetch(getGeminiGenerateContentUrl(model, apiKey), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(requestBody),
    signal,
  });

  const data = (await response.json().catch(() => ({}))) as GeminiErrorResponse;
  console.log(`Gemini Response (${model}):`, data);

  if (!response.ok) {
    const apiErrorMessage = getApiErrorMessage(data, response.status);
    if (isInvalidApiKeyMessage(apiErrorMessage)) {
      return {
        error: new VisionApiError('invalid_api_key', apiErrorMessage),
        ok: false,
        status: response.status,
      };
    }

    if (response.status === 429 || isQuotaExceededMessage(apiErrorMessage)) {
      return {
        error: new VisionApiError('quota_exceeded', 'Vision API quota exceeded.'),
        ok: false,
        status: response.status,
      };
    }

    return {
      error: new VisionApiError('request_failed', apiErrorMessage),
      ok: false,
      status: response.status,
    };
  }

  return {
    ok: true,
    response: {
      model,
      text: normalizeGeminiText(extractTextFromResponse(data)),
    },
  };
}

async function requestGeminiVisionContent({
  base64,
  generationConfig,
  mimeType,
  prompt,
  signal,
  systemInstruction,
}: GeminiVisionRequestOptions): Promise<GeminiVisionContentResponse> {
  const apiKey = getVisionApiKeyOrThrow();
  let lastError: VisionApiError | null = null;

  for (const model of GEMINI_VISION_MODELS) {
    let hasRetriedCurrentModel = false;

    while (true) {
      const result = await requestGeminiVisionModel({
        apiKey,
        base64,
        generationConfig,
        mimeType,
        model,
        prompt,
        signal,
        systemInstruction,
      });

      if (result.ok) {
        return result.response;
      }

      if (result.error.code === 'invalid_api_key') {
        throw result.error;
      }

      lastError = result.error;
      const shouldTryFallbackModel = shouldTryNextGeminiVisionModel(result);

      if (!shouldTryFallbackModel) {
        throw result.error;
      }

      if (!hasRetriedCurrentModel) {
        hasRetriedCurrentModel = true;
        const retryDelayMs = getGeminiRetryDelayMs(result);
        if (retryDelayMs > 0) {
          await delayWithSignal(retryDelayMs, signal);
        }
        continue;
      }

      break;
    }
  }

  throw lastError ?? new VisionApiError('request_failed', 'Vision API request failed.');
}

export async function performOCR({
  base64,
  mimeType,
  signal,
}: ExtractTextOptions): Promise<VisionOcrResult> {
  const { model, text: normalizedText } = await requestGeminiVisionContent({
    base64,
    generationConfig: {
      maxOutputTokens: 2048,
      temperature: 0,
    },
    mimeType,
    prompt: buildOcrPrompt(),
    signal,
  });
  const upperText = normalizedText.toUpperCase();
  const noTextDetected =
    !normalizedText ||
    upperText === NO_TEXT_SENTINEL ||
    upperText.includes(NO_TEXT_SENTINEL);

  return {
    model,
    noTextDetected,
    provider: 'gemini',
    text: noTextDetected ? '' : normalizedText,
  };
}

export async function analyzeObject(
  base64Image: string,
  options: AnalyzeObjectOptions
): Promise<VisionObjectAnalysisResult> {
  const { model, text: description } = await requestGeminiVisionContent({
    base64: base64Image,
    generationConfig: {
      maxOutputTokens: 256,
      temperature: 0,
    },
    mimeType: options.mimeType ?? 'image/jpeg',
    prompt: buildObjectAnalysisPrompt(options.userProfile, options.language),
    signal: options.signal,
  });

  if (!description) {
    throw new VisionApiError('invalid_response', 'Vision API returned an invalid response.');
  }

  return {
    description,
    model,
    provider: 'gemini',
  };
}

export async function checkExpiryDate(
  base64Image: string,
  language: string,
  options?: CheckExpiryDateOptions
): Promise<VisionExpiryCheckResult> {
  const normalizedLanguage = normalizeVisionLanguage(language);
  const { model, text: rawText } = await requestGeminiVisionContent({
    base64: base64Image,
    generationConfig: {
      maxOutputTokens: 256,
      temperature: 0,
    },
    mimeType: options?.mimeType ?? 'image/jpeg',
    prompt: buildExpiryCheckPrompt(normalizedLanguage),
    signal: options?.signal,
  });
  const summary = extractExpirySummaryFromResponse(rawText, normalizedLanguage);

  return {
    model,
    provider: 'gemini',
    summary: summary || getExpiryUnreadableMessage(normalizedLanguage),
  };
}

export async function analyzeEverything(
  base64Image: string,
  options: AnalyzeEverythingOptions
): Promise<VisionUnifiedAnalysisResult> {
  const normalizedLanguage = normalizeVisionLanguage(options.language);
  const { model, text } = await requestGeminiVisionContent({
    base64: base64Image,
    generationConfig: {
      maxOutputTokens: 384,
      temperature: 0,
    },
    mimeType: options.mimeType ?? 'image/jpeg',
    prompt: buildAnalyzeEverythingPrompt(options.userProfile, normalizedLanguage),
    signal: options.signal,
    systemInstruction: buildAnalyzeEverythingSystemPrompt(),
  });

  return {
    model,
    provider: 'gemini',
    summary: text || getUnifiedAnalysisUnavailableMessage(normalizedLanguage),
  };
}

function toEnvironmentBackendError(
  error: unknown,
  language: ObjectAnalysisLanguage
): VisionApiError {
  if (error instanceof VisionApiError) {
    return error;
  }

  if (error instanceof Error && error.message) {
    return new VisionApiError('request_failed', error.message);
  }

  return new VisionApiError(
    'request_failed',
    getEnvironmentAnalysisFailureMessage(language)
  );
}

export async function analyzeEnvironmentCapture(
  options: AnalyzeEnvironmentCaptureOptions
): Promise<VisionEnvironmentAnalysisResult> {
  const normalizedLanguage = normalizeVisionLanguage(options.language);
  let lastError: VisionApiError | null = null;
  const retryDelayMs = options.analysisMode === 'realtime' ? 120 : 250;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }

    try {
      const payload = await api.uploadFile<BackendEnvironmentAnalysisResponse>(
        '/ai/environment',
        options.fileUri,
        'file',
        {
          analysis_mode: options.analysisMode ?? 'standard',
          language: normalizedLanguage,
          user_profile: options.userProfile,
        },
        {
          signal: options.signal,
        }
      );

      if (!payload.ok) {
        throw new VisionApiError(
          'request_failed',
          payload.message || getEnvironmentAnalysisFailureMessage(normalizedLanguage)
        );
      }

      const mappedResult = mapBackendEnvironmentAnalysisResult(payload);
      if (mappedResult) {
        return mappedResult;
      }
      return {
        hazards: [],
        model: 'backend-environment-fallback',
        objects: [],
        obstacles: [],
        provider: 'backend',
        recommendedAction: '',
        riskLevel: 'none',
        spokenAlert: getEnvironmentUnavailableFallback(normalizedLanguage),
        summary: getEnvironmentUnavailableFallback(normalizedLanguage),
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }

      lastError = toEnvironmentBackendError(error, normalizedLanguage);
    }

    if (attempt === 0) {
      await delayWithSignal(retryDelayMs, options.signal);
    }
  }

  if (lastError?.code === 'invalid_response' || lastError?.code === 'request_failed') {
    return {
      hazards: [],
      model: 'backend-environment-fallback',
      objects: [],
      obstacles: [],
      provider: 'backend',
      recommendedAction: '',
      riskLevel: 'none',
      spokenAlert: getEnvironmentUnavailableFallback(normalizedLanguage),
      summary: getEnvironmentUnavailableFallback(normalizedLanguage),
    };
  }

  throw (
    lastError ??
    new VisionApiError('invalid_response', getEnvironmentAnalysisFailureMessage(normalizedLanguage))
  );
}

export async function analyzeEnvironment(
  base64Image: string,
  options: AnalyzeEnvironmentOptions
): Promise<VisionEnvironmentAnalysisResult> {
  const normalizedLanguage = normalizeVisionLanguage(options.language);
  let lastInvalidResponseError: VisionApiError | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { model, text } = await requestGeminiVisionContent({
      base64: base64Image,
      generationConfig: {
        maxOutputTokens: 512,
        temperature: 0,
      },
      mimeType: options.mimeType ?? 'image/jpeg',
      prompt:
        attempt === 0
          ? buildAnalyzeEnvironmentPrompt(options.userProfile, normalizedLanguage)
          : buildAnalyzeEnvironmentRetryPrompt(options.userProfile, normalizedLanguage),
      signal: options.signal,
      systemInstruction: FLASH_ENVIRONMENT_ANALYSIS_SYSTEM_PROMPT,
    });
    const parsedResult = parseEnvironmentAnalysisResponse(text);
    const normalizedResult = normalizeEnvironmentAnalysisResult(parsedResult);

    if (normalizedResult) {
      return {
        ...normalizedResult,
        model,
        provider: 'gemini',
      };
    }

    lastInvalidResponseError = new VisionApiError(
      'invalid_response',
      getEnvironmentAnalysisFailureMessage(normalizedLanguage)
    );
  }

  throw (
    lastInvalidResponseError ??
    new VisionApiError('invalid_response', getEnvironmentAnalysisFailureMessage(normalizedLanguage))
  );
}

export const extractTextFromImage = performOCR;
