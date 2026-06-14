import type { PreAuthModeTheme } from './modeTheme';
import { FontAwesome5 } from '@expo/vector-icons';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { STANDARD_BUTTON_HEIGHT } from '@/utils/buttonSizing';

type SocialAuthButtonsProps = {
  disabled?: boolean;
  dividerLabel: string;
  googleLabel: string;
  googleHint: string;
  appleLabel: string;
  appleHint: string;
  theme: PreAuthModeTheme;
  onPressGoogle: () => void;
  onPressApple: () => void;
};

export function SocialAuthButtons({
  disabled,
  dividerLabel,
  googleLabel,
  googleHint,
  appleLabel,
  appleHint,
  theme,
  onPressGoogle,
  onPressApple,
}: SocialAuthButtonsProps) {
  return (
    <View style={styles.wrapper}>
      <View style={styles.dividerRow}>
        <View style={[styles.dividerLine, { backgroundColor: theme.border }]} />
        <Text style={[styles.dividerText, { color: theme.mutedText }]}>{dividerLabel}</Text>
        <View style={[styles.dividerLine, { backgroundColor: theme.border }]} />
      </View>

      <TouchableOpacity
        style={[
          styles.button,
          {
            backgroundColor: '#FFFFFF',
            borderColor: theme.border,
          },
          disabled && styles.disabled,
        ]}
        onPress={onPressGoogle}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={googleLabel}
        accessibilityHint={googleHint}
        accessibilityState={{ disabled: Boolean(disabled) }}
      >
        <FontAwesome5 name="google" size={18} color={theme.accent} />
        <Text style={[styles.buttonText, { color: theme.accent }]}>{googleLabel}</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[
          styles.button,
          {
            backgroundColor: '#FFFFFF',
            borderColor: theme.border,
          },
          disabled && styles.disabled,
        ]}
        onPress={onPressApple}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={appleLabel}
        accessibilityHint={appleHint}
        accessibilityState={{ disabled: Boolean(disabled) }}
      >
        <FontAwesome5 name="apple" size={20} color={theme.accent} />
        <Text style={[styles.buttonText, { color: theme.accent }]}>{appleLabel}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: 8,
    marginTop: 6,
  },
  dividerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  dividerText: {
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  button: {
    minHeight: STANDARD_BUTTON_HEIGHT - 8,
    borderRadius: 14,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  disabled: {
    opacity: 0.65,
  },
});
