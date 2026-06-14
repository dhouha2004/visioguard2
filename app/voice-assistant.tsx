import {
  type VoiceAssistantInteractionState,
  useVoiceAssistant,
} from '@/hooks/useVoiceAssistant';
import { translate } from '@/i18n/translations';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  getLowVisionPalette,
  getLowVisionVisualScale,
  withAlpha,
} from '@/utils/lowVisionTheme';
import { FontAwesome5 } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const MICROPHONE_SIZE = 176;

function translateOrFallback(
  language: 'ar' | 'fr' | 'en',
  key: string,
  fallback: string
): string {
  const translated = translate(key, language);
  return translated === key ? fallback : translated;
}

function getStateColors(assistantState: VoiceAssistantInteractionState): {
  badge: string;
  button: string;
  border: string;
  ring: string;
} {
  if (assistantState === 'listening') {
    return {
      badge: '#3A161A',
      border: '#FCA5A5',
      button: '#DC2626',
      ring: 'rgba(248, 113, 113, 0.35)',
    };
  }

  if (assistantState === 'processing') {
    return {
      badge: '#3C2912',
      border: '#FCD34D',
      button: '#D97706',
      ring: 'rgba(251, 191, 36, 0.28)',
    };
  }

  if (assistantState === 'speaking') {
    return {
      badge: '#143122',
      border: '#6EE7B7',
      button: '#059669',
      ring: 'rgba(45, 212, 191, 0.28)',
    };
  }

  return {
    badge: '#13283A',
    border: '#7DD3FC',
    button: '#0C6DFD',
    ring: 'rgba(59, 130, 246, 0.24)',
  };
}

function createLowVisionVoiceCopy(language: 'ar' | 'fr' | 'en'): {
  heardLabel: string;
  replyLabel: string;
} {
  if (language === 'fr') {
    return {
      heardLabel: 'Vous avez dit',
      replyLabel: 'Reponse VisioGuard',
    };
  }

  if (language === 'ar') {
    return {
      heardLabel: 'ما تم سماعه',
      replyLabel: 'رد VisioGuard',
    };
  }

  return {
    heardLabel: 'Heard',
    replyLabel: 'VisioGuard reply',
  };
}

