import { FontAwesome5 } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import type { PreAuthModeTheme } from './modeTheme';

type IconName = ComponentProps<typeof FontAwesome5>['name'];

type AccessibleActionButtonProps = {
  label: string;
  hint: string;
  icon: IconName;
  theme: PreAuthModeTheme;
  disabled?: boolean;
  onPress: () => void;
};

export function AccessibleActionButton({
  label,
  hint,
  icon,
  theme,
  disabled,
  onPress,
}: AccessibleActionButtonProps) {
  return (
    <TouchableOpacity
      style={[
        styles.button,
        {
          minHeight: theme.buttonHeight,
          backgroundColor: disabled ? theme.border : theme.accent,
        },
      ]}
      disabled={disabled}
      onPress={onPress}
      activeOpacity={0.82}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled }}
    >
      <View style={styles.inner}>
        <FontAwesome5 name={icon} size={18} color="#FFFFFF" />
        <Text
          style={styles.label}
          accessibilityRole="text"
          accessibilityLabel={label}
          accessibilityHint={hint}
        >
          {label}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    marginTop: 18,
  },
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  label: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
});
