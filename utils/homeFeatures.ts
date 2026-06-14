import type { VoiceCommandNavigationAction } from '@/hooks/useVoiceCommandNavigation';
import type { TranslationOptions } from '@/i18n';
import type { AppLanguage } from '@/stores/settingsStore';

type Translate = (key: string, options?: TranslationOptions) => string;

export type HomeFeatureLabels = {
  call: string;
  emergency: string;
  expiry: string;
  history: string;
  navigate: string;
  objectAnalysis: string;
  pairing: string;
  readText: string;
  settings: string;
  voiceAssistant: string;
};

export type HomeFeatureButtonAccent =
  | 'history'
  | 'info'
  | 'neutral'
  | 'primary'
  | 'success'
  | 'warning';

export type HomeFeatureButton = {
  accent: HomeFeatureButtonAccent;
  description: string;
  icon: string;
  id:
    | 'call'
    | 'expiry'
    | 'history'
    | 'navigate'
    | 'object-analysis'
    | 'read-text'
    | 'settings';
  label: string;
  onPress: () => void | Promise<void>;
};

type HomeFeatureHandlers = {
  openAssistantCall: () => void | Promise<void>;
  openExpiryDetection: () => void | Promise<void>;
  openHistory: () => void | Promise<void>;
  openNavigation: () => void | Promise<void>;
  openObjectAnalysis: () => void | Promise<void>;
  openReadText: () => void | Promise<void>;
  openSettings: () => void | Promise<void>;
  openVoiceAssistant: () => void | Promise<void>;
  triggerSos: (triggerSource: 'button' | 'voice') => void | Promise<void>;
};

export function createHomeFeatureLabels(t: Translate): HomeFeatureLabels {
  return {
    call: t('home.callAssistant'),
    emergency: t('emergency.title'),
    expiry: t('expiry.title'),
    history: t('home.recentActivity'),
    navigate: t('navigation.title'),
    objectAnalysis: t('scene.title'),
    pairing: t('pairing.title'),
    readText: t('ocr.title'),
    settings: t('settings.title'),
    voiceAssistant: 'VisioGuard',
  };
}

export function buildBlindHandsFreeHelpPrompt(
  language: AppLanguage,
  labels: HomeFeatureLabels
): string {
  switch (language) {
    case 'ar':
      return `اضغط مطولاً على زر الميكروفون الرئيسي وقل ${labels.navigate}، ${labels.readText}، ${labels.objectAnalysis}، ${labels.voiceAssistant}، ${labels.expiry}، ${labels.call}، ${labels.settings}، ${labels.history}، أو ${labels.emergency}، ثم ارفع إصبعك.`;
    case 'en':
      return `Hold the main microphone button and say ${labels.readText}, ${labels.objectAnalysis}, GPS, ${labels.expiry}, VisioGuard, ${labels.call}, ${labels.settings}, ${labels.history}, or ${labels.emergency}. Release to open it.`;
    default:
      return `Maintenez le bouton microphone principal et dites ${labels.readText}, ${labels.objectAnalysis}, GPS, ${labels.expiry}, VisioGuard, ${labels.call}, ${labels.settings}, ${labels.history}, ou ${labels.emergency}, puis relachez.`;
  }
}

function buildOpeningConfirmation(language: AppLanguage, label: string): string {
  switch (language) {
    case 'ar':
      return `جارٍ فتح ${label}.`;
    case 'en':
      return `Opening ${label}.`;
    default:
      return `Ouverture de ${label}.`;
  }
}

function buildStartingConfirmation(language: AppLanguage, label: string): string {
  switch (language) {
    case 'ar':
      return `جارٍ بدء ${label}.`;
    case 'en':
      return `Starting ${label}.`;
    default:
      return `Demarrage de ${label}.`;
  }
}

function buildEmergencyConfirmation(language: AppLanguage): string {
  switch (language) {
    case 'ar':
      return 'جارٍ تشغيل الطوارئ.';
    case 'en':
      return 'Starting emergency assistance.';
    default:
      return "Activation de l'urgence.";
  }
}

function buildSettingsButtonDescription(language: AppLanguage): string {
  switch (language) {
    case 'ar':
      return 'افتح الإعدادات واتصال المساعد.';
    case 'en':
      return 'Open settings and assistant connection.';
    default:
      return 'Ouvrir les reglages et la connexion assistant.';
  }
}

