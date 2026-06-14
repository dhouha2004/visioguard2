import { useIsFocused } from '@react-navigation/native';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useMemo, useState, type ComponentProps } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CameraHomeBackdrop } from '@/components/CameraHomeBackdrop';
import { useHomeFeatureHandlers } from '@/hooks/useHomeFeatureHandlers';
import { useLanguage } from '@/i18n/LanguageContext';
import { useVoiceCommandNavigation } from '@/hooks/useVoiceCommandNavigation';
import { api } from '@/services/apiClient';
import { hapticFeedback, speak, stopSpeaking } from '@/services/accessibility';
import { useSettingsStore, type AppLanguage, type UserSettings } from '@/stores/settingsStore';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import {
  getLowVisionPalette,
  getLowVisionVisualScale,
  withAlpha,
} from '@/utils/lowVisionTheme';
import {
  buildHomeVoiceCommandActions,
  createHomeFeatureLabels,
  type HomeFeatureButton,
  type HomeFeatureLabels,
} from '@/utils/homeFeatures';

type VoiceCommandButtonState = 'idle' | 'listening' | 'processing';

type DisplayActionButton = {
  accent: HomeFeatureButton['accent'];
  description: string;
  icon: ComponentProps<typeof FontAwesome5>['name'];
  id:
    | 'call'
    | 'expiry'
    | 'navigate'
    | 'object-analysis'
    | 'pairing'
    | 'read-text'
    | 'settings'
    | 'voice-assistant';
  label: string;
  onPress: () => void | Promise<void>;
  secondaryLabel?: string;
  spokenFeedback: string;
};

type LowVisionCopy = {
  audioFeedbackHint: string;
  closeMenuHint: string;
  closeMenuLabel: string;
  lastCommandLabel: string;
  menuButtonHint: string;
  menuButtonLabel: string;
  menuTitle: string;
  quickAccessTitle: string;
  repeatGuidanceHint: string;
  repeatGuidanceLabel: string;
  settingsHint: string;
  voiceSectionHint: string;
  voiceSectionTitle: string;
};

function createLowVisionCopy(language: AppLanguage, ttsEnabled: boolean): LowVisionCopy {
  switch (language) {
    case 'ar':
      return {
        audioFeedbackHint: ttsEnabled
          ? 'تم تفعيل الملاحظات الصوتية للازرار.'
          : 'فعّل القراءة الصوتية من الاعدادات لسماع الازرار.',
        closeMenuHint: 'يغلق القائمة ويعيدك الى الشاشة الرئيسية.',
        closeMenuLabel: 'اغلاق القائمة',
        lastCommandLabel: 'اخر امر',
        menuButtonHint: 'يفتح قائمة بسيطة للمساعدة المباشرة والاعدادات.',
        menuButtonLabel: 'فتح القائمة',
        menuTitle: 'القائمة',
        quickAccessTitle: 'الوصول السريع',
        repeatGuidanceHint: 'يعيد قراءة الحالة الحالية والاختصارات الصوتية المتاحة.',
        repeatGuidanceLabel: 'اعادة التوجيه',
        settingsHint: 'يفتح الاعدادات وخيارات التباين واتصال المساعد.',
        voiceSectionHint:
          'اضغط مطولا على الميكروفون للاجراءات السريعة. استخدم القائمة للمساعدة المباشرة والاعدادات، واضغط ثلاث مرات للاتصال بالمساعد المرتبط.',
        voiceSectionTitle: 'اختصارات صوتية',
      };
    case 'en':
      return {
        audioFeedbackHint: ttsEnabled
          ? 'Spoken button feedback is on.'
          : 'Turn on Text-to-Speech in Settings for spoken button feedback.',
        closeMenuHint: 'Closes the menu and returns to the home screen.',
        closeMenuLabel: 'Close menu',
        lastCommandLabel: 'Last command',
        menuButtonHint: 'Opens a simple menu for Live Assistance and Settings.',
        menuButtonLabel: 'Open menu',
        menuTitle: 'Menu',
        quickAccessTitle: 'Quick access',
        repeatGuidanceHint:
          'Reads the current status and the available voice shortcuts again.',
        repeatGuidanceLabel: 'Repeat guidance',
        settingsHint: 'Open settings, contrast options, and assistant connection.',
        voiceSectionHint:
          'Hold the microphone for quick actions. Use the menu for Live Assistance and Settings, and triple tap anywhere for an emergency call with your linked assistant.',
        voiceSectionTitle: 'Voice shortcuts',
      };
    default:
      return {
        audioFeedbackHint: ttsEnabled
          ? 'Le retour vocal des boutons est actif.'
          : 'Activez la lecture vocale dans les reglages pour entendre les boutons.',
        closeMenuHint: 'Ferme le menu et revient a l accueil.',
        closeMenuLabel: 'Fermer le menu',
        lastCommandLabel: 'Derniere commande',
        menuButtonHint: 'Ouvre un menu simple pour l assistance en direct et les reglages.',
        menuButtonLabel: 'Ouvrir le menu',
        menuTitle: 'Menu',
        quickAccessTitle: 'Acces rapide',
        repeatGuidanceHint:
          'Relit l etat actuel et les raccourcis vocaux disponibles.',
        repeatGuidanceLabel: 'Repeter le guidage',
        settingsHint: 'Ouvrir les reglages, le contraste et la connexion assistant.',
        voiceSectionHint:
          'Maintenez le microphone pour les actions rapides. Le menu donne acces a l assistance en direct et aux reglages, et une triple pression n importe ou lance un appel d urgence avec l assistant lie.',
        voiceSectionTitle: 'Raccourcis vocaux',
      };
  }
}

