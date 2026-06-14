import { FontAwesome5 } from '@expo/vector-icons';
import React from 'react';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

type DestinationSearchBarProps = {
  accessibilityLabel: string;
  disabled?: boolean;
  error?: string | null;
  isProcessingVoice?: boolean;
  isRecording?: boolean;
  onChangeText: (value: string) => void;
  onMicPress: () => void;
  onSubmit: () => void;
  placeholder: string;
  statusText?: string | null;
  value: string;
  voiceButtonLabel: string;
};

export function DestinationSearchBar({
  accessibilityLabel,
  disabled = false,
  error,
  isProcessingVoice = false,
  isRecording = false,
  onChangeText,
  onMicPress,
  onSubmit,
  placeholder,
  statusText,
  value,
  voiceButtonLabel,
}: DestinationSearchBarProps) {
  return (
    <View style={styles.container}>
      <View style={styles.searchShell}>
        <FontAwesome5 name="search" size={14} color="#7DD3FC" />

        <TextInput
          style={styles.searchInput}
          value={value}
          onChangeText={onChangeText}
          onSubmitEditing={() => {
            if (!disabled && !isRecording && !isProcessingVoice) {
              onSubmit();
            }
          }}
          placeholder={placeholder}
          placeholderTextColor="#6B7B93"
          accessibilityLabel={accessibilityLabel}
          autoCapitalize="words"
          autoCorrect={false}
          blurOnSubmit
          editable={!disabled && !isRecording && !isProcessingVoice}
          returnKeyType="search"
        />

        <TouchableOpacity
          style={[
            styles.micButton,
            isRecording && styles.micButtonActive,
            isProcessingVoice && styles.micButtonBusy,
            disabled && !isRecording && styles.micButtonDisabled,
          ]}
          onPress={onMicPress}
          disabled={disabled && !isRecording}
          accessibilityRole="button"
          accessibilityLabel={voiceButtonLabel}
        >
          {isProcessingVoice ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <FontAwesome5 name={isRecording ? 'stop' : 'microphone'} size={16} color="#FFFFFF" />
          )}
        </TouchableOpacity>
      </View>

      {statusText ? (
        <View style={styles.statusRow}>
          {isProcessingVoice ? (
            <ActivityIndicator color="#7DD3FC" size="small" />
          ) : (
            <FontAwesome5 name="microphone" size={12} color="#7DD3FC" />
          )}
          <Text style={styles.statusText}>{statusText}</Text>
        </View>
      ) : null}

      {error ? (
        <View style={styles.errorRow}>
          <FontAwesome5 name="exclamation-triangle" size={12} color="#FCA5A5" />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
    marginTop: 16,
  },
  errorRow: {
    alignItems: 'center',
    backgroundColor: 'rgba(63, 16, 16, 0.88)',
    borderColor: 'rgba(248, 113, 113, 0.22)',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorText: {
    color: '#FCA5A5',
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  micButton: {
    alignItems: 'center',
    backgroundColor: '#0284C7',
    borderRadius: 18,
    height: STANDARD_ICON_BUTTON_SIZE,
    justifyContent: 'center',
    width: STANDARD_ICON_BUTTON_SIZE,
  },
  micButtonActive: {
    backgroundColor: '#DC2626',
  },
  micButtonBusy: {
    backgroundColor: '#0369A1',
  },
  micButtonDisabled: {
    opacity: 0.7,
  },
  searchInput: {
    color: '#FFFFFF',
    flex: 1,
    fontSize: 16,
    minHeight: STANDARD_BUTTON_HEIGHT,
    paddingVertical: 12,
  },
  searchShell: {
    alignItems: 'center',
    backgroundColor: 'rgba(9, 18, 30, 0.92)',
    borderColor: 'rgba(80, 164, 214, 0.22)',
    borderRadius: 24,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
  },
  statusRow: {
    alignItems: 'center',
    backgroundColor: 'rgba(7, 15, 24, 0.82)',
    borderColor: 'rgba(80, 164, 214, 0.18)',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  statusText: {
    color: '#D7E4EA',
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
});