export function buildLowVisionHomeFeatureButtons(
  t: Translate,
  language: AppLanguage,
  labels: HomeFeatureLabels,
  handlers: HomeFeatureHandlers
): HomeFeatureButton[] {
  return [
    {
      id: 'read-text',
      icon: 'file-alt',
      label: labels.readText,
      description: t('ocr.readAloud'),
      accent: 'success',
      onPress: handlers.openReadText,
    },
    {
      id: 'object-analysis',
      icon: 'search',
      label: labels.objectAnalysis,
      description: t('scene.liveModeActive'),
      accent: 'warning',
      onPress: handlers.openObjectAnalysis,
    },
    {
      id: 'expiry',
      icon: 'calendar-check',
      label: labels.expiry,
      description: t('expiry.liveModeActive'),
      accent: 'warning',
      onPress: handlers.openExpiryDetection,
    },
    {
      id: 'navigate',
      icon: 'route',
      label: labels.navigate,
      description: t('navigation.startNavigation'),
      accent: 'info',
      onPress: handlers.openNavigation,
    },
    {
      id: 'call',
      icon: 'phone-alt',
      label: labels.call,
      description: t('assist.title'),
      accent: 'primary',
      onPress: handlers.openAssistantCall,
    },
    {
      id: 'history',
      icon: 'history',
      label: labels.history,
      description: t('dashboard.history'),
      accent: 'history',
      onPress: handlers.openHistory,
    },
    {
      id: 'settings',
      icon: 'cog',
      label: labels.settings,
      description: buildSettingsButtonDescription(language),
      accent: 'neutral',
      onPress: handlers.openSettings,
    },
  ];
}

