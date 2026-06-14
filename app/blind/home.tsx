import { FontAwesome5 } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useHomeFeatureHandlers } from '@/hooks/useHomeFeatureHandlers';
import { useTranslation } from '@/i18n/LanguageContext';
import { useVoiceCommandNavigation } from '@/hooks/useVoiceCommandNavigation';
import { hapticFeedback } from '@/services/accessibility';
import { useSettingsStore, type AppLanguage } from '@/stores/settingsStore';
import {
  buildBlindHandsFreeHelpPrompt,
  buildHomeVoiceCommandActions,
  createHomeFeatureLabels,
} from '@/utils/homeFeatures';

type VoiceCommandButtonState = 'idle' | 'listening' | 'processing';

type MenuAction = {
  icon: keyof typeof FontAwesome5.glyphMap;
  id: 'assistant' | 'history' | 'settings';
  label: string;
  onPress: () => Promise<void>;
};

function buildVoiceCommandButtonTitle(
  language: AppLanguage,
  state: VoiceCommandButtonState
): string {
  if (state === 'processing') {
    switch (language) {
      case 'ar':
        return '\u062c\u0627\u0631\u064d \u062a\u062d\u0644\u064a\u0644 \u0627\u0644\u0637\u0644\u0628';
      case 'en':
        return 'Analyzing command';
      default:
        return 'Analyse de la commande';
    }
  }

  if (state === 'listening') {
    switch (language) {
      case 'ar':
        return '\u062a\u062d\u062f\u062b \u062b\u0645 \u0627\u0631\u0641\u0639 \u0625\u0635\u0628\u0639\u0643';
      case 'en':
        return 'Release to run';
      default:
        return 'Relachez pour lancer';
    }
  }

  switch (language) {
    case 'ar':
      return '\u0627\u0636\u063a\u0637 \u0645\u0637\u0648\u0644\u0627\u064b \u0644\u0644\u062a\u062d\u062f\u062b';
    case 'en':
      return 'Hold to Speak';
    default:
      return 'Maintenez pour parler';
  }
}