function buildVoiceCommandButtonTitle(
  language: AppLanguage,
  state: VoiceCommandButtonState
): string {
  if (state === 'processing') {
    switch (language) {
      case 'ar':
        return 'جار تحليل الامر';
      case 'en':
        return 'Analyzing command';
      default:
        return 'Analyse de la commande';
    }
  }

  if (state === 'listening') {
    switch (language) {
      case 'ar':
        return 'ارفع اصبعك لتشغيل الامر';
      case 'en':
        return 'Release to run the command';
      default:
        return 'Relachez pour lancer la commande';
    }
  }

  switch (language) {
    case 'ar':
      return 'اضغط مطولا للتحدث';
    case 'en':
      return 'Hold to speak a command';
    default:
      return 'Maintenez pour dire une commande';
  }
}

function buildVoiceCommandButtonHint(
  language: AppLanguage,
  state: VoiceCommandButtonState
): string {
  if (state === 'processing') {
    switch (language) {
      case 'ar':
        return 'يرجى الانتظار بينما تتم معالجة الامر.';
      case 'en':
        return 'Please wait while your command is processed.';
      default:
        return 'Patientez pendant le traitement de votre commande.';
    }
  }

  if (state === 'listening') {
    switch (language) {
      case 'ar':
        return 'قل اسم الميزة فقط ثم ارفع اصبعك.';
      case 'en':
        return 'Say only the app command, then release.';
      default:
        return 'Dites seulement la commande, puis relachez.';
    }
  }

  switch (language) {
    case 'ar':
      return 'ابق اصبعك على الزر وقل امرا مثل قراءة النص او الملاحة GPS.';
    case 'en':
      return 'Keep the button pressed and say a shortcut like Read Text or GPS Navigation.';
    default:
      return 'Gardez le bouton appuye et dites par exemple lire le texte ou navigation GPS.';
  }
}

function buildOpeningFeedback(language: AppLanguage, label: string): string {
  switch (language) {
    case 'ar':
      return `جار فتح ${label}.`;
    case 'en':
      return `Opening ${label}.`;
    default:
      return `Ouverture de ${label}.`;
  }
}

function buildGuidanceMessage(
  statusMessage: string,
  helpPrompt: string,
  emergencyHint: string
): string {
  return `${statusMessage}. ${helpPrompt} ${emergencyHint}`;
}

function buildLowVisionHandsFreeHelpPrompt(
  language: AppLanguage,
  labels: HomeFeatureLabels
): string {
  switch (language) {
    case 'ar':
      return 'اضغط مطولا على الميكروفون وقل نص، تحليل، GPS، تاريخ، مساعد صوتي، اعدادات، مساعدة، او طوارئ، ثم ارفع اصبعك.';
    case 'en':
      return `Hold the microphone and say ${labels.readText}, ${labels.objectAnalysis}, GPS, ${labels.expiry}, VisioGuard, ${labels.settings}, ${labels.call}, or ${labels.emergency}. Release to open it.`;
    default:
      return `Maintenez le microphone et dites ${labels.readText}, ${labels.objectAnalysis}, GPS, ${labels.expiry}, VisioGuard, ${labels.settings}, ${labels.call}, ou ${labels.emergency}, puis relachez.`;
  }
}

function buildGreetingName(fullName: string | null, email: string | null): string | null {
  const normalizedFullName = fullName?.trim();
  if (normalizedFullName) {
    return normalizedFullName.split(/\s+/)[0] ?? normalizedFullName;
  }

  const emailName = email?.trim().split('@')[0]?.replace(/[._-]+/g, ' ').trim();
  if (emailName) {
    return emailName.split(/\s+/)[0] ?? emailName;
  }

  return null;
}

function resolveAccentColor(
  accent: DisplayActionButton['accent'],
  palette: ReturnType<typeof getLowVisionPalette>,
  highContrast: boolean
): string {
  switch (accent) {
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'info':
      return palette.info;
    case 'history':
      return palette.history;
    case 'neutral':
      return palette.borderStrong;
    case 'primary':
      return palette.primary;
    default:
      return highContrast ? '#7CB7FF' : '#86A9FF';
  }
}

