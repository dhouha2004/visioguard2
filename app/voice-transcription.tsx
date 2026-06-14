import { useVoiceTranscription } from '@/hooks/useVoiceTranscription';
import { useTranslation } from '@/i18n/LanguageContext';
import { STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import { FontAwesome5 } from '@expo/vector-icons';
import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type RecordingOptions,
  type RecordingStatus,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const MIN_RECORDED_AUDIO_BYTES = 100;
const RECORDING_OPTIONS: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 64000,
  android: {
    extension: '.m4a',
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
    audioSource: 'voice_recognition',
  },
  ios: {
    extension: '.m4a',
    sampleRate: 16000,
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.HIGH,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {
    mimeType: 'audio/webm',
    bitsPerSecond: 64000,
  },
};

function formatDuration(durationMillis: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMillis / 1000));
  const minutes = Math.floor(totalSeconds / 60)
    .toString()
    .padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');

  return `${minutes}:${seconds}`;
}

export default function VoiceTranscriptionScreen() {
  const { t } = useTranslation();
  const { sendVoiceToBackend, isTranscribing, error } = useVoiceTranscription();
  const pulseScale = useRef(new Animated.Value(1)).current;
  const latestRecorderStatusRef = useRef<RecordingStatus | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>(t('voiceTranscription.ready'));
  const [transcriptText, setTranscriptText] = useState('');
  const handleRecorderStatus = useCallback((status: RecordingStatus) => {
    latestRecorderStatusRef.current = status;
  }, []);
  const recorder = useAudioRecorder(RECORDING_OPTIONS, handleRecorderStatus);
  const recorderState = useAudioRecorderState(recorder);
  const recordingDurationMillis = recorderState.durationMillis ?? 0;

  const resetAudioMode = useCallback(async () => {
    try {
      await setAudioModeAsync({
        allowsRecording: false,
        interruptionMode: 'duckOthers',
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
    } catch (audioModeError) {
      if (__DEV__) {
        console.warn('[VisioGuard] Failed to reset recording mode', audioModeError);
      }
    }
  }, []);

  useEffect(() => {
    setStatusMessage(t('voiceTranscription.ready'));
  }, [t]);

  useEffect(() => {
    if (!error) {
      return;
    }

    setStatusMessage(error);
  }, [error]);

  useEffect(() => {
    if (!isRecording) {
      pulseScale.stopAnimation();
      pulseScale.setValue(1);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseScale, {
          toValue: 1.15,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseScale, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );

    animation.start();

    return () => {
      animation.stop();
      pulseScale.setValue(1);
    };
  }, [isRecording, pulseScale]);

  useEffect(() => {
    return () => {
      latestRecorderStatusRef.current = null;
      void recorder.stop().catch(() => undefined);
      void resetAudioMode();
    };
  }, [recorder, resetAudioMode]);

  const startRecording = useCallback(async () => {
    if (isRecording || isTranscribing) {
      return;
    }

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        const message = t('voiceTranscription.microphoneRequired');
        setStatusMessage(message);
        Alert.alert(t('common.error'), message);
        return;
      }

      setTranscriptText('');
      latestRecorderStatusRef.current = null;
      setStatusMessage(t('voiceTranscription.preparing'));

      await setAudioModeAsync({
        allowsRecording: true,
        allowsBackgroundRecording: false,
        interruptionMode: 'duckOthers',
        playsInSilentMode: true,
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });

      await recorder.prepareToRecordAsync(RECORDING_OPTIONS);
      recorder.record();
      setIsRecording(true);
      setStatusMessage(t('voiceTranscription.recording'));
      console.log('[VisioGuard] Recording started');
    } catch (recordingError) {
      const message =
        recordingError instanceof Error && recordingError.message
          ? recordingError.message
          : t('voiceTranscription.recordingFailed');

      console.warn('[VisioGuard] Failed to start recording', recordingError);
      setStatusMessage(message);
      Alert.alert(t('common.error'), message);
      await resetAudioMode();
    }
  }, [isRecording, isTranscribing, recorder, resetAudioMode, t]);

  const stopRecording = useCallback(async () => {
    if (!isRecording) {
      return;
    }

    setIsRecording(false);
    setStatusMessage(t('voiceTranscription.processing'));

    try {
      await recorder.stop();
      const finalRecorderStatus = latestRecorderStatusRef.current;
      const uri = recorder.uri ?? finalRecorderStatus?.url ?? recorderState.url;

      console.log('[VisioGuard] Recording stopped', { uri });

      if (!uri) {
        throw new Error(t('voiceTranscription.noAudioCaptured'));
      }

      const recordedFile = new File(uri);
      const fileSize = recordedFile.size ?? 0;
      console.log('[VisioGuard] Recording saved to local URI', {
        exists: recordedFile.exists,
        fileSize,
        uri,
      });

      if (!recordedFile.exists || fileSize < MIN_RECORDED_AUDIO_BYTES) {
        throw new Error(t('voiceTranscription.noAudioCaptured'));
      }

      const transcribedText = await sendVoiceToBackend(uri);
      setTranscriptText(transcribedText.trim());
      setStatusMessage(t('voiceTranscription.transcriptionReady'));
    } catch (recordingError) {
      const message =
        recordingError instanceof Error && recordingError.message
          ? recordingError.message
          : t('voiceTranscription.recordingFailed');

      console.warn('[VisioGuard] Recording or transcription failed', recordingError);
      setStatusMessage(message);
      Alert.alert(t('common.error'), message);
    } finally {
      latestRecorderStatusRef.current = null;
      await resetAudioMode();
    }
  }, [isRecording, recorder, recorderState.url, resetAudioMode, sendVoiceToBackend, t]);

  const handlePrimaryAction = useCallback(() => {
    if (isRecording) {
      void stopRecording();
      return;
    }

    void startRecording();
  }, [isRecording, startRecording, stopRecording]);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.iconButton}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <FontAwesome5 name="arrow-left" size={18} color="#FFFFFF" />
          </TouchableOpacity>
          <Text style={styles.title}>{t('voiceTranscription.title')}</Text>
          <View style={styles.topBarSpacer} />
        </View>

        <View style={styles.heroCard}>
          <Text style={styles.heroTitle}>{t('voiceTranscription.title')}</Text>
          <Text style={styles.heroCopy}>{t('voiceTranscription.subtitle')}</Text>
          <Text style={styles.statusText}>{statusMessage}</Text>

          <View style={styles.recordingMetaRow}>
            <View style={[styles.liveBadge, !isRecording && styles.liveBadgeIdle]}>
              <Animated.View
                style={[
                  styles.liveDot,
                  isRecording && {
                    transform: [{ scale: pulseScale }],
                  },
                ]}
              />
              <Text style={styles.liveBadgeText}>
                {isRecording
                  ? t('voiceTranscription.recording')
                  : t('voiceTranscription.ready')}
              </Text>
            </View>
            <Text style={styles.timerText}>
              {t('voiceTranscription.timerLabel')}: {formatDuration(recordingDurationMillis)}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={[
            styles.recordButton,
            isRecording && styles.recordButtonActive,
            isTranscribing && styles.recordButtonDisabled,
          ]}
          onPress={handlePrimaryAction}
          disabled={isTranscribing}
          accessibilityRole="button"
          accessibilityLabel={
            isRecording
              ? t('voiceTranscription.stopRecording')
              : t('voiceTranscription.startRecording')
          }
          accessibilityHint={t('voiceTranscription.subtitle')}
        >
          {isTranscribing ? (
            <>
              <ActivityIndicator size="large" color="#FFFFFF" />
              <Text style={styles.recordButtonText}>{t('voiceTranscription.processing')}</Text>
            </>
          ) : (
            <>
              <FontAwesome5
                name={isRecording ? 'stop-circle' : 'microphone'}
                size={34}
                color="#FFFFFF"
              />
              <Text style={styles.recordButtonText}>
                {isRecording
                  ? t('voiceTranscription.stopRecording')
                  : t('voiceTranscription.startRecording')}
              </Text>
            </>
          )}
        </TouchableOpacity>

        {isTranscribing ? (
          <View style={styles.processingCard}>
            <ActivityIndicator size="small" color="#7DD3FC" />
            <Text style={styles.processingText}>{t('voiceTranscription.processing')}</Text>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('voiceTranscription.latestTranscript')}</Text>
          <View style={styles.transcriptBubble}>
            <Text style={styles.cardBody}>
              {transcriptText || t('voiceTranscription.waitingForTranscript')}
            </Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#071119',
  },
  content: {
    padding: 20,
    gap: 18,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topBarSpacer: {
    width: STANDARD_ICON_BUTTON_SIZE,
  },
  iconButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: STANDARD_ICON_BUTTON_SIZE / 2,
    backgroundColor: '#0F1B26',
    borderWidth: 1,
    borderColor: '#22313D',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
    paddingHorizontal: 12,
  },
  heroCard: {
    backgroundColor: '#0F1B26',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 22,
    gap: 12,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 26,
    fontWeight: '800',
  },
  heroCopy: {
    color: '#A8B8C4',
    fontSize: 15,
    lineHeight: 22,
  },
  statusText: {
    color: '#7DD3FC',
    fontSize: 15,
    fontWeight: '700',
  },
  recordingMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    flexWrap: 'wrap',
  },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 999,
    backgroundColor: '#3F1014',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  liveBadgeIdle: {
    backgroundColor: '#152431',
  },
  liveDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#EF4444',
  },
  liveBadgeText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  timerText: {
    color: '#D7E4EA',
    fontSize: 15,
    fontWeight: '700',
  },
  recordButton: {
    minHeight: 180,
    borderRadius: 999,
    backgroundColor: '#0066FF',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 28,
    borderWidth: 2,
    borderColor: '#60A5FA',
  },
  recordButtonActive: {
    backgroundColor: '#DC2626',
    borderColor: '#FCA5A5',
  },
  recordButtonDisabled: {
    opacity: 0.8,
  },
  recordButtonText: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
  },
  processingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0F1B26',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#22313D',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  processingText: {
    color: '#D7E4EA',
    fontSize: 15,
    fontWeight: '600',
  },
  card: {
    backgroundColor: '#0F1B26',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#22313D',
    padding: 18,
    gap: 12,
  },
  cardTitle: {
    color: '#D7E4EA',
    fontSize: 14,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  transcriptBubble: {
    borderRadius: 18,
    backgroundColor: '#102737',
    borderWidth: 1,
    borderColor: '#1D425A',
    padding: 16,
  },
  cardBody: {
    color: '#FFFFFF',
    fontSize: 16,
    lineHeight: 24,
  },
});
