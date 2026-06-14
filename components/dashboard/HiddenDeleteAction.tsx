import { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet } from 'react-native';

import { DeleteAlertIcon } from './DeleteAlertIcon';
import { STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';

type HiddenDeleteActionProps = {
  visible: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
};

export function HiddenDeleteAction({
  visible,
  onPress,
  accessibilityLabel = 'Delete alert',
}: HiddenDeleteActionProps) {
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;

  useEffect(() => {
    const animation = visible
      ? Animated.spring(progress, {
          toValue: 1,
          useNativeDriver: true,
          bounciness: 10,
          speed: 18,
        })
      : Animated.timing(progress, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        });

    animation.start();
    return () => {
      animation.stop();
    };
  }, [progress, visible]);

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.shell,
        {
          opacity: progress,
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [18, 0],
              }),
            },
            {
              scale: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.82, 1],
              }),
            },
          ],
        },
      ]}
    >
      <Pressable
        onPress={(event) => {
          event.stopPropagation();
          onPress();
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={({ pressed }) => [
          styles.button,
          pressed && styles.buttonPressed,
        ]}
      >
        <DeleteAlertIcon />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  shell: {
    position: 'absolute',
    top: 14,
    right: 14,
    zIndex: 3,
  },
  button: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: STANDARD_ICON_BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#7F1D1D',
    borderWidth: 1,
    borderColor: '#F87171',
    shadowColor: '#000000',
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  buttonPressed: {
    transform: [{ scale: 0.96 }],
    backgroundColor: '#991B1B',
  },
});