export default function LowVisionHome() {
  const { setLanguage, t } = useLanguage();
  const isFocused = useIsFocused();
  const language = useSettingsStore((state) => state.settings.language);
  const userProfile = useSettingsStore((state) => state.settings.mode);
  const fullName = useSettingsStore((state) => state.fullName);
  const email = useSettingsStore((state) => state.email);
  const fontScale = useSettingsStore((state) => state.settings.font_scale);
  const highContrast = useSettingsStore((state) => state.settings.high_contrast);
  const colorTheme = useSettingsStore((state) => state.settings.color_theme);
  const hapticsEnabled = useSettingsStore((state) => state.settings.haptics_enabled);
  const ttsEnabled = useSettingsStore((state) => state.settings.tts_enabled);
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const [menuVisible, setMenuVisible] = useState(false);
  const { height, width } = useWindowDimensions();
  const {
    openAssistantCall,
    openExpiryDetection,
    openNavigation,
    openObjectAnalysis,
    openReadText,
    openSettings,
    openVoiceAssistant,
    triggerSos,
  } = useHomeFeatureHandlers({
    historyRoute: '/malvoyant/history',
    language,
    userProfile,
  });

  const visualScale = getLowVisionVisualScale(fontScale);
  const palette = getLowVisionPalette(highContrast, colorTheme);
  const copy = useMemo(() => createLowVisionCopy(language, ttsEnabled), [language, ttsEnabled]);
  const greetingName = useMemo(() => buildGreetingName(fullName, email), [email, fullName]);
  const greetingText = useMemo(
    () => (greetingName ? t('home.greeting', { name: greetingName }) : t('home.title')),
    [greetingName, t]
  );
  const voiceCommandLabels = useMemo(() => createHomeFeatureLabels(t), [t]);
  const handsFreeHelpPrompt = useMemo(
    () => buildLowVisionHandsFreeHelpPrompt(language, voiceCommandLabels),
    [language, voiceCommandLabels]
  );
  const voiceCommandActions = useMemo(
    () =>
      buildHomeVoiceCommandActions(language, voiceCommandLabels, {
        openAssistantCall,
        openExpiryDetection,
        openHistory: async () => {},
        openNavigation,
        openObjectAnalysis,
        openReadText,
        openSettings,
        openVoiceAssistant,
        triggerSos,
      }).filter((action) => action.id !== 'history'),
    [
      language,
      openAssistantCall,
      openExpiryDetection,
      openNavigation,
      openObjectAnalysis,
      openReadText,
      openSettings,
      openVoiceAssistant,
      triggerSos,
      voiceCommandLabels,
    ]
  );
  const voiceNavigation = useVoiceCommandNavigation({
    commands: voiceCommandActions,
    enabled: isFocused,
    helpPrompt: handsFreeHelpPrompt,
    language,
    mode: 'manual',
  });

  const voiceCommandButtonState: VoiceCommandButtonState = voiceNavigation.isProcessing
    ? 'processing'
    : voiceNavigation.isListening
      ? 'listening'
      : 'idle';
  const voiceCommandButtonTitle = useMemo(
    () => buildVoiceCommandButtonTitle(language, voiceCommandButtonState),
    [language, voiceCommandButtonState]
  );
  const voiceCommandButtonHint = useMemo(
    () => buildVoiceCommandButtonHint(language, voiceCommandButtonState),
    [language, voiceCommandButtonState]
  );
  const voiceButtonColor = voiceNavigation.error
    ? palette.danger
    : voiceNavigation.isProcessing
      ? palette.warning
      : voiceNavigation.isListening
        ? palette.success
        : palette.primary;
  const voiceButtonIcon: ComponentProps<typeof FontAwesome5>['name'] = voiceNavigation.error
    ? 'exclamation-circle'
    : voiceNavigation.isProcessing
      ? 'wave-square'
      : 'microphone';
  const voiceCommandAccessibilityHint =
    voiceNavigation.isListening || voiceNavigation.isProcessing
      ? voiceCommandButtonHint
      : handsFreeHelpPrompt;
  const isWideLayout = width >= 920;
  const menuPanelMaxHeight = Math.min(620, height * 0.82);
  const displayButtons = useMemo<DisplayActionButton[]>(
    () => [
      {
        id: 'read-text',
        icon: 'file-alt',
        label: t('home.readText'),
        description: t('ocr.readAloud'),
        accent: 'success',
        onPress: openReadText,
        spokenFeedback: buildOpeningFeedback(language, t('home.readText')),
      },
      {
        id: 'object-analysis',
        icon: 'search',
        label: t('scene.title'),
        description: t('scene.liveModeActive'),
        accent: 'warning',
        onPress: openObjectAnalysis,
        spokenFeedback: buildOpeningFeedback(language, t('scene.title')),
      },
      {
        id: 'expiry',
        icon: 'calendar-check',
        label: t('expiry.title'),
        description: t('expiry.liveModeActive'),
        accent: 'warning',
        onPress: openExpiryDetection,
        spokenFeedback: buildOpeningFeedback(language, t('expiry.title')),
      },
      {
        id: 'navigate',
        icon: 'route',
        label: t('navigation.title'),
        description: t('navigation.startNavigation'),
        accent: 'info',
        onPress: openNavigation,
        spokenFeedback: buildOpeningFeedback(language, t('navigation.title')),
      },
      {
        id: 'call',
        icon: 'phone-alt',
        label: t('home.callAssistant'),
        description: t('assist.preparingCall'),
        accent: 'primary',
        onPress: openAssistantCall,
        spokenFeedback: buildOpeningFeedback(language, t('home.callAssistant')),
      },
      {
        id: 'voice-assistant',
        icon: 'microphone',
        label: 'VisioGuard',
        secondaryLabel: 'VisionChat',
        description: t('home.speakToVisioGuard'),
        accent: 'primary',
        onPress: openVoiceAssistant,
        spokenFeedback: buildOpeningFeedback(language, 'VisioGuard'),
      },
    ],
    [
      language,
      openAssistantCall,
      openExpiryDetection,
      openNavigation,
      openObjectAnalysis,
      openReadText,
      openVoiceAssistant,
      t,
    ]
  );
  const persistSettings = useCallback(
    async (partial: Partial<UserSettings>) => {
      updateSettings(partial);

      try {
        await api.patch('/users/me/settings', partial);
      } catch {
        // Offline updates still apply locally.
      }
    },
    [updateSettings]
  );
  const openPairingConnection = useCallback(() => {
    router.push('/pairing' as any);
  }, []);
  const handleQuickToggle = useCallback(
    async (
      key: 'haptics_enabled' | 'high_contrast' | 'private_mode' | 'tts_enabled',
      value: boolean
    ) => {
      await hapticFeedback('light');
      await persistSettings({ [key]: value } as Partial<UserSettings>);
    },
    [persistSettings]
  );
  const handleQuickLanguageChange = useCallback(
    async (nextLanguage: AppLanguage) => {
      if (nextLanguage === language) {
        return;
      }

      await hapticFeedback('medium');
      await setLanguage(nextLanguage);

      try {
        await api.patch('/users/me/settings', { language: nextLanguage });
      } catch {
        // Offline updates still apply locally.
      }
    },
    [language, setLanguage]
  );
  const handleFontScaleChange = useCallback(
    async (direction: 'decrease' | 'increase') => {
      const delta = direction === 'increase' ? 0.15 : -0.15;
      const nextFontScale = Number(Math.max(1, Math.min(fontScale + delta, 1.8)).toFixed(2));

      if (nextFontScale === fontScale) {
        return;
      }

      await hapticFeedback('light');
      await persistSettings({ font_scale: nextFontScale });
    },
    [fontScale, persistSettings]
  );
  const quickToggleItems = useMemo(
    () => [
      {
        description: t('settings.tts', { defaultValue: 'Text-to-Speech' }),
        helper: t('menu.quickTtsHelper', {
          defaultValue: 'Speak labels and responses aloud',
        }),
        id: 'tts_enabled' as const,
        value: ttsEnabled,
      },
      {
        description: t('settings.highContrast'),
        helper: t('menu.quickContrastHelper', {
          defaultValue: 'Boost visibility for text and controls',
        }),
        id: 'high_contrast' as const,
        value: highContrast,
      },
      {
        description: t('settings.haptics'),
        helper: t('menu.quickHapticsHelper', {
          defaultValue: 'Vibrate for confirmations and taps',
        }),
        id: 'haptics_enabled' as const,
        value: hapticsEnabled,
      },
    ],
    [hapticsEnabled, highContrast, t, ttsEnabled]
  );
  const languageOptions = useMemo<AppLanguage[]>(() => ['fr', 'en', 'ar'], []);
  const menuActions = useMemo<DisplayActionButton[]>(
    () => [
      {
        id: 'call',
        icon: 'phone-alt',
        label: t('assist.title'),
        description: t('assist.preparingCall'),
        accent: 'primary',
        onPress: openAssistantCall,
        spokenFeedback: buildOpeningFeedback(language, t('assist.title')),
      },
      {
        id: 'pairing',
        icon: 'link',
        label: t('pairing.manageConnection', {
          defaultValue: 'Manage Connection',
        }),
        description: t('pairing.connectSubtitle', {
          defaultValue: 'Connect or manage your assistant link',
        }),
        accent: 'info',
        onPress: openPairingConnection,
        spokenFeedback: buildOpeningFeedback(
          language,
          t('pairing.manageConnection', {
            defaultValue: 'Manage Connection',
          })
        ),
      },
      {
        id: 'settings',
        icon: 'cog',
        label: t('settings.title'),
        description: copy.settingsHint,
        accent: 'neutral',
        onPress: openSettings,
        spokenFeedback: buildOpeningFeedback(language, t('settings.title')),
      },
    ],
    [copy.settingsHint, language, openAssistantCall, openPairingConnection, openSettings, t]
  );
  const voiceAssistantAction = useMemo<DisplayActionButton | null>(
    () => displayButtons.find((action) => action.id === 'voice-assistant') ?? null,
    [displayButtons]
  );
  const gridButtons = useMemo(
    () => displayButtons.filter((action) => action.id !== 'voice-assistant'),
    [displayButtons]
  );
  const actionRows = useMemo<Array<Array<DisplayActionButton | null>>>(() => {
    const rows: Array<Array<DisplayActionButton | null>> = [];

    for (let index = 0; index < gridButtons.length; index += 2) {
      rows.push([gridButtons[index] ?? null, gridButtons[index + 1] ?? null]);
    }

    return rows;
  }, [gridButtons]);

  const toggleAccessibleVoiceInteraction = useCallback(async () => {
    if (voiceNavigation.isListening) {
      await voiceNavigation.stopPushToTalk();
      return;
    }

    await voiceNavigation.startPushToTalk();
  }, [
    voiceNavigation.isListening,
    voiceNavigation.startPushToTalk,
    voiceNavigation.stopPushToTalk,
  ]);

  const announceAction = useCallback(
    (message: string) => {
      if (!ttsEnabled) {
        return;
      }

      stopSpeaking();
      void speak(message, language);
    },
    [language, ttsEnabled]
  );

  const handleActionPress = useCallback(
    async (action: DisplayActionButton) => {
      announceAction(action.spokenFeedback);
      await action.onPress();
    },
    [announceAction]
  );

  const openMenu = useCallback(() => {
    void hapticFeedback('light');
    setMenuVisible(true);
  }, []);

  const closeMenu = useCallback(() => {
    setMenuVisible(false);
  }, []);

  const handleMenuActionPress = useCallback(
    async (action: DisplayActionButton) => {
      closeMenu();
      await handleActionPress(action);
    },
    [closeMenu, handleActionPress]
  );
  const voiceAssistantAccent = voiceAssistantAction
    ? resolveAccentColor(voiceAssistantAction.accent, palette, highContrast)
    : palette.primary;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: palette.background }]}>
      <CameraHomeBackdrop />
      <View pointerEvents="none" style={[styles.cameraTint, { backgroundColor: palette.overlay }]} />

      <ScrollView
        contentContainerStyle={styles.screenScrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.screen}>
        <View style={styles.topNavShell}>
          <View
            style={[
              styles.topNav,
              isWideLayout ? styles.topNavWide : null,
              {
                backgroundColor: palette.surface,
                borderColor: palette.borderStrong,
              },
            ]}
          >
            <View style={styles.topNavContent}>
              <View style={styles.topNavInfoColumn}>
                <Text
                  accessibilityRole="header"
                  numberOfLines={1}
                  style={[
                    styles.topNavTitle,
                    {
                      color: palette.textPrimary,
                      fontSize: Math.min(24, 20 * visualScale),
                      lineHeight: Math.min(28, 23 * visualScale),
                    },
                  ]}
                >
                  {greetingText}
                </Text>
              </View>

              <TouchableOpacity
                style={[
                  styles.topNavActionCard,
                  {
                    backgroundColor: withAlpha(palette.primary, '14'),
                    borderColor: withAlpha(palette.primary, '34'),
                  },
                ]}
                onPress={openMenu}
                activeOpacity={0.88}
                accessibilityRole="button"
                accessibilityLabel={copy.menuButtonLabel}
                accessibilityHint={copy.menuButtonHint}
                accessibilityState={{ expanded: menuVisible }}
              >
                <FontAwesome5 name="bars" size={18} color={palette.primary} />
              </TouchableOpacity>
            </View>
          </View>
        </View>

        <View style={styles.mainContent}>
          <View style={[styles.contentInner, isWideLayout ? styles.contentInnerWide : null]}>
            <View style={styles.voiceStage}>
              <View
                style={[
                  styles.voiceShell,
                  {
                    borderColor: withAlpha(voiceButtonColor, '34'),
                  },
                ]}
              >
                <View
                  style={[
                    styles.voiceAura,
                    {
                      backgroundColor: withAlpha(voiceButtonColor, '18'),
                    },
                  ]}
                />
                <TouchableOpacity
                  style={[
                    styles.voiceShortcutButton,
                    {
                      backgroundColor: voiceButtonColor,
                      shadowColor: voiceButtonColor,
                    },
                    voiceNavigation.isListening ? styles.voiceShortcutButtonListening : null,
                    voiceNavigation.isProcessing ? styles.voiceShortcutButtonBusy : null,
                  ]}
                  onPressIn={() => void voiceNavigation.startPushToTalk()}
                  onPressOut={() => void voiceNavigation.stopPushToTalk()}
                  onAccessibilityTap={() => void toggleAccessibleVoiceInteraction()}
                  onMagicTap={() => void toggleAccessibleVoiceInteraction()}
                  activeOpacity={0.92}
                  delayPressIn={0}
                  delayPressOut={0}
                  disabled={voiceNavigation.isProcessing}
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={voiceCommandButtonTitle}
                  accessibilityHint={voiceCommandAccessibilityHint}
                  accessibilityState={{
                    busy: voiceNavigation.isProcessing,
                    disabled: voiceNavigation.isProcessing,
                  }}
                  accessibilityValue={{ text: voiceNavigation.statusMessage }}
                >
                  <View style={styles.voiceShortcutCore}>
                    <FontAwesome5 name={voiceButtonIcon} size={34} color="#071119" />
                  </View>
                </TouchableOpacity>
              </View>

              <View
                style={[
                  styles.voiceStatusCard,
                  {
                    backgroundColor: palette.card,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Text
                  numberOfLines={2}
                  style={[
                    styles.voiceStatusText,
                    {
                      color: palette.textPrimary,
                      fontSize: 16 * visualScale,
                      lineHeight: 22 * visualScale,
                    },
                  ]}
                >
                  {voiceNavigation.statusMessage}
                </Text>
              </View>

              {voiceNavigation.lastTranscript ? (
                <View
                  style={[
                    styles.voiceTranscriptPill,
                    {
                      backgroundColor: palette.card,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.voiceTranscriptText,
                      {
                        color: palette.textPrimary,
                        fontSize: 14 * visualScale,
                        lineHeight: 20 * visualScale,
                      },
                    ]}
                  >
                    {`${copy.lastCommandLabel}: ${voiceNavigation.lastTranscript}`}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.actionSection}>
              {voiceAssistantAction ? (
                <TouchableOpacity
                  style={[
                    styles.featuredVoiceAction,
                    {
                      backgroundColor: palette.card,
                      borderColor: voiceAssistantAccent,
                      shadowColor: voiceAssistantAccent,
                    },
                  ]}
                  onPress={() => void handleActionPress(voiceAssistantAction)}
                  activeOpacity={0.9}
                  accessibilityLabel={voiceAssistantAction.label}
                  accessibilityHint={voiceAssistantAction.description}
                  accessibilityRole="button"
                >
                  <View
                    style={[
                      styles.featuredVoiceActionIconWrap,
                      {
                        backgroundColor: withAlpha(voiceAssistantAccent, '18'),
                        borderColor: withAlpha(voiceAssistantAccent, '44'),
                      },
                    ]}
                  >
                    <FontAwesome5
                      name={voiceAssistantAction.icon}
                      size={32}
                      color={voiceAssistantAccent}
                    />
                  </View>

                  <View style={styles.featuredVoiceActionTextWrap}>
                    <Text
                      style={[
                        styles.featuredVoiceActionTitle,
                        {
                          color: palette.textPrimary,
                          fontSize: Math.min(22, 19 * visualScale),
                          lineHeight: Math.min(28, 24 * visualScale),
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {voiceAssistantAction.label}
                    </Text>

                    {voiceAssistantAction.secondaryLabel ? (
                      <Text
                        style={[
                          styles.featuredVoiceActionSecondaryLabel,
                          {
                            color: palette.textSecondary,
                            fontSize: Math.min(16, 14 * visualScale),
                            lineHeight: Math.min(22, 18 * visualScale),
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {voiceAssistantAction.secondaryLabel}
                      </Text>
                    ) : null}

                    <Text
                      style={[
                        styles.featuredVoiceActionDescription,
                        {
                          color: palette.textSecondary,
                          fontSize: Math.min(15, 13 * visualScale),
                          lineHeight: Math.min(21, 17 * visualScale),
                        },
                      ]}
                      numberOfLines={2}
                    >
                      {voiceAssistantAction.description}
                    </Text>
                  </View>
                </TouchableOpacity>
              ) : null}

              <View style={styles.actionStack}>
                {actionRows.map((row, rowIndex) => {
                  const rowActions = row.filter(
                    (action): action is DisplayActionButton => action !== null
                  );
                  const isSingleActionRow = rowActions.length === 1;

                  return (
                    <View
                      key={`action-row-${rowIndex}`}
                      style={[styles.actionRow, isSingleActionRow ? styles.actionRowCentered : null]}
                    >
                      {rowActions.map((action) => {
                        const accent = resolveAccentColor(action.accent, palette, highContrast);

                        return (
                          <TouchableOpacity
                            key={action.id}
                            style={[
                              styles.quickAction,
                              isSingleActionRow ? styles.quickActionSingle : null,
                              {
                                backgroundColor: palette.card,
                                borderColor: accent,
                                shadowColor: accent,
                              },
                            ]}
                            onPress={() => void handleActionPress(action)}
                            activeOpacity={0.9}
                            accessibilityLabel={action.label}
                            accessibilityHint={action.description}
                            accessibilityRole="button"
                          >
                            <View
                              style={[
                                styles.quickActionIconWrap,
                                {
                                  backgroundColor: withAlpha(accent, '18'),
                                  borderColor: withAlpha(accent, '44'),
                                },
                              ]}
                            >
                              <FontAwesome5 name={action.icon} size={30} color={accent} />
                            </View>

                            <View style={styles.quickActionTextWrap}>
                              <Text
                                style={[
                                  styles.quickActionTitle,
                                  {
                                    color: palette.textPrimary,
                                    fontSize: Math.min(20, 18 * visualScale),
                                    lineHeight: Math.min(24, 22 * visualScale),
                                  },
                                ]}
                                numberOfLines={2}
                              >
                                {action.label}
                              </Text>

                              {action.secondaryLabel ? (
                                <Text
                                  style={[
                                    styles.quickActionSecondaryLabel,
                                    {
                                      color: palette.textSecondary,
                                      fontSize: Math.min(16, 14 * visualScale),
                                      lineHeight: Math.min(22, 18 * visualScale),
                                    },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {action.secondaryLabel}
                                </Text>
                              ) : null}

                              <Text
                                style={[
                                  styles.quickActionDescription,
                                  {
                                    color: palette.textSecondary,
                                    fontSize: Math.min(14, 12.5 * visualScale),
                                    lineHeight: Math.min(19, 16 * visualScale),
                                  },
                                ]}
                                numberOfLines={2}
                              >
                                {action.description}
                              </Text>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  );
                })}
              </View>
            </View>
          </View>
        </View>
        </View>
      </ScrollView>

      <Modal animationType="fade" transparent visible={menuVisible} onRequestClose={closeMenu}>
        <View style={styles.menuOverlay}>
          <Pressable style={styles.menuBackdrop} onPress={closeMenu} accessible={false} />

          <View
            accessibilityRole="menu"
            accessibilityLabel={copy.menuTitle}
            accessibilityViewIsModal
            style={[
              styles.menuPanel,
              {
                backgroundColor: palette.surface,
                borderColor: palette.borderStrong,
                maxHeight: menuPanelMaxHeight,
              },
            ]}
          >
            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.menuScrollContent}
            >
              <View style={styles.menuHeader}>
                <Text
                  style={[
                    styles.menuTitle,
                    {
                      color: palette.textPrimary,
                      fontSize: 20 * visualScale,
                    },
                  ]}
                >
                  {copy.menuTitle}
                </Text>

                <TouchableOpacity
                  style={[
                    styles.menuCloseButton,
                    {
                      backgroundColor: palette.card,
                      borderColor: palette.border,
                    },
                  ]}
                  onPress={closeMenu}
                  activeOpacity={0.88}
                  accessibilityRole="button"
                  accessibilityLabel={copy.closeMenuLabel}
                  accessibilityHint={copy.closeMenuHint}
                >
                  <FontAwesome5 name="times" size={18} color={palette.textPrimary} />
                </TouchableOpacity>
              </View>

              <View style={styles.menuActionList}>
                {menuActions.map((action) => {
                  const accent = resolveAccentColor(action.accent, palette, highContrast);

                  return (
                    <TouchableOpacity
                      key={action.id}
                      style={[
                        styles.menuAction,
                        {
                          backgroundColor: palette.card,
                          borderColor: accent,
                        },
                      ]}
                      onPress={() => void handleMenuActionPress(action)}
                      activeOpacity={0.9}
                      accessibilityRole="menuitem"
                      accessibilityLabel={action.label}
                      accessibilityHint={action.description}
                    >
                      <View
                        style={[
                          styles.menuActionIconWrap,
                          {
                            backgroundColor: withAlpha(accent, '18'),
                            borderColor: withAlpha(accent, '44'),
                          },
                        ]}
                      >
                        <FontAwesome5 name={action.icon} size={20} color={accent} />
                      </View>

                      <View style={styles.menuActionTextWrap}>
                        <Text
                          style={[
                            styles.menuActionTitle,
                            {
                              color: palette.textPrimary,
                              fontSize: 18 * visualScale,
                            },
                          ]}
                        >
                          {action.label}
                        </Text>
                        <Text
                          style={[
                            styles.menuActionDescription,
                            {
                              color: palette.textSecondary,
                              fontSize: 14 * visualScale,
                              lineHeight: 20 * visualScale,
                            },
                          ]}
                        >
                          {action.description}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View
                style={[
                  styles.menuSectionCard,
                  {
                    backgroundColor: palette.card,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.menuSectionTitle,
                    {
                      color: palette.textPrimary,
                      fontSize: 16 * visualScale,
                    },
                  ]}
                >
                  {t('menu.quickSettingsTitle', { defaultValue: 'Quick settings' })}
                </Text>
                <Text
                  style={[
                    styles.menuSectionDescription,
                    {
                      color: palette.textSecondary,
                      fontSize: 13 * visualScale,
                      lineHeight: 18 * visualScale,
                    },
                  ]}
                >
                  {t('menu.quickSettingsDescription', {
                    defaultValue: 'Change the options you use most without leaving this menu.',
                  })}
                </Text>

                <View style={styles.menuToggleList}>
                  {quickToggleItems.map((item) => (
                    <View
                      key={item.id}
                      style={[
                        styles.menuToggleRow,
                        {
                          backgroundColor: palette.surfaceRaised,
                          borderColor: palette.border,
                        },
                      ]}
                    >
                      <View style={styles.menuToggleTextWrap}>
                        <Text
                          style={[
                            styles.menuToggleTitle,
                            {
                              color: palette.textPrimary,
                              fontSize: 15 * visualScale,
                            },
                          ]}
                        >
                          {item.description}
                        </Text>
                        <Text
                          style={[
                            styles.menuToggleDescription,
                            {
                              color: palette.textSecondary,
                              fontSize: 12 * visualScale,
                              lineHeight: 17 * visualScale,
                            },
                          ]}
                        >
                          {item.helper}
                        </Text>
                      </View>

                      <Switch
                        value={item.value}
                        onValueChange={(value) => void handleQuickToggle(item.id, value)}
                        trackColor={{ false: palette.border, true: palette.primary }}
                        thumbColor="#FFFFFF"
                        ios_backgroundColor={palette.border}
                        accessibilityLabel={item.description}
                        accessibilityHint={item.helper}
                      />
                    </View>
                  ))}
                </View>
              </View>

              <View
                style={[
                  styles.menuSectionCard,
                  {
                    backgroundColor: palette.card,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.menuSectionTitle,
                    {
                      color: palette.textPrimary,
                      fontSize: 16 * visualScale,
                    },
                  ]}
                >
                  {t('menu.displayLanguageTitle', {
                    defaultValue: 'Display and language',
                  })}
                </Text>

                <View
                  style={[
                    styles.menuControlRow,
                    {
                      backgroundColor: palette.surfaceRaised,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <View style={styles.menuControlTextWrap}>
                    <Text
                      style={[
                        styles.menuControlTitle,
                        {
                          color: palette.textPrimary,
                          fontSize: 15 * visualScale,
                        },
                      ]}
                    >
                      {t('settings.fontSize')}
                    </Text>
                    <Text
                      style={[
                        styles.menuControlDescription,
                        {
                          color: palette.textSecondary,
                          fontSize: 12 * visualScale,
                          lineHeight: 17 * visualScale,
                        },
                      ]}
                    >
                      {t('menu.fontSizeHelper', {
                        defaultValue: 'Adjust text size for this interface.',
                      })}
                    </Text>
                  </View>

                  <View style={styles.menuFontScaleControls}>
                    <TouchableOpacity
                      style={[
                        styles.menuFontScaleButton,
                        {
                          backgroundColor: palette.card,
                          borderColor: palette.border,
                          opacity: fontScale <= 1 ? 0.45 : 1,
                        },
                      ]}
                      onPress={() => void handleFontScaleChange('decrease')}
                      activeOpacity={0.85}
                      disabled={fontScale <= 1}
                      accessibilityRole="button"
                      accessibilityLabel={t('menu.decreaseFontSize', {
                        defaultValue: 'Decrease text size',
                      })}
                    >
                      <FontAwesome5 name="minus" size={14} color={palette.textPrimary} />
                    </TouchableOpacity>

                    <View
                      style={[
                        styles.menuFontScaleValue,
                        {
                          backgroundColor: palette.surface,
                          borderColor: palette.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.menuFontScaleValueText,
                          {
                            color: palette.textPrimary,
                            fontSize: 13 * visualScale,
                          },
                        ]}
                      >
                        {`${Math.round(fontScale * 100)}%`}
                      </Text>
                    </View>

                    <TouchableOpacity
                      style={[
                        styles.menuFontScaleButton,
                        {
                          backgroundColor: palette.card,
                          borderColor: palette.border,
                          opacity: fontScale >= 1.8 ? 0.45 : 1,
                        },
                      ]}
                      onPress={() => void handleFontScaleChange('increase')}
                      activeOpacity={0.85}
                      disabled={fontScale >= 1.8}
                      accessibilityRole="button"
                      accessibilityLabel={t('menu.increaseFontSize', {
                        defaultValue: 'Increase text size',
                      })}
                    >
                      <FontAwesome5 name="plus" size={14} color={palette.textPrimary} />
                    </TouchableOpacity>
                  </View>
                </View>

                <View style={styles.menuLanguageBlock}>
                  <Text
                    style={[
                      styles.menuControlTitle,
                      {
                        color: palette.textPrimary,
                        fontSize: 15 * visualScale,
                      },
                    ]}
                  >
                    {t('settings.language')}
                  </Text>

                  <View style={styles.menuLanguageRow}>
                    {languageOptions.map((option) => {
                      const selected = language === option;

                      return (
                        <TouchableOpacity
                          key={option}
                          style={[
                            styles.menuLanguageChip,
                            {
                              backgroundColor: selected
                                ? withAlpha(palette.primary, '16')
                                : palette.surfaceRaised,
                              borderColor: selected ? palette.primary : palette.border,
                            },
                          ]}
                          onPress={() => void handleQuickLanguageChange(option)}
                          activeOpacity={0.88}
                          accessibilityRole="button"
                          accessibilityLabel={t(`languageNames.${option}`)}
                          accessibilityState={{ selected }}
                        >
                          <Text
                            style={[
                              styles.menuLanguageChipText,
                              {
                                color: selected ? palette.primary : palette.textPrimary,
                                fontSize: 13 * visualScale,
                              },
                            ]}
                          >
                            {t(`languageNames.${option}`)}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  cameraTint: {
    ...StyleSheet.absoluteFillObject,
  },
  screen: {
    flex: 1,
  },
  screenScrollContent: {
    flexGrow: 1,
  },
  topNavShell: {
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 6,
  },
  topNav: {
    minHeight: 76,
    borderRadius: 22,
    borderWidth: 3,
    paddingLeft: 16,
    paddingRight: 14,
    paddingVertical: 10,
    shadowColor: '#02060C',
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.18,
    shadowRadius: 18,
    elevation: 8,
  },
  topNavWide: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 700,
  },
  topNavContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  topNavInfoColumn: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    gap: 0,
  },
  topNavEyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  topNavBadge: {
    alignSelf: 'flex-start',
    minHeight: 30,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  topNavBadgeDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  topNavBadgeText: {
    fontWeight: '800',
  },
  topNavStatusChip: {
    minHeight: 28,
    maxWidth: '100%',
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  topNavStatusChipText: {
    flexShrink: 1,
    fontWeight: '800',
  },
  topNavTitle: {
    fontWeight: '900',
    flexShrink: 1,
  },
  topNavSubtitle: {
    fontWeight: '600',
  },
  topNavActionCard: {
    width: 52,
    height: 52,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topNavActionIconWrap: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topNavActionTitle: {
    fontWeight: '900',
    textAlign: 'center',
  },
  topNavActionCaption: {
    textAlign: 'center',
    fontWeight: '700',
  },
  mainContent: {
    flex: 1,
    paddingHorizontal: 18,
    paddingTop: 6,
    paddingBottom: 18,
  },
  contentInner: {
    width: '100%',
    alignSelf: 'center',
    flex: 1,
    justifyContent: 'space-between',
    gap: 18,
  },
  contentInnerWide: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 700,
  },
  voiceStage: {
    width: '100%',
    maxWidth: 380,
    alignSelf: 'center',
    alignItems: 'center',
    gap: 12,
  },
  voiceShell: {
    width: 156,
    height: 156,
    borderRadius: 78,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceAura: {
    position: 'absolute',
    width: 130,
    height: 130,
    borderRadius: 65,
  },
  voiceShortcutButton: {
    width: 104,
    height: 104,
    borderRadius: 52,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: {
      width: 0,
      height: 14,
    },
    shadowOpacity: 0.22,
    shadowRadius: 20,
    elevation: 10,
  },
  voiceShortcutButtonListening: {
    transform: [{ scale: 1.03 }],
  },
  voiceShortcutButtonBusy: {
    opacity: 0.94,
  },
  voiceShortcutCore: {
    width: 66,
    height: 66,
    borderRadius: 33,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceStatusCard: {
    minHeight: 48,
    minWidth: 220,
    maxWidth: 440,
    borderRadius: 18,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceStatusText: {
    fontWeight: '800',
    textAlign: 'center',
  },
  voiceTranscriptPill: {
    maxWidth: 520,
    borderRadius: 18,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  voiceTranscriptText: {
    textAlign: 'center',
    fontWeight: '700',
  },
  voiceSection: {
    borderRadius: 32,
    borderWidth: 3,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
    shadowOffset: {
      width: 0,
      height: 12,
    },
    shadowOpacity: 0.14,
    shadowRadius: 18,
    elevation: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  sectionHeadingBlock: {
    flex: 1,
    gap: 6,
  },
  sectionTitle: {
    fontWeight: '900',
  },
  sectionSubtitle: {
    fontWeight: '600',
  },
  statusBadge: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  voiceCommandButton: {
    minHeight: 120,
    borderRadius: 26,
    borderWidth: 3,
    paddingHorizontal: 16,
    paddingVertical: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 8,
  },
  voiceCommandButtonListening: {
    transform: [{ scale: 1.01 }],
  },
  voiceCommandButtonBusy: {
    opacity: 0.94,
  },
  voiceIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 20,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceTextBlock: {
    flex: 1,
    gap: 6,
  },
  voiceButtonTitle: {
    fontWeight: '900',
  },
  voiceButtonHint: {
    fontWeight: '600',
  },
  statusCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  statusText: {
    fontWeight: '700',
  },
  transcriptCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 6,
  },
  transcriptLabel: {
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  transcriptValue: {
    fontWeight: '800',
  },
  supportCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  supportText: {
    flex: 1,
    fontWeight: '600',
  },
  secondaryActionButton: {
    minHeight: 60,
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  secondaryActionText: {
    fontWeight: '800',
  },
  actionSection: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    alignItems: 'center',
    gap: 12,
  },
  featuredVoiceAction: {
    alignSelf: 'center',
    width: '100%',
    minHeight: 128,
    borderRadius: 26,
    borderWidth: 3,
    paddingHorizontal: 18,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.14,
    shadowRadius: 18,
    elevation: 8,
  },
  featuredVoiceActionIconWrap: {
    width: 60,
    height: 60,
    borderRadius: 18,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  featuredVoiceActionTextWrap: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  featuredVoiceActionTitle: {
    fontWeight: '900',
    textAlign: 'center',
  },
  featuredVoiceActionSecondaryLabel: {
    fontWeight: '700',
    textAlign: 'center',
  },
  featuredVoiceActionDescription: {
    textAlign: 'center',
    fontWeight: '600',
  },
  actionStack: {
    width: '100%',
    maxWidth: 520,
    gap: 10,
  },
  actionRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 10,
  },
  actionRowCentered: {
    justifyContent: 'center',
  },
  quickAction: {
    flex: 1,
    minWidth: 0,
    minHeight: 132,
    borderRadius: 24,
    borderWidth: 3,
    paddingHorizontal: 10,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.12,
    shadowRadius: 16,
    elevation: 7,
  },
  quickActionSingle: {
    flexGrow: 0,
    flexBasis: '48.5%',
    maxWidth: 274,
  },
  quickActionIconWrap: {
    width: 52,
    height: 52,
    borderRadius: 15,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickActionTextWrap: {
    width: '100%',
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  quickActionTitle: {
    fontWeight: '900',
    textAlign: 'center',
  },
  quickActionSecondaryLabel: {
    fontWeight: '700',
    textAlign: 'center',
  },
  quickActionDescription: {
    textAlign: 'center',
    fontWeight: '600',
  },
  menuOverlay: {
    flex: 1,
    justifyContent: 'flex-start',
    paddingTop: 28,
    paddingHorizontal: 18,
  },
  menuBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(1, 6, 12, 0.82)',
  },
  menuPanel: {
    alignSelf: 'flex-end',
    width: '100%',
    maxWidth: 360,
    borderRadius: 28,
    borderWidth: 3,
    padding: 16,
    gap: 14,
  },
  menuScrollContent: {
    gap: 14,
  },
  menuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  menuTitle: {
    flex: 1,
    fontWeight: '900',
  },
  menuCloseButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuActionList: {
    gap: 12,
  },
  menuSectionCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 12,
  },
  menuSectionTitle: {
    fontWeight: '900',
  },
  menuSectionDescription: {
    fontWeight: '600',
  },
  menuToggleList: {
    gap: 10,
  },
  menuToggleRow: {
    borderRadius: 18,
    borderWidth: 2,
    paddingHorizontal: 12,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  menuToggleTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  menuToggleTitle: {
    fontWeight: '800',
  },
  menuToggleDescription: {
    fontWeight: '600',
  },
  menuControlRow: {
    borderRadius: 18,
    borderWidth: 2,
    paddingHorizontal: 12,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  menuControlTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  menuControlTitle: {
    fontWeight: '800',
  },
  menuControlDescription: {
    fontWeight: '600',
  },
  menuFontScaleControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  menuFontScaleButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuFontScaleValue: {
    minWidth: 64,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  menuFontScaleValueText: {
    fontWeight: '800',
  },
  menuLanguageBlock: {
    gap: 10,
  },
  menuLanguageRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  menuLanguageChip: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    borderWidth: 2,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuLanguageChipText: {
    fontWeight: '700',
  },
  menuAction: {
    minHeight: 82,
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  menuActionIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuActionTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  menuActionTitle: {
    fontWeight: '800',
  },
  menuActionDescription: {
    fontWeight: '600',
  },
});