export default function VoiceAssistantScreen() {
  const holdGestureActiveRef = useRef(false);
  const pendingReleaseRef = useRef(false);
  const [isScreenReaderEnabled, setIsScreenReaderEnabled] = useState(false);
  const mode = useSettingsStore((state) => state.settings.mode);
  const fontScale = useSettingsStore((state) => state.settings.font_scale);
  const highContrast = useSettingsStore((state) => state.settings.high_contrast);
  const colorTheme = useSettingsStore((state) => state.settings.color_theme);
  const isLowVisionMode = mode === 'low_vision';
  const {
    activeLanguage,
    assistantState,
    conversation,
    error,
    isLoading,
    isRecording,
    isTransitioning,
    isVoiceDetected,
    startRecording,
    statusMessage,
    stopRecording,
    voiceLevel,
  } = useVoiceAssistant();
  const lowVisionPalette = getLowVisionPalette(highContrast, colorTheme);
  const lowVisionScale = getLowVisionVisualScale(fontScale);
  const lowVisionCopy = createLowVisionVoiceCopy(activeLanguage);
  const latestAssistantMessage =
    [...conversation].reverse().find((message) => message.role === 'assistant') ?? null;
  const latestUserMessage =
    [...conversation].reverse().find((message) => message.role === 'user') ?? null;

  const defaultCopy =
    activeLanguage === 'fr'
      ? {
          holdToTalkHint: 'Maintenez le microphone pour parler, puis relachez pour envoyer.',
          releaseToSendHint: 'Relachez le microphone pour envoyer votre question.',
          screenReaderTapHint:
            'Avec le lecteur d ecran, touchez deux fois pour commencer a parler.',
          screenReaderSendHint:
            'Avec le lecteur d ecran, touchez deux fois pour envoyer votre question.',
          voiceDetected: 'Voix detectee en temps reel.',
          waitingForVoice: 'Parlez maintenant.',
          processingHint:
            'Votre voix est convertie en texte, envoyee a l IA, puis la reponse est preparee.',
          speakingHint: 'VisioGuard lit la reponse a voix haute.',
          idleInstruction:
            'Maintenez le seul bouton microphone au centre pour poser votre question.',
          microphoneButtonLabel: 'Microphone VisioGuard',
          idleState: 'En attente',
          listening: "J'ecoute...",
          processing: 'Traitement en cours...',
          speaking: 'Lecture en cours...',
        }
      : activeLanguage === 'ar'
        ? {
            holdToTalkHint: 'اضغط مطولا على الميكروفون للتحدث، ثم اتركه للإرسال.',
            releaseToSendHint: 'اترك الميكروفون لإرسال سؤالك.',
            screenReaderTapHint: 'مع قارئ الشاشة، انقر نقرا مزدوجا لبدء التحدث.',
            screenReaderSendHint:
              'مع قارئ الشاشة، انقر نقرا مزدوجا مرة أخرى لإرسال سؤالك.',
            voiceDetected: 'تم اكتشاف الصوت في الوقت الحقيقي.',
            waitingForVoice: 'تحدث الآن.',
            processingHint:
              'يتم تحويل كلامك إلى نص ثم إرساله إلى الذكاء الاصطناعي وتجهيز الرد الصوتي.',
            speakingHint: 'يقوم VisioGuard بقراءة الإجابة بصوت عال.',
            idleInstruction: 'اضغط مطولا على زر الميكروفون الوحيد في الوسط لطرح سؤالك.',
            microphoneButtonLabel: 'ميكروفون VisioGuard',
            idleState: 'في وضع الاستعداد',
            listening: 'أستمع الآن...',
            processing: 'جارٍ المعالجة...',
            speaking: 'أقرأ الرد الآن...',
          }
        : {
            holdToTalkHint: 'Press and hold the microphone to speak, then release to send.',
            releaseToSendHint: 'Release the microphone to send your question.',
            screenReaderTapHint: 'With a screen reader, double tap to start talking.',
            screenReaderSendHint:
              'With a screen reader, double tap again to send your question.',
            voiceDetected: 'Voice detected in real time.',
            waitingForVoice: 'Speak now.',
            processingHint:
              'Your speech is being turned into text, sent to AI, and prepared for a spoken reply.',
            speakingHint: 'VisioGuard is reading the answer aloud.',
            idleInstruction:
              'Press and hold the single microphone button in the center to ask your question.',
            microphoneButtonLabel: 'VisioGuard microphone',
            idleState: 'Idle',
            listening: 'Listening...',
            processing: 'Processing...',
            speaking: 'Speaking...',
          };

  useEffect(() => {
    let isMounted = true;

    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (isMounted) {
        setIsScreenReaderEnabled(enabled);
      }
    });

    const subscription = AccessibilityInfo.addEventListener?.(
      'screenReaderChanged',
      (enabled) => {
        setIsScreenReaderEnabled(enabled);
      }
    );

    return () => {
      isMounted = false;
      subscription?.remove?.();
    };
  }, []);

  useEffect(() => {
    if (!isRecording || isScreenReaderEnabled || !pendingReleaseRef.current) {
      return;
    }

    pendingReleaseRef.current = false;
    holdGestureActiveRef.current = false;
    void stopRecording();
  }, [isRecording, isScreenReaderEnabled, stopRecording]);

  const buttonBusy = isLoading || isTransitioning;
  const hasErrorAlert = Boolean(error);
  const colors = getStateColors(assistantState);
  const idleStateText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.idleState',
    defaultCopy.idleState
  );
  const listeningStateText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.listening',
    defaultCopy.listening
  );
  const processingStateText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.processing',
    translateOrFallback(activeLanguage, 'voiceAssistant.thinking', defaultCopy.processing)
  );
  const speakingStateText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.speaking',
    defaultCopy.speaking
  );
  const holdToTalkHintText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.holdToTalkHint',
    defaultCopy.holdToTalkHint
  );
  const releaseToSendHintText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.releaseToSendHint',
    defaultCopy.releaseToSendHint
  );
  const screenReaderTapHintText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.screenReaderTapHint',
    defaultCopy.screenReaderTapHint
  );
  const screenReaderSendHintText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.screenReaderSendHint',
    defaultCopy.screenReaderSendHint
  );
  const voiceDetectedText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.voiceDetected',
    defaultCopy.voiceDetected
  );
  const waitingForVoiceText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.waitingForVoice',
    defaultCopy.waitingForVoice
  );
  const processingHintText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.processingHint',
    defaultCopy.processingHint
  );
  const speakingHintText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.speakingHint',
    defaultCopy.speakingHint
  );
  const microphoneButtonLabelText = translateOrFallback(
    activeLanguage,
    'voiceAssistant.microphoneButtonLabel',
    defaultCopy.microphoneButtonLabel
  );
  const stateLabelText =
    assistantState === 'listening'
      ? listeningStateText
      : assistantState === 'processing'
        ? processingStateText
        : assistantState === 'speaking'
          ? speakingStateText
          : idleStateText;
  const buttonScale =
    assistantState === 'listening'
      ? 1 + voiceLevel * 0.1
      : assistantState === 'processing'
        ? 1.03
        : assistantState === 'speaking'
          ? 1.02
          : 1;
  const innerRingScale =
    assistantState === 'listening'
      ? 1.04 + voiceLevel * 0.22
      : assistantState === 'processing'
        ? 1.08
        : assistantState === 'speaking'
          ? 1.12
          : 1;
  const outerRingScale =
    assistantState === 'listening'
      ? 1.16 + voiceLevel * 0.35
      : assistantState === 'processing'
        ? 1.18
        : assistantState === 'speaking'
          ? 1.22
          : 1.04;
  const secondaryStatusText = error
    ? error
    : isTransitioning
      ? statusMessage
    : assistantState === 'listening'
      ? isVoiceDetected
        ? voiceDetectedText
        : waitingForVoiceText
      : assistantState === 'processing'
        ? processingHintText
        : assistantState === 'speaking'
          ? speakingHintText
          : isScreenReaderEnabled
            ? screenReaderTapHintText
            : holdToTalkHintText;
  const buttonAccessibilityHint = error
    ? error
    : isScreenReaderEnabled
      ? isRecording
        ? screenReaderSendHintText
        : screenReaderTapHintText
      : isRecording
        ? releaseToSendHintText
        : holdToTalkHintText;

  const handlePressIn = () => {
    if (isScreenReaderEnabled || buttonBusy || isRecording) {
      return;
    }

    holdGestureActiveRef.current = true;
    pendingReleaseRef.current = false;
    void startRecording();
  };

  const handlePressOut = () => {
    if (isScreenReaderEnabled || !holdGestureActiveRef.current) {
      return;
    }

    holdGestureActiveRef.current = false;
    if (isRecording) {
      pendingReleaseRef.current = false;
      void stopRecording();
      return;
    }

    pendingReleaseRef.current = true;
  };

  const handleAccessiblePress = () => {
    if (!isScreenReaderEnabled || buttonBusy) {
      return;
    }

    if (isRecording) {
      holdGestureActiveRef.current = false;
      void stopRecording();
      return;
    }

    void startRecording();
  };

  return (
    <SafeAreaView
      style={[
        styles.container,
        isLowVisionMode ? { backgroundColor: lowVisionPalette.background } : null,
      ]}
    >
      <View
        style={[
          styles.backgroundGlowTop,
          isLowVisionMode
            ? { backgroundColor: withAlpha(lowVisionPalette.primary, '24') }
            : null,
        ]}
      />
      <View
        style={[
          styles.backgroundGlowBottom,
          isLowVisionMode
            ? { backgroundColor: withAlpha(lowVisionPalette.info, '1F') }
            : null,
        ]}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          styles.contentScrollContent,
          isLowVisionMode ? styles.contentLowVision : null,
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View
          style={[
            styles.statusCard,
            isLowVisionMode
              ? {
                  backgroundColor: lowVisionPalette.surfaceRaised,
                  borderColor: hasErrorAlert
                    ? lowVisionPalette.danger
                    : colors.border,
                }
              : null,
            hasErrorAlert
              ? styles.statusCardAlert
              : { backgroundColor: colors.badge, borderColor: colors.border },
          ]}
          accessible
          accessibilityRole="text"
        >
          <Text
            style={[
              styles.statusText,
              isLowVisionMode
                ? {
                    fontSize: Math.min(36, 28 * lowVisionScale),
                    lineHeight: Math.min(44, 34 * lowVisionScale),
                  }
                : null,
            ]}
            accessibilityLiveRegion="polite"
          >
            {stateLabelText}
          </Text>
          <Text
            style={[
              styles.statusHint,
              isLowVisionMode
                ? {
                    color: lowVisionPalette.textSecondary,
                    fontSize: 18 * lowVisionScale,
                    lineHeight: 25 * lowVisionScale,
                  }
                : null,
            ]}
          >
            {secondaryStatusText}
          </Text>
        </View>

        <View style={[styles.microphoneStage, isLowVisionMode ? styles.microphoneStageLowVision : null]}>
          <View
            pointerEvents="none"
            style={[
              styles.pulseRing,
              styles.outerPulseRing,
              {
                borderColor: colors.ring,
                opacity: assistantState === 'idle' ? 0.14 : 0.42,
                transform: [{ scale: outerRingScale }],
              },
            ]}
          />
          <View
            pointerEvents="none"
            style={[
              styles.pulseRing,
              styles.innerPulseRing,
              {
                borderColor: colors.ring,
                opacity: assistantState === 'idle' ? 0.2 : 0.56,
                transform: [{ scale: innerRingScale }],
              },
            ]}
          />

          <Pressable
            style={({ pressed }) => [
              styles.microphoneButton,
              {
                backgroundColor: colors.button,
                borderColor: colors.border,
                transform: [{ scale: pressed && !buttonBusy ? buttonScale * 0.97 : buttonScale }],
              },
              buttonBusy && styles.microphoneButtonBusy,
            ]}
            onPressIn={handlePressIn}
            onPressOut={handlePressOut}
            onPress={handleAccessiblePress}
            onAccessibilityAction={handleAccessiblePress}
            accessibilityRole="button"
            accessibilityLabel={microphoneButtonLabelText}
            accessibilityHint={buttonAccessibilityHint}
            accessibilityState={{
              busy: buttonBusy,
              disabled: buttonBusy,
              selected: isRecording,
            }}
            accessibilityValue={{ text: `${stateLabelText}. ${secondaryStatusText}` }}
          >
            {assistantState === 'processing' ? (
              <ActivityIndicator size="large" color="#FFFFFF" />
            ) : (
              <FontAwesome5 name="microphone" size={58} color="#FFFFFF" />
            )}
          </Pressable>
        </View>

        {isLowVisionMode && (latestUserMessage || latestAssistantMessage) ? (
          <View
            style={[
              styles.lowVisionConversationPanel,
              {
                backgroundColor: lowVisionPalette.surfaceRaised,
                borderColor: lowVisionPalette.borderStrong,
                shadowColor: lowVisionPalette.borderStrong,
              },
            ]}
          >
            {latestUserMessage ? (
              <View
                style={[
                  styles.lowVisionMessageCard,
                  {
                    backgroundColor: lowVisionPalette.card,
                    borderColor: withAlpha(lowVisionPalette.borderStrong, '8A'),
                  },
                ]}
              >
                <Text
                  style={[
                    styles.lowVisionMessageLabel,
                    {
                      color: lowVisionPalette.textSecondary,
                      fontSize: 16 * lowVisionScale,
                    },
                  ]}
                >
                  {lowVisionCopy.heardLabel}
                </Text>
                <Text
                  selectable
                  style={[
                    styles.lowVisionMessageText,
                    {
                      color: lowVisionPalette.textPrimary,
                      fontSize: 20 * lowVisionScale,
                      lineHeight: 28 * lowVisionScale,
                    },
                  ]}
                >
                  {latestUserMessage.text}
                </Text>
              </View>
            ) : null}

            {latestAssistantMessage ? (
              <View
                style={[
                  styles.lowVisionMessageCard,
                  {
                    backgroundColor: lowVisionPalette.card,
                    borderColor: withAlpha(lowVisionPalette.borderStrong, '8A'),
                  },
                ]}
              >
                <Text
                  style={[
                    styles.lowVisionMessageLabel,
                    {
                      color: lowVisionPalette.textSecondary,
                      fontSize: 16 * lowVisionScale,
                    },
                  ]}
                >
                  {lowVisionCopy.replyLabel}
                </Text>
                <Text
                  selectable
                  accessibilityLiveRegion="polite"
                  style={[
                    styles.lowVisionMessageText,
                    {
                      color: lowVisionPalette.textPrimary,
                      fontSize: 22 * lowVisionScale,
                      lineHeight: 30 * lowVisionScale,
                    },
                  ]}
                >
                  {latestAssistantMessage.text}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#071119',
  },
  backgroundGlowTop: {
    position: 'absolute',
    top: -120,
    right: -70,
    width: 260,
    height: 260,
    borderRadius: 130,
    backgroundColor: 'rgba(59, 130, 246, 0.16)',
  },
  backgroundGlowBottom: {
    position: 'absolute',
    bottom: -60,
    left: -90,
    width: 260,
    height: 260,
    borderRadius: 130,
    backgroundColor: 'rgba(14, 165, 233, 0.12)',
  },
  content: {
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 28,
    justifyContent: 'center',
    gap: 24,
  },
  contentScrollContent: {
    flexGrow: 1,
  },
  contentLowVision: {
    justifyContent: 'flex-start',
    gap: 20,
  },
  statusCard: {
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 18,
    gap: 10,
  },
  statusCardAlert: {
    backgroundColor: '#3A161A',
    borderColor: '#FCA5A5',
  },
  statusText: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '800',
    textAlign: 'center',
  },
  statusHint: {
    color: '#D7E4EA',
    fontSize: 17,
    lineHeight: 24,
    textAlign: 'center',
    fontWeight: '600',
  },
  microphoneStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 320,
  },
  microphoneStageLowVision: {
    flex: 0,
    minHeight: 280,
  },
  lowVisionConversationPanel: {
    borderRadius: 26,
    borderWidth: 2,
    gap: 14,
    padding: 18,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 18,
    elevation: 8,
  },
  lowVisionMessageCard: {
    borderRadius: 22,
    borderWidth: 1,
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  lowVisionMessageLabel: {
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  lowVisionMessageText: {
    fontWeight: '800',
  },
  pulseRing: {
    position: 'absolute',
    borderRadius: 999,
    borderWidth: 1,
  },
  innerPulseRing: {
    width: MICROPHONE_SIZE + 38,
    height: MICROPHONE_SIZE + 38,
  },
  outerPulseRing: {
    width: MICROPHONE_SIZE + 90,
    height: MICROPHONE_SIZE + 90,
  },
  microphoneButton: {
    width: MICROPHONE_SIZE,
    height: MICROPHONE_SIZE,
    borderRadius: MICROPHONE_SIZE / 2,
    borderWidth: 4,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.28,
    shadowRadius: 22,
    elevation: 10,
  },
  microphoneButtonBusy: {
    opacity: 0.92,
  },
});