export function buildHomeVoiceCommandActions(
  language: AppLanguage,
  labels: HomeFeatureLabels,
  handlers: HomeFeatureHandlers
): VoiceCommandNavigationAction[] {
  return [
    {
      id: 'navigate',
      confirmation: buildStartingConfirmation(language, labels.navigate),
      intentAliases: ['navigate'],
      onMatch: handlers.openNavigation,
      phrases: [
        labels.navigate,
        'navigate',
        'navigation',
        'naviguer',
        'navigue',
        'open gps',
        'gps',
        'g p s',
        'open gps navigation',
        'start navigation',
        'gps navigation',
        'open navigation',
        'route guidance',
        'route',
        'directions',
        'map',
        'guidage',
        'guidage vocal',
        'guidage vocale',
        'guidage vocal a chaque pas',
        'guidage vocale a chaque pas',
        'guidage pas a pas',
        'chemin',
        'aller',
        'navigation gps',
        'navigation pas a pas',
        'itineraire',
        'trajet',
        'voice guidance',
        'turn by turn guidance',
        'step by step guidance',
        'step by step navigation',
        'activer le guidage vocal',
        'activer le guidage vocale',
        'activer le guidage vocal a chaque pas',
        'activer le guidage vocale a chaque pas',
        'demarrer la navigation',
        'demarrer le guidage vocal',
        'demarrer le guidage vocale',
        'ouvrir la navigation',
      ],
    },
    {
      id: 'voice-assistant',
      confirmation: buildOpeningConfirmation(language, labels.voiceAssistant),
      intentAliases: ['voice_assistant'],
      onMatch: handlers.openVoiceAssistant,
      phrases: [
        labels.voiceAssistant,
        'visionassist',
        'vision assist',
        'vision assistant',
        'open visionassist',
        'open vision assist',
        'open vision assistant',
        'talk to visionassist',
        'talk to vision assist',
        'talk to vision assistant',
        'speak to visionassist',
        'speak to vision assist',
        'speak to vision assistant',
        'talk to visioguard',
        'talk to visio guard',
        'speak to visioguard',
        'speak to visio guard',
        'visioguard',
        'visio guard',
        'voice assistant',
        'open voice assistant',
        'assistant vocal',
        'assistance vocale',
        'parler a visionassist',
        'parler a vision assist',
        'parler a vision assistant',
        'ouvrir visionassist',
        'ouvrir vision assist',
        'ouvrir vision assistant',
        'ouvre visionassist',
        'ouvre vision assist',
        'ouvre vision assistant',
        'lancer visionassist',
        'lancer vision assist',
        'lancer vision assistant',
        'lance visionassist',
        'lance vision assist',
        'lance vision assistant',
        'parler a visioguard',
        'parler a visio guard',
        'ouvrir visioguard',
        'ouvrir visio guard',
        'ouvre visioguard',
        'ouvre visio guard',
        'ouvrir l assistant vocal',
        'ouvre l assistant vocal',
        'lancer visioguard',
        'lance visioguard',
      ],
    },
    {
      id: 'ocr',
      confirmation: buildOpeningConfirmation(language, labels.readText),
      intentAliases: ['ocr'],
      onMatch: handlers.openReadText,
      phrases: [
        labels.readText,
        'text',
        'tex',
        'txt',
        'read',
        'read text',
        'ocr',
        'scan text',
        'open read text',
        'text reading',
        'texte',
        'lire',
        'lire le texte',
        'lecture de texte',
      ],
    },
    {
      id: 'vision',
      confirmation: buildStartingConfirmation(language, labels.objectAnalysis),
      intentAliases: ['scene', 'object_analysis', 'environment'],
      onMatch: handlers.openObjectAnalysis,
      phrases: [
        labels.objectAnalysis,
        'object',
        'objects',
        'scene',
        'environment',
        'analyze object',
        'analyze objects',
        'analyze environment',
        'object analysis',
        'open object analysis',
        'environment analysis',
        'surroundings',
        'objet',
        'objets',
        'environnement',
        'analyse objet',
        'analyse des objets',
        'analyse environnement',
        "analyse de l'environnement",
        "analyser l'environnement",
        'analyser environnement',
        'decris la scene',
        'decrire la scene',
        'description de la scene',
        "decris l'environnement",
        "decrire l'environnement",
        "description de l'environnement",
        'decris ce quil y a devant moi',
        'qu y a t il devant moi',
        'decris devant moi',
        'describe the scene',
        'describe the environment',
        'description of the scene',
        'what is in front of me',
        'whats in front of me',
      ],
    },
    {
      id: 'pairing',
      confirmation: buildOpeningConfirmation(language, labels.settings),
      onMatch: handlers.openSettings,
      phrases: [
        labels.pairing,
        labels.settings,
        'settings',
        'open settings',
        'pairing',
        'open pairing',
        'assistant connection',
        'manage assistant connection',
        'parametres',
        'reglages',
      ],
    },
    {
      id: 'expiry',
      confirmation: buildOpeningConfirmation(language, labels.expiry),
      intentAliases: ['expiry'],
      onMatch: handlers.openExpiryDetection,
      phrases: [
        labels.expiry,
        'date',
        'dates',
        'expiry',
        'expire',
        'expiration',
        'check',
        'check expiration date',
        'check expiry date',
        'expiration date',
        'expiry date',
        'check date',
        'date check',
        'check dates',
        'verify date',
        'verify the date',
        'verify expiry date',
        'verify expiration date',
        'date expiration',
        'verifie la date',
        'verifie les dates',
        'verifie date',
        'verifier la date',
        'verifier les dates',
        'verifier la date de peremption',
        'verife la date',
        'verife le date',
        'date de peremption',
        'date dexpiration',
        'date d expiration',
        'date limite',
        'date limite de consommation',
        'peremption',
        'dlc',
        'dlu',
      ],
    },
    {
      id: 'call',
      confirmation: buildOpeningConfirmation(language, labels.call),
      intentAliases: ['help'],
      onMatch: handlers.openAssistantCall,
      phrases: [
        labels.call,
        'call assistant',
        'call my assistant',
        'contact assistant',
        'open live assistance',
        'get help',
        'appelle mon assistant',
        'appeler mon assistant',
        'appeler l assistant',
        'appel assistant',
        'contacte mon assistant',
        'assistant en direct',
        'assistance en direct',
      ],
    },
    {
      id: 'history',
      confirmation: buildOpeningConfirmation(language, labels.history),
      onMatch: handlers.openHistory,
      phrases: [
        labels.history,
        'history',
        'open history',
        'recent activity',
        'historique',
        'activite recente',
      ],
    },
    {
      id: 'settings',
      confirmation: buildOpeningConfirmation(language, labels.settings),
      onMatch: handlers.openSettings,
      phrases: [
        labels.settings,
        'settings',
        'open settings',
        'parametres',
        'reglages',
      ],
    },
    {
      id: 'emergency',
      confirmation: buildEmergencyConfirmation(language),
      intentAliases: ['hazard'],
      onMatch: () => handlers.triggerSos('voice'),
      phrases: [
        labels.emergency,
        'emergency',
        'sos',
        'help me',
        'urgence',
        'aide urgente',
      ],
    },
  ];
}
