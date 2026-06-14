import { FontAwesome5 } from '@expo/vector-icons';
import type { PropsWithChildren } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import type { PreAuthModeTheme } from './modeTheme';

type PreAuthScaffoldProps = PropsWithChildren<{
  title: string;
  subtitle: string;
  theme: PreAuthModeTheme;
  progress?: {
    currentStep: number;
    totalSteps: number;
    label: string;
    hint: string;
  };
  titleAccessibilityHint: string;
  subtitleAccessibilityHint: string;
  onBack?: () => void;
  backAccessibilityLabel?: string;
  backAccessibilityHint?: string;
}>;

export function PreAuthScaffold({
  title,
  subtitle,
  theme,
  progress,
  titleAccessibilityHint,
  subtitleAccessibilityHint,
  onBack,
  backAccessibilityLabel,
  backAccessibilityHint,
  children,
}: PreAuthScaffoldProps) {
  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.background }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="always"
        showsVerticalScrollIndicator={false}
      >
        {onBack ? (
          <TouchableOpacity
            style={[styles.backButton, { backgroundColor: theme.panel, borderColor: theme.border }]}
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel={backAccessibilityLabel}
            accessibilityHint={backAccessibilityHint}
            activeOpacity={0.82}
          >
            <FontAwesome5 name="arrow-left" size={16} color={theme.text} />
          </TouchableOpacity>
        ) : null}

        {progress ? (
          <View
            style={styles.progress}
            accessible
            accessibilityRole="text"
            accessibilityLabel={progress.label}
            accessibilityHint={progress.hint}
          >
            <Text style={[styles.progressLabel, { color: theme.mutedText }]}>
              {progress.label}
            </Text>
            <View style={styles.dots}>
              {Array.from({ length: progress.totalSteps }, (_, index) => {
                const completed = index < progress.currentStep;
                const active = index === progress.currentStep - 1;

                return (
                  <View
                    key={index}
                    style={[
                      styles.dot,
                      {
                        backgroundColor: completed ? theme.accent : theme.border,
                      },
                      active && styles.activeDot,
                    ]}
                  />
                );
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.header}>
          <View style={[styles.logoRing, { borderColor: `${theme.accent}66` }]}>
            <FontAwesome5 name="eye" size={38} color={theme.accent} />
          </View>
          <Text
            style={[styles.title, { color: theme.text, fontSize: theme.titleTextSize }]}
            accessibilityRole="header"
            accessibilityLabel={title}
            accessibilityHint={titleAccessibilityHint}
          >
            {title}
          </Text>
          <Text
            style={[styles.subtitle, { color: theme.mutedText }]}
            accessibilityRole="text"
            accessibilityLabel={subtitle}
            accessibilityHint={subtitleAccessibilityHint}
          >
            {subtitle}
          </Text>
        </View>

        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 18,
  },
  backButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: STANDARD_ICON_BUTTON_SIZE / 2,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  progress: {
    alignItems: 'center',
    marginBottom: 16,
  },
  progressLabel: {
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    opacity: 0.9,
  },
  activeDot: {
    width: 30,
  },
  header: {
    alignItems: 'center',
    marginBottom: 18,
  },
  logoRing: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  title: {
    fontWeight: '800',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    textAlign: 'center',
  },
});