function buildVoiceCommandButtonHint(
  language: AppLanguage,
  state: VoiceCommandButtonState
): string {
  if (state === 'processing') {
    switch (language) {
      case 'ar':
        return '\u064a\u0631\u062c\u0649 \u0627\u0644\u0627\u0646\u062a\u0638\u0627\u0631 \u0628\u064a\u0646\u0645\u0627 \u062a\u062a\u0645 \u0645\u0639\u0627\u0644\u062c\u0629 \u0637\u0644\u0628\u0643.';
      case 'en':
        return 'Please wait while your request is processed.';
      default:
        return 'Patientez pendant l analyse de votre demande.';
    }
  }

  if (state === 'listening') {
    switch (language) {
      case 'ar':
        return '\u0642\u0644 \u0627\u0644\u0623\u0645\u0631 \u0641\u0642\u0637\u060c \u062b\u0645 \u0627\u0631\u0641\u0639 \u0625\u0635\u0628\u0639\u0643.';
      case 'en':
        return 'Say only the app command, then release.';
      default:
        return 'Dites seulement la commande, puis relachez.';
    }
  }

  switch (language) {
    case 'ar':
      return '\u0627\u062d\u062a\u0641\u0638 \u0628\u0625\u0635\u0628\u0639\u0643 \u0639\u0644\u0649 \u0627\u0644\u0632\u0631 \u0623\u062b\u0646\u0627\u0621 \u0642\u0648\u0644 \u0627\u0644\u0623\u0645\u0631.';
    case 'en':
      return 'Keep the button pressed while you say your command.';
    default:
      return 'Gardez le bouton appuye pendant que vous dites votre commande.';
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

function buildGreetingText(language: AppLanguage, name: string | null): string {
  switch (language) {
    case 'ar':
      return name ? `\u0645\u0631\u062d\u0628\u0627 ${name}` : '\u0645\u0631\u062d\u0628\u0627';
    case 'en':
      return name ? `Hello, ${name}` : 'Hello';
    default:
      return name ? `Bonjour, ${name}` : 'Bonjour';
  }
}

function buildMenuButtonLabel(language: AppLanguage): string {
  switch (language) {
    case 'ar':
      return '\u0641\u062a\u062d \u0627\u0644\u0642\u0627\u0626\u0645\u0629';
    case 'en':
      return 'Open menu';
    default:
      return 'Ouvrir le menu';
  }
}

function buildMenuTitle(language: AppLanguage): string {
  switch (language) {
    case 'ar':
      return '\u0627\u0644\u0642\u0627\u0626\u0645\u0629';
    case 'en':
      return 'Menu';
    default:
      return 'Menu';
  }
}

export default function BlindHomeScreen() {
  const { t } = useTranslation();
  const isFocused = useIsFocused();
  const language = useSettingsStore((state) => state.settings.language);
  const userProfile = useSettingsStore((state) => state.settings.mode);
  const fullName = useSettingsStore((state) => state.fullName);
  const email = useSettingsStore((state) => state.email);
  const [menuVisible, setMenuVisible] = useState(false);
  const {
    openAssistantCall,
    openExpiryDetection,
    openHistory,
    openNavigation,
    openObjectAnalysis,
    openReadText,
    openSettings,
    openVoiceAssistant,
    triggerSos,
  } = useHomeFeatureHandlers({
    historyRoute: '/blind/history',
    language,
    userProfile,
  });

  const voiceCommandLabels = useMemo(() => createHomeFeatureLabels(t), [t]);
  const handsFreeHelpPrompt = useMemo(
    () => buildBlindHandsFreeHelpPrompt(language, voiceCommandLabels),
    [language, voiceCommandLabels]
  );
  const voiceCommandActions = useMemo(
    () =>
      buildHomeVoiceCommandActions(language, voiceCommandLabels, {
        openAssistantCall,
        openExpiryDetection,
        openHistory,
        openNavigation,
        openObjectAnalysis,
        openReadText,
        openSettings,
        openVoiceAssistant,
        triggerSos,
      }),
    [
      language,
      openAssistantCall,
      openExpiryDetection,
      openHistory,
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

  const greetingName = useMemo(() => buildGreetingName(fullName, email), [email, fullName]);
  const greetingText = useMemo(
    () => buildGreetingText(language, greetingName),
    [greetingName, language]
  );
  const menuButtonLabel = useMemo(() => buildMenuButtonLabel(language), [language]);
  const menuTitle = useMemo(() => buildMenuTitle(language), [language]);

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

  const isVoiceCommandButtonProcessing = voiceNavigation.isProcessing;
  const voiceButtonColor = voiceNavigation.error
    ? '#1E3A8A'
    : voiceNavigation.isProcessing
      ? '#1D4ED8'
      : voiceNavigation.isListening
        ? '#2563EB'
        : '#0F2D5C';
  const voiceButtonIcon = voiceNavigation.error
    ? 'exclamation-circle'
    : voiceNavigation.isProcessing
      ? 'wave-square'
      : 'microphone';
  const voiceCommandAccessibilityHint =
    voiceNavigation.isListening || voiceNavigation.isProcessing
      ? voiceCommandButtonHint
      : handsFreeHelpPrompt;

  const openMenu = useCallback(async () => {
    await hapticFeedback('light');
    setMenuVisible(true);
  }, []);

  const closeMenu = useCallback(async () => {
    await hapticFeedback('light');
    setMenuVisible(false);
  }, []);

  const handleMenuAction = useCallback(
    async (action: () => Promise<void>) => {
      setMenuVisible(false);
      await action();
    },
    []
  );

  const menuActions = useMemo<MenuAction[]>(
    () => [
      {
        id: 'assistant',
        icon: 'phone-alt',
        label: t('home.callAssistant'),
        onPress: openAssistantCall,
      },
      {
        id: 'history',
        icon: 'history',
        label: t('home.recentActivity'),
        onPress: openHistory,
      },
      {
        id: 'settings',
        icon: 'cog',
        label: t('settings.title'),
        onPress: openSettings,
      },
    ],
    [openAssistantCall, openHistory, openSettings, t]
  );

  const handleAccessibleVoiceInteraction = async () => {
    if (voiceNavigation.isListening) {
      await voiceNavigation.stopPushToTalk();
      return;
    }

    await voiceNavigation.startPushToTalk();
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.screenScrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.screen}>
        <View style={styles.topNavShell}>
          <View style={styles.topNav}>
            <View style={styles.topNavInfoColumn}>
              <Text accessibilityRole="header" numberOfLines={1} style={styles.topNavTitle}>
                {greetingText}
              </Text>
            </View>

            <TouchableOpacity
              style={styles.topNavActionCard}
              onPress={() => void openMenu()}
              activeOpacity={0.88}
              accessibilityRole="button"
              accessibilityLabel={menuButtonLabel}
              accessibilityState={{ expanded: menuVisible }}
            >
              <FontAwesome5 name="bars" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.mainAction}>
          <View style={styles.voiceButtonWrap}>
            <Pressable
              style={[
                styles.voiceButton,
                { backgroundColor: voiceButtonColor },
                voiceNavigation.isListening ? styles.voiceButtonListening : null,
                isVoiceCommandButtonProcessing ? styles.voiceButtonBusy : null,
              ]}
              onPressIn={() => void voiceNavigation.startPushToTalk()}
              onPressOut={() => void voiceNavigation.stopPushToTalk()}
              onAccessibilityTap={() => void handleAccessibleVoiceInteraction()}
              onMagicTap={() => void handleAccessibleVoiceInteraction()}
              disabled={isVoiceCommandButtonProcessing}
              accessibilityRole="button"
              accessibilityLabel={voiceCommandButtonTitle}
              accessibilityHint={voiceCommandAccessibilityHint}
              accessibilityState={{
                busy: isVoiceCommandButtonProcessing,
                disabled: isVoiceCommandButtonProcessing,
              }}
              accessibilityValue={{ text: voiceNavigation.statusMessage }}
            >
              <FontAwesome5 name={voiceButtonIcon as any} size={72} color="#FFFFFF" />
              <Text style={styles.voiceButtonTitle}>{voiceCommandButtonTitle}</Text>
            </Pressable>

            <Text accessibilityLiveRegion="polite" style={styles.statusText}>
              {voiceNavigation.statusMessage}
            </Text>
          </View>
        </View>
        </View>
      </ScrollView>

      <Modal animationType="fade" transparent visible={menuVisible} onRequestClose={() => void closeMenu()}>
        <View style={styles.menuOverlay}>
          <Pressable style={styles.menuBackdrop} onPress={() => void closeMenu()} accessible={false} />

          <View accessibilityRole="menu" accessibilityLabel={menuTitle} style={styles.menuPanel}>
            <View style={styles.menuHeader}>
              <Text style={styles.menuTitle}>{menuTitle}</Text>

              <TouchableOpacity
                style={styles.menuCloseButton}
                onPress={() => void closeMenu()}
                activeOpacity={0.88}
                accessibilityRole="button"
                accessibilityLabel={menuButtonLabel}
              >
                <FontAwesome5 name="times" size={18} color="#f8fafc" />
              </TouchableOpacity>
            </View>

            <View style={styles.menuActionList}>
              {menuActions.map((action) => (
                <TouchableOpacity
                  key={action.id}
                  style={styles.menuAction}
                  onPress={() => void handleMenuAction(action.onPress)}
                  activeOpacity={0.9}
                  accessibilityRole="menuitem"
                  accessibilityLabel={action.label}
                >
                  <View style={styles.menuActionIconWrap}>
                    <FontAwesome5 name={action.icon} size={18} color="#38bdf8" />
                  </View>
                  <Text style={styles.menuActionTitle}>{action.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#020617',
  },
  screenScrollContent: {
    flexGrow: 1,
  },
  screen: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 20,
  },
  topNavShell: {
    paddingBottom: 12,
  },
  topNav: {
    minHeight: 78,
    borderRadius: 26,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    paddingHorizontal: 18,
    paddingVertical: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
  },
  topNavInfoColumn: {
    flex: 1,
  },
  topNavTitle: {
    color: '#f8fafc',
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '800',
  },
  topNavActionCard: {
    width: 52,
    height: 52,
    borderRadius: 18,
    backgroundColor: '#0F2D5C',
    borderWidth: 1,
    borderColor: '#1D4ED8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainAction: {
    flex: 1,
    justifyContent: 'center',
  },
  statusText: {
    color: '#f8fafc',
    fontSize: 20,
    lineHeight: 28,
    fontWeight: '700',
    textAlign: 'center',
    minHeight: 44,
    maxWidth: 320,
    marginTop: 20,
  },
  voiceButtonWrap: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  voiceButton: {
    width: 260,
    minHeight: 260,
    borderRadius: 130,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 28,
    shadowColor: '#38bdf8',
    shadowOffset: {
      width: 0,
      height: 18,
    },
    shadowOpacity: 0.22,
    shadowRadius: 24,
    elevation: 12,
  },
  voiceButtonListening: {
    transform: [{ scale: 1.03 }],
  },
  voiceButtonBusy: {
    opacity: 0.92,
  },
  voiceButtonTitle: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
  },
  menuOverlay: {
    flex: 1,
    justifyContent: 'flex-start',
    alignItems: 'flex-end',
  },
  menuBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(2, 6, 23, 0.72)',
  },
  menuPanel: {
    width: 280,
    marginTop: 72,
    marginRight: 20,
    borderRadius: 24,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 18,
    gap: 16,
  },
  menuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  menuTitle: {
    color: '#f8fafc',
    fontSize: 22,
    fontWeight: '800',
  },
  menuCloseButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: '#111c2d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuActionList: {
    gap: 12,
  },
  menuAction: {
    minHeight: 60,
    borderRadius: 18,
    backgroundColor: '#111c2d',
    borderWidth: 1,
    borderColor: '#1e293b',
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  menuActionIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: '#0b2033',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuActionTitle: {
    flex: 1,
    color: '#f8fafc',
    fontSize: 17,
    fontWeight: '700',
  },
});
