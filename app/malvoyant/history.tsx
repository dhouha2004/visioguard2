import { useTranslation } from '@/i18n/LanguageContext';
import { useAppStore, type AssistanceSession } from '@/stores/appStore';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  getLowVisionPalette,
  getLowVisionVisualScale,
  type LowVisionPalette,
  withAlpha,
} from '@/utils/lowVisionTheme';
import { FontAwesome5 } from '@expo/vector-icons';
import React, { useCallback } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

function formatDisplayLabel(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (match) => match.toUpperCase());
}

function getStatusAccent(status: string, palette: LowVisionPalette): string {
  const normalizedStatus = status.trim().toLowerCase();

  if (
    normalizedStatus === 'accepted' ||
    normalizedStatus === 'connected' ||
    normalizedStatus === 'active'
  ) {
    return palette.success;
  }

  if (normalizedStatus === 'pending' || normalizedStatus === 'connecting') {
    return palette.warning;
  }

  if (
    normalizedStatus === 'ended' ||
    normalizedStatus === 'cancelled' ||
    normalizedStatus === 'failed'
  ) {
    return palette.danger;
  }

  return palette.info;
}

function getSessionIconName(sessionType: string): React.ComponentProps<typeof FontAwesome5>['name'] {
  const normalizedType = sessionType.trim().toLowerCase();

  if (normalizedType === 'emergency') {
    return 'exclamation-triangle';
  }

  if (normalizedType === 'help' || normalizedType === 'call') {
    return 'phone-alt';
  }

  return 'history';
}

export default function LowVisionHistory() {
  const { t } = useTranslation();
  const sessions = useAppStore((state) => state.sessions);
  const fontScale = useSettingsStore((state) => state.settings.font_scale);
  const highContrast = useSettingsStore((state) => state.settings.high_contrast);
  const colorTheme = useSettingsStore((state) => state.settings.color_theme);

  const visualScale = getLowVisionVisualScale(fontScale);
  const palette = getLowVisionPalette(highContrast, colorTheme);

  const renderItem = useCallback(
    ({ item }: { item: AssistanceSession }) => {
      const accent = getStatusAccent(item.status, palette);
      const createdAt = new Date(item.created_at).toLocaleString();

      return (
        <View
          accessible
          accessibilityLabel={`${formatDisplayLabel(item.session_type)}. ${formatDisplayLabel(item.status)}. ${createdAt}.`}
          style={[
            styles.card,
            {
              backgroundColor: palette.card,
              borderColor: accent,
              shadowColor: accent,
            },
          ]}
        >
          <View style={styles.cardHeader}>
            <View
              style={[
                styles.cardIconWrap,
                {
                  backgroundColor: withAlpha(accent, '18'),
                  borderColor: withAlpha(accent, '44'),
                },
              ]}
            >
              <FontAwesome5 name={getSessionIconName(item.session_type)} size={22} color={accent} />
            </View>

            <View style={styles.cardTextWrap}>
              <Text
                style={[
                  styles.cardType,
                  {
                    color: palette.textPrimary,
                    fontSize: 18 * visualScale,
                  },
                ]}
              >
                {formatDisplayLabel(item.session_type)}
              </Text>
              <Text
                style={[
                  styles.cardDate,
                  {
                    color: palette.textSecondary,
                    fontSize: 14 * visualScale,
                  },
                ]}
              >
                {createdAt}
              </Text>
            </View>

            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: withAlpha(accent, '16'),
                  borderColor: withAlpha(accent, '52'),
                },
              ]}
            >
              <Text
                style={[
                  styles.cardStatus,
                  {
                    color: accent,
                    fontSize: 13 * visualScale,
                  },
                ]}
              >
                {formatDisplayLabel(item.status)}
              </Text>
            </View>
          </View>
        </View>
      );
    },
    [palette, visualScale]
  );

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: palette.background }]}>
      <View
        style={[
          styles.headerCard,
          {
            backgroundColor: palette.surface,
            borderColor: palette.borderStrong,
          },
        ]}
      >
        <Text
          style={[
            styles.title,
            {
              color: palette.textPrimary,
              fontSize: 26 * visualScale,
            },
          ]}
        >
          {t('home.recentActivity')}
        </Text>
        <Text
          style={[
            styles.subtitle,
            {
              color: palette.textSecondary,
              fontSize: 16 * visualScale,
            },
          ]}
        >
          {sessions.length === 0 ? t('dashboard.noSessions') : t('dashboard.history')}
        </Text>
      </View>

      {sessions.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            {
              backgroundColor: palette.surfaceRaised,
              borderColor: palette.border,
            },
          ]}
        >
          <View
            style={[
              styles.emptyIconWrap,
              {
                backgroundColor: withAlpha(palette.history, '14'),
              },
            ]}
          >
            <FontAwesome5 name="history" size={28} color={palette.history} />
          </View>
          <Text
            style={[
              styles.emptyText,
              {
                color: palette.textPrimary,
                fontSize: 18 * visualScale,
              },
            ]}
          >
            {t('dashboard.noSessions')}
          </Text>
        </View>
      ) : (
        <FlatList
          contentContainerStyle={styles.listContent}
          data={sessions}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 18,
    paddingTop: 18,
  },
  headerCard: {
    borderWidth: 2,
    borderRadius: 26,
    paddingHorizontal: 22,
    paddingVertical: 20,
    marginBottom: 18,
  },
  title: {
    fontWeight: '900',
    marginBottom: 6,
  },
  subtitle: {
    fontWeight: '600',
  },
  listContent: {
    paddingBottom: 20,
    gap: 14,
  },
  emptyCard: {
    flex: 1,
    borderRadius: 30,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 18,
  },
  emptyIconWrap: {
    width: 78,
    height: 78,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    fontWeight: '800',
    textAlign: 'center',
  },
  card: {
    borderRadius: 26,
    borderWidth: 2,
    paddingHorizontal: 18,
    paddingVertical: 18,
    shadowOffset: {
      width: 0,
      height: 10,
    },
    shadowOpacity: 0.16,
    shadowRadius: 18,
    elevation: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  cardIconWrap: {
    width: 54,
    height: 54,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTextWrap: {
    flex: 1,
  },
  cardType: {
    fontWeight: '800',
    marginBottom: 6,
  },
  cardDate: {
    fontWeight: '500',
  },
  statusBadge: {
    minHeight: 42,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardStatus: {
    fontWeight: '800',
    textTransform: 'uppercase',
  },
});
