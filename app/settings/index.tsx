import { PairingCodeProfileSection } from '@/components/PairingCodeProfileSection';
import { useLanguage } from '@/i18n/LanguageContext';
import { hapticFeedback } from '@/services/accessibility';
import { api } from '@/services/apiClient';
import {
  useSettingsStore,
  type AppLanguage,
  type AppTheme,
  type UserSettings,
} from '@/stores/settingsStore';
import { resetClientSession } from '@/utils/authSession';
import { STANDARD_BUTTON_HEIGHT, STANDARD_ICON_BUTTON_SIZE } from '@/utils/buttonSizing';
import {
  getLowVisionPalette,
  getLowVisionVisualScale,
  withAlpha,
} from '@/utils/lowVisionTheme';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { type ReactNode } from 'react';
import {
  Alert,
  Image,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

type SettingsPalette = ReturnType<typeof getLowVisionPalette>;
type IconName = React.ComponentProps<typeof FontAwesome5>['name'];

const LANGUAGE_OPTIONS: AppLanguage[] = ['fr', 'en', 'ar'];
const THEME_OPTIONS: AppTheme[] = ['dark', 'light'];

export default function SettingsScreen() {
  const { setLanguage, t } = useLanguage();
  const settings = useSettingsStore((state) => state.settings);
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const fullName = useSettingsStore((state) => state.fullName);
  const email = useSettingsStore((state) => state.email);
  const avatarUrl = useSettingsStore((state) => state.avatarUrl);
  const { bottom } = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const palette = getLowVisionPalette(settings.high_contrast, settings.color_theme);
  const visualScale = getLowVisionVisualScale(settings.font_scale);
  const language = settings.language;
  const colorTheme = settings.color_theme;
  const shouldShowPairingCode = settings.mode === 'blind' || settings.mode === 'low_vision';
  const isWideLayout = width >= 920;

  const accountTypeLabel = String(t(`preauth.auth.modeNames.${settings.mode}`));
  const accountTypeDescription = String(
    t('settings.accountTypeFixed', {
      defaultValue: 'Selected during onboarding and locked after account creation.',
    })
  );
  const displayName =
    fullName?.trim() ||
    String(
      t('settings.profileTitle', {
        defaultValue: 'VisioGuard profile',
      })
    );
  const profileSummary =
    email?.trim() ||
    String(
      t('settings.profileSummary', {
        defaultValue: 'Review accessibility, privacy, and connection options.',
      })
    );
  const languageLabel = String(t(`languageNames.${language}`));
  const avatarInitial =
    displayName.trim().charAt(0).toUpperCase() ||
    accountTypeLabel.trim().charAt(0).toUpperCase() ||
    'V';

  const persistSettings = async (partial: Partial<UserSettings>) => {
    updateSettings(partial);

    try {
      await api.patch('/users/me/settings', partial);
    } catch {
      // Offline updates still apply locally.
    }
  };

  const handleLanguageChange = async (nextLanguage: AppLanguage) => {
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
  };

  const handleThemeChange = async (nextTheme: AppTheme) => {
    if (nextTheme === colorTheme) {
      return;
    }

    await hapticFeedback('light');
    await persistSettings({ color_theme: nextTheme });
  };

  const handleFontScaleChange = async (direction: 'decrease' | 'increase') => {
    const delta = direction === 'increase' ? 0.15 : -0.15;
    const nextFontScale = Number(
      Math.max(1, Math.min(settings.font_scale + delta, 1.8)).toFixed(2)
    );

    if (nextFontScale === settings.font_scale) {
      return;
    }

    await hapticFeedback('light');
    await persistSettings({ font_scale: nextFontScale });
  };

  const handleToggleSetting = async (
    key: 'private_mode' | 'tts_enabled' | 'haptics_enabled' | 'high_contrast',
    value: boolean
  ) => {
    await hapticFeedback('light');
    await persistSettings({ [key]: value } as Partial<UserSettings>);
  };

  const handleLogout = async () => {
    Alert.alert(String(t('auth.logout')), String(t('auth.logoutConfirm')), [
      { text: String(t('common.cancel')), style: 'cancel' },
      {
        text: String(t('auth.logout')),
        style: 'destructive',
        onPress: () => {
          resetClientSession();
          router.replace('/preauth/login' as any);
        },
      },
    ]);
  };

  const handleDeleteAccount = async () => {
    Alert.alert(String(t('auth.deleteAccount')), String(t('auth.deleteConfirm')), [
      { text: String(t('common.cancel')), style: 'cancel' },
      {
        text: String(t('auth.deleteAccount')),
        style: 'destructive',
        onPress: async () => {
          try {
            await api.delete('/users/me');
            resetClientSession();
            router.replace('/preauth/login' as any);
          } catch (error: any) {
            Alert.alert(String(t('common.error')), error?.message || String(t('common.error')));
          }
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: palette.background }]}>
      <View
        pointerEvents="none"
        style={[
          styles.backgroundGlowTop,
          { backgroundColor: withAlpha(palette.primary, settings.high_contrast ? '24' : '18') },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.backgroundGlowBottom,
          { backgroundColor: withAlpha(palette.info, settings.high_contrast ? '20' : '14') },
        ]}
      />

      <View style={styles.screen}>
        <View style={styles.headerShell}>
          <View
            style={[
              styles.header,
              isWideLayout ? styles.headerWide : null,
              {
                backgroundColor: palette.surface,
                borderColor: palette.borderStrong,
              },
            ]}
          >
            <TouchableOpacity
              style={[
                styles.headerBackButton,
                {
                  backgroundColor: palette.card,
                  borderColor: palette.border,
                },
              ]}
              onPress={() => router.back()}
              activeOpacity={0.88}
              accessibilityRole="button"
              accessibilityLabel={String(t('common.back'))}
              accessibilityHint={String(
                t('accessibility.doubleTapGoBack', {
                  defaultValue: 'Double tap to return to the previous screen.',
                })
              )}
            >
              <FontAwesome5 name="arrow-left" size={18} color={palette.textPrimary} />
            </TouchableOpacity>

            <View style={styles.headerTextWrap}>
              <Text
                accessibilityRole="header"
                style={[
                  styles.headerTitle,
                  {
                    color: palette.textPrimary,
                    fontSize: Math.min(30, 24 * visualScale),
                    lineHeight: Math.min(34, 29 * visualScale),
                  },
                ]}
              >
                {t('settings.title')}
              </Text>
              <Text
                style={[
                  styles.headerSubtitle,
                  {
                    color: palette.textSecondary,
                    fontSize: 14 * visualScale,
                    lineHeight: 20 * visualScale,
                  },
                ]}
              >
                {t('settings.screenSubtitle', {
                  defaultValue:
                    'Everything important is grouped here so accessibility, privacy, and connection tools stay easy to reach.',
                })}
              </Text>
            </View>
          </View>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: bottom + 28 },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.contentInner, isWideLayout ? styles.contentInnerWide : null]}>
            {shouldShowPairingCode ? <PairingCodeProfileSection language={language} /> : null}

            <View
              style={[
                styles.heroCard,
                {
                  backgroundColor: palette.surfaceRaised,
                  borderColor: palette.borderStrong,
                },
              ]}
            >
              <View
                style={[
                  styles.heroBadge,
                  {
                    backgroundColor: withAlpha(palette.primary, '16'),
                    borderColor: withAlpha(palette.primary, '42'),
                  },
                ]}
              >
                <View style={[styles.heroBadgeDot, { backgroundColor: palette.primary }]} />
                <Text
                  style={[
                    styles.heroBadgeText,
                    {
                      color: palette.primary,
                      fontSize: 12 * visualScale,
                    },
                  ]}
                >
                  VisioGuard
                </Text>
              </View>

              <View style={styles.heroIdentityRow}>
                {avatarUrl ? (
                  <Image
                    source={{ uri: avatarUrl }}
                    style={[
                      styles.heroAvatar,
                      {
                        backgroundColor: palette.card,
                        borderColor: palette.borderStrong,
                      },
                    ]}
                    accessibilityRole="image"
                    accessibilityLabel={String(
                      t('settings.profileAvatarLabel', {
                        defaultValue: 'Profile picture',
                      })
                    )}
                  />
                ) : (
                  <View
                    style={[
                      styles.heroAvatarFallback,
                      {
                        backgroundColor: withAlpha(palette.primary, '16'),
                        borderColor: withAlpha(palette.primary, '42'),
                      },
                    ]}
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={String(
                      t('settings.profileAvatarFallbackLabel', {
                        defaultValue: 'Profile avatar placeholder',
                      })
                    )}
                  >
                    <Text
                      style={[
                        styles.heroAvatarFallbackText,
                        {
                          color: palette.primary,
                          fontSize: 26 * visualScale,
                        },
                      ]}
                    >
                      {avatarInitial}
                    </Text>
                  </View>
                )}

                <View style={styles.heroIdentityCopy}>
                  <Text
                    style={[
                      styles.heroTitle,
                      {
                        color: palette.textPrimary,
                        fontSize: Math.min(28, 23 * visualScale),
                        lineHeight: Math.min(33, 28 * visualScale),
                      },
                    ]}
                  >
                    {displayName}
                  </Text>
                  <Text
                    style={[
                      styles.heroDescription,
                      {
                        color: palette.textSecondary,
                        fontSize: 14 * visualScale,
                        lineHeight: 20 * visualScale,
                      },
                    ]}
                  >
                    {profileSummary}
                  </Text>
                </View>
              </View>

              <View style={styles.heroMetaRow}>
                <View
                  style={[
                    styles.heroMetaChip,
                    {
                      backgroundColor: palette.card,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <FontAwesome5 name="id-card" size={14} color={palette.info} />
                  <Text
                    style={[
                      styles.heroMetaChipText,
                      {
                        color: palette.textPrimary,
                        fontSize: 13 * visualScale,
                      },
                    ]}
                  >
                    {accountTypeLabel}
                  </Text>
                </View>

                <View
                  style={[
                    styles.heroMetaChip,
                    {
                      backgroundColor: palette.card,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <FontAwesome5 name="language" size={14} color={palette.primary} />
                  <Text
                    style={[
                      styles.heroMetaChipText,
                      {
                        color: palette.textPrimary,
                        fontSize: 13 * visualScale,
                      },
                    ]}
                  >
                    {languageLabel}
                  </Text>
                </View>
              </View>
            </View>

            <SectionCard
              description={String(
                t('settings.displaySectionDescription', {
                  defaultValue:
                    'Adjust how the interface looks and reads before changing deeper preferences.',
                })
              )}
              palette={palette}
              title={String(
                t('settings.displaySectionTitle', {
                  defaultValue: 'Display and language',
                })
              )}
              visualScale={visualScale}
            >
              <View style={styles.languageBlock}>
                <Text
                  style={[
                    styles.fieldLabel,
                    {
                      color: palette.textPrimary,
                      fontSize: 15 * visualScale,
                    },
                  ]}
                >
                  {t('settings.language')}
                </Text>
                <Text
                  style={[
                    styles.fieldDescription,
                    {
                      color: palette.textSecondary,
                      fontSize: 13 * visualScale,
                      lineHeight: 18 * visualScale,
                    },
                  ]}
                >
                  {t('settings.languageDescription', {
                    defaultValue: 'Choose the language used across the app.',
                  })}
                </Text>

                <View style={styles.languageChipRow}>
                  {LANGUAGE_OPTIONS.map((option) => {
                    const isSelected = language === option;

                    return (
                      <TouchableOpacity
                        key={option}
                        style={[
                          styles.languageChip,
                          {
                            backgroundColor: isSelected
                              ? withAlpha(palette.primary, '18')
                              : palette.card,
                            borderColor: isSelected ? palette.primary : palette.border,
                          },
                        ]}
                        onPress={() => void handleLanguageChange(option)}
                        activeOpacity={0.88}
                        accessibilityRole="button"
                        accessibilityLabel={String(t(`languageNames.${option}`))}
                        accessibilityHint={String(t('accessibility.doubleTapSelect'))}
                        accessibilityState={{ selected: isSelected }}
                      >
                        <Text
                          style={[
                            styles.languageChipText,
                            {
                              color: isSelected ? palette.primary : palette.textPrimary,
                              fontSize: 14 * visualScale,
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

              <View style={styles.languageBlock}>
                <Text
                  style={[
                    styles.fieldLabel,
                    {
                      color: palette.textPrimary,
                      fontSize: 15 * visualScale,
                    },
                  ]}
                >
                  {t('settings.theme', {
                    defaultValue: 'Theme',
                  })}
                </Text>
                <Text
                  style={[
                    styles.fieldDescription,
                    {
                      color: palette.textSecondary,
                      fontSize: 13 * visualScale,
                      lineHeight: 18 * visualScale,
                    },
                  ]}
                >
                  {t('settings.themeDescription', {
                    defaultValue: 'Choose whether the interface uses a dark or light color theme.',
                  })}
                </Text>

                <View style={styles.languageChipRow}>
                  {THEME_OPTIONS.map((option) => {
                    const isSelected = colorTheme === option;

                    return (
                      <TouchableOpacity
                        key={option}
                        style={[
                          styles.languageChip,
                          styles.themeChip,
                          {
                            backgroundColor: isSelected
                              ? withAlpha(palette.primary, '18')
                              : palette.card,
                            borderColor: isSelected ? palette.primary : palette.border,
                          },
                        ]}
                        onPress={() => void handleThemeChange(option)}
                        activeOpacity={0.88}
                        accessibilityRole="button"
                        accessibilityLabel={String(
                          t(option === 'dark' ? 'settings.darkMode' : 'settings.lightMode', {
                            defaultValue: option === 'dark' ? 'Dark' : 'Light',
                          })
                        )}
                        accessibilityHint={String(t('accessibility.doubleTapSelect'))}
                        accessibilityState={{ selected: isSelected }}
                      >
                        <FontAwesome5
                          name={option === 'dark' ? 'moon' : 'sun'}
                          size={13}
                          color={isSelected ? palette.primary : palette.textSecondary}
                        />
                        <Text
                          style={[
                            styles.languageChipText,
                            {
                              color: isSelected ? palette.primary : palette.textPrimary,
                              fontSize: 14 * visualScale,
                            },
                          ]}
                        >
                          {t(option === 'dark' ? 'settings.darkMode' : 'settings.lightMode', {
                            defaultValue: option === 'dark' ? 'Dark' : 'Light',
                          })}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View
                style={[
                  styles.fontScaleCard,
                  {
                    backgroundColor: palette.card,
                    borderColor: palette.border,
                  },
                ]}
              >
                <View style={styles.fontScaleCopy}>
                  <Text
                    style={[
                      styles.settingTitle,
                      {
                        color: palette.textPrimary,
                        fontSize: 16 * visualScale,
                      },
                    ]}
                  >
                    {t('settings.fontSize')}
                  </Text>
                  <Text
                    style={[
                      styles.settingDescription,
                      {
                        color: palette.textSecondary,
                        fontSize: 13 * visualScale,
                        lineHeight: 18 * visualScale,
                      },
                    ]}
                  >
                    {t('settings.fontSizeDescription', {
                      defaultValue: 'Increase or reduce text size for easier reading.',
                    })}
                  </Text>
                </View>

                <View style={styles.fontScaleControls}>
                  <TouchableOpacity
                    style={[
                      styles.fontScaleButton,
                      {
                        backgroundColor: palette.surface,
                        borderColor: palette.border,
                        opacity: settings.font_scale <= 1 ? 0.45 : 1,
                      },
                    ]}
                    onPress={() => void handleFontScaleChange('decrease')}
                    activeOpacity={0.85}
                    disabled={settings.font_scale <= 1}
                    accessibilityRole="button"
                    accessibilityLabel={String(
                      t('settings.decreaseFontSize', {
                        defaultValue: 'Decrease font size',
                      })
                    )}
                  >
                    <FontAwesome5 name="minus" size={14} color={palette.textPrimary} />
                  </TouchableOpacity>

                  <View
                    style={[
                      styles.fontScaleValue,
                      {
                        backgroundColor: palette.surface,
                        borderColor: palette.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.fontScaleValueText,
                        {
                          color: palette.textPrimary,
                          fontSize: 13 * visualScale,
                        },
                      ]}
                    >
                      {`${Math.round(settings.font_scale * 100)}%`}
                    </Text>
                  </View>

                  <TouchableOpacity
                    style={[
                      styles.fontScaleButton,
                      {
                        backgroundColor: palette.surface,
                        borderColor: palette.border,
                        opacity: settings.font_scale >= 1.8 ? 0.45 : 1,
                      },
                    ]}
                    onPress={() => void handleFontScaleChange('increase')}
                    activeOpacity={0.85}
                    disabled={settings.font_scale >= 1.8}
                    accessibilityRole="button"
                    accessibilityLabel={String(
                      t('settings.increaseFontSize', {
                        defaultValue: 'Increase font size',
                      })
                    )}
                  >
                    <FontAwesome5 name="plus" size={14} color={palette.textPrimary} />
                  </TouchableOpacity>
                </View>
              </View>

              <SettingToggleCard
                description={String(
                  t('settings.highContrastDescription', {
                    defaultValue: 'Boost contrast for labels, buttons, and text blocks.',
                  })
                )}
                icon="adjust"
                onToggle={(value) => void handleToggleSetting('high_contrast', value)}
                palette={palette}
                title={String(t('settings.highContrast'))}
                value={settings.high_contrast}
                visualScale={visualScale}
              />
            </SectionCard>

            <SectionCard
              description={String(
                t('settings.accessibilitySectionDescription', {
                  defaultValue:
                    'Choose how the app speaks and responds so feedback stays comfortable and clear.',
                })
              )}
              palette={palette}
              title={String(
                t('settings.accessibilitySectionTitle', {
                  defaultValue: 'Accessibility and feedback',
                })
              )}
              visualScale={visualScale}
            >
              <SettingToggleCard
                description={String(
                  t('settings.ttsDescription', {
                    defaultValue: 'Read labels, results, and guidance aloud automatically.',
                  })
                )}
                icon="volume-up"
                onToggle={(value) => void handleToggleSetting('tts_enabled', value)}
                palette={palette}
                title={String(t('settings.tts'))}
                value={settings.tts_enabled}
                visualScale={visualScale}
              />


              <SettingToggleCard
                description={String(
                  t('settings.hapticsDescription', {
                    defaultValue: 'Use vibration for confirmations and important actions.',
                  })
                )}
                icon="mobile-alt"
                onToggle={(value) => void handleToggleSetting('haptics_enabled', value)}
                palette={palette}
                title={String(t('settings.haptics'))}
                value={settings.haptics_enabled}
                visualScale={visualScale}
              />
            </SectionCard>

            <SectionCard
              description={String(
                t('settings.connectionSectionDescription', {
                  defaultValue:
                    'Manage your assistant link and keep pairing information easy to access.',
                })
              )}
              palette={palette}
              title={String(
                t('settings.connectionSectionTitle', {
                  defaultValue: 'Connection and support',
                })
              )}
              visualScale={visualScale}
            >
              <NavigationCard
                accent={palette.info}
                description={
                  shouldShowPairingCode
                    ? String(
                        t('pairing.manageConnectionDescription', {
                          defaultValue:
                            'Review your assistant connection and reconnect if needed.',
                        })
                      )
                    : String(
                        t('pairing.connectSubtitle', {
                          defaultValue:
                            'Enter the assistant code to link this account with support.',
                        })
                      )
                }
                icon="link"
                onPress={() => router.push('/pairing' as any)}
                palette={palette}
                title={
                  shouldShowPairingCode
                    ? String(
                        t('pairing.manageConnection', {
                          defaultValue: 'Manage assistant connection',
                        })
                      )
                    : String(
                        t('pairing.connectTitle', {
                          defaultValue: 'Connect to assistant',
                        })
                      )
                }
                visualScale={visualScale}
              />
            </SectionCard>

            <SectionCard
              description={String(
                t('settings.privacySectionDescription', {
                  defaultValue:
                    'Control data handling and review the permissions this app needs to help you.',
                })
              )}
              palette={palette}
              title={String(
                t('settings.privacySectionTitle', {
                  defaultValue: 'Privacy and permissions',
                })
              )}
              visualScale={visualScale}
            >
              <SettingToggleCard
                description={String(
                  t('settings.privateModeDesc', {
                    defaultValue:
                      'When enabled, no images or audio are stored on the server after processing.',
                  })
                )}
                icon="user-secret"
                onToggle={(value) => void handleToggleSetting('private_mode', value)}
                palette={palette}
                title={String(t('settings.privateMode'))}
                value={settings.private_mode}
                visualScale={visualScale}
              />

              <NavigationCard
                accent={palette.primary}
                description={String(
                  t('settings.permissionsDescription', {
                    defaultValue:
                      'Review camera, microphone, location, and notification access.',
                  })
                )}
                icon="shield-alt"
                onPress={() => router.push('/settings/permissions' as any)}
                palette={palette}
                title={String(t('settings.permissions'))}
                visualScale={visualScale}
              />

              <NavigationCard
                accent={palette.warning}
                description={String(
                  t('settings.privacyDescription', {
                    defaultValue:
                      'Read more about retention, cleanup, and privacy-related controls.',
                  })
                )}
                icon="lock"
                onPress={() => router.push('/settings/privacy' as any)}
                palette={palette}
                title={String(t('settings.privacy'))}
                visualScale={visualScale}
              />
            </SectionCard>

            <SectionCard
              description={accountTypeDescription}
              palette={palette}
              title={String(
                t('settings.accountSectionTitle', {
                  defaultValue: 'Account',
                })
              )}
              visualScale={visualScale}
            >
              <View
                style={[
                  styles.accountTypeCard,
                  {
                    backgroundColor: palette.card,
                    borderColor: palette.border,
                  },
                ]}
                accessible
                accessibilityRole="text"
                accessibilityLabel={String(
                  t('settings.accountTypeAccessibility', {
                    defaultValue: `Your account type is ${accountTypeLabel}.`,
                  })
                )}
              >
                <View
                  style={[
                    styles.settingIconWrap,
                    {
                      backgroundColor: withAlpha(palette.info, '18'),
                      borderColor: withAlpha(palette.info, '44'),
                    },
                  ]}
                >
                  <FontAwesome5 name="id-card" size={18} color={palette.info} />
                </View>

                <View style={styles.accountTypeCopy}>
                  <Text
                    style={[
                      styles.settingTitle,
                      {
                        color: palette.textPrimary,
                        fontSize: 16 * visualScale,
                      },
                    ]}
                  >
                    {t('settings.accountType', { defaultValue: 'Account type' })}
                  </Text>
                  <Text
                    style={[
                      styles.settingDescription,
                      {
                        color: palette.textSecondary,
                        fontSize: 13 * visualScale,
                        lineHeight: 18 * visualScale,
                      },
                    ]}
                  >
                    {accountTypeLabel}
                  </Text>
                </View>

                <View
                  style={[
                    styles.accountTypeLock,
                    {
                      backgroundColor: palette.surface,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <FontAwesome5 name="lock" size={14} color={palette.textSecondary} />
                </View>
              </View>

              <TouchableOpacity
                style={[
                  styles.logoutButton,
                  {
                    backgroundColor: withAlpha(palette.danger, '10'),
                    borderColor: withAlpha(palette.danger, '42'),
                  },
                ]}
                onPress={() => void handleLogout()}
                activeOpacity={0.88}
                accessibilityRole="button"
                accessibilityLabel={String(t('auth.logout'))}
              >
                <FontAwesome5 name="sign-out-alt" size={16} color={palette.danger} />
                <Text
                  style={[
                    styles.logoutText,
                    {
                      color: palette.danger,
                      fontSize: 16 * visualScale,
                    },
                  ]}
                >
                  {t('auth.logout')}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.deleteButton}
                onPress={() => void handleDeleteAccount()}
                activeOpacity={0.82}
                accessibilityRole="button"
                accessibilityLabel={String(t('auth.deleteAccount'))}
              >
                <FontAwesome5 name="trash" size={14} color={palette.danger} />
                <Text
                  style={[
                    styles.deleteText,
                    {
                      color: palette.danger,
                      fontSize: 13 * visualScale,
                    },
                  ]}
                >
                  {t('auth.deleteAccount')}
                </Text>
              </TouchableOpacity>
            </SectionCard>
          </View>
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

type SectionCardProps = {
  children: ReactNode;
  description: string;
  palette: SettingsPalette;
  title: string;
  visualScale: number;
};

function SectionCard({ children, description, palette, title, visualScale }: SectionCardProps) {
  return (
    <View
      style={[
        styles.sectionCard,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
        },
      ]}
    >
      <View style={styles.sectionHeader}>
        <Text
          style={[
            styles.sectionTitle,
            {
              color: palette.textPrimary,
              fontSize: 18 * visualScale,
            },
          ]}
        >
          {title}
        </Text>
        <Text
          style={[
            styles.sectionDescription,
            {
              color: palette.textSecondary,
              fontSize: 13 * visualScale,
              lineHeight: 19 * visualScale,
            },
          ]}
        >
          {description}
        </Text>
      </View>

      <View style={styles.sectionBody}>{children}</View>
    </View>
  );
}

type SettingToggleCardProps = {
  description: string;
  icon: IconName;
  onToggle: (value: boolean) => void;
  palette: SettingsPalette;
  title: string;
  value: boolean;
  visualScale: number;
};

function SettingToggleCard({
  description,
  icon,
  onToggle,
  palette,
  title,
  value,
  visualScale,
}: SettingToggleCardProps) {
  return (
    <View
      style={[
        styles.settingCard,
        {
          backgroundColor: palette.card,
          borderColor: palette.border,
        },
      ]}
    >
      <View
        style={[
          styles.settingIconWrap,
          {
            backgroundColor: withAlpha(palette.primary, '16'),
            borderColor: withAlpha(palette.primary, '40'),
          },
        ]}
      >
        <FontAwesome5 name={icon} size={18} color={palette.primary} />
      </View>

      <View style={styles.settingCopy}>
        <Text
          style={[
            styles.settingTitle,
            {
              color: palette.textPrimary,
              fontSize: 16 * visualScale,
            },
          ]}
        >
          {title}
        </Text>
        <Text
          style={[
            styles.settingDescription,
            {
              color: palette.textSecondary,
              fontSize: 13 * visualScale,
              lineHeight: 18 * visualScale,
            },
          ]}
        >
          {description}
        </Text>
      </View>

      <Switch
        value={value}
        onValueChange={onToggle}
        trackColor={{ false: palette.border, true: palette.primary }}
        thumbColor="#FFFFFF"
        ios_backgroundColor={palette.border}
        accessibilityLabel={title}
        accessibilityHint={description}
      />
    </View>
  );
}

type NavigationCardProps = {
  accent: string;
  description: string;
  icon: IconName;
  onPress: () => void;
  palette: SettingsPalette;
  title: string;
  visualScale: number;
};

function NavigationCard({
  accent,
  description,
  icon,
  onPress,
  palette,
  title,
  visualScale,
}: NavigationCardProps) {
  return (
    <TouchableOpacity
      style={[
        styles.navigationCard,
        {
          backgroundColor: palette.card,
          borderColor: palette.border,
        },
      ]}
      onPress={onPress}
      activeOpacity={0.88}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={description}
    >
      <View
        style={[
          styles.settingIconWrap,
          {
            backgroundColor: withAlpha(accent, '16'),
            borderColor: withAlpha(accent, '40'),
          },
        ]}
      >
        <FontAwesome5 name={icon} size={18} color={accent} />
      </View>

      <View style={styles.settingCopy}>
        <Text
          style={[
            styles.settingTitle,
            {
              color: palette.textPrimary,
              fontSize: 16 * visualScale,
            },
          ]}
        >
          {title}
        </Text>
        <Text
          style={[
            styles.settingDescription,
            {
              color: palette.textSecondary,
              fontSize: 13 * visualScale,
              lineHeight: 18 * visualScale,
            },
          ]}
        >
          {description}
        </Text>
      </View>

      <View
        style={[
          styles.navigationArrowWrap,
          {
            backgroundColor: palette.surface,
            borderColor: palette.border,
          },
        ]}
      >
        <FontAwesome5 name="chevron-right" size={14} color={palette.textSecondary} />
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  backgroundGlowTop: {
    position: 'absolute',
    top: -140,
    right: -100,
    width: 320,
    height: 320,
    borderRadius: 160,
  },
  backgroundGlowBottom: {
    position: 'absolute',
    bottom: -140,
    left: -110,
    width: 320,
    height: 320,
    borderRadius: 160,
  },
  screen: {
    flex: 1,
  },
  headerShell: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 8,
  },
  header: {
    minHeight: 92,
    borderRadius: 28,
    borderWidth: 3,
    paddingHorizontal: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    shadowColor: '#02060C',
    shadowOffset: {
      width: 0,
      height: 14,
    },
    shadowOpacity: 0.24,
    shadowRadius: 24,
    elevation: 10,
  },
  headerWide: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 840,
  },
  headerBackButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: 18,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  headerTitle: {
    fontWeight: '900',
  },
  headerSubtitle: {
    fontWeight: '600',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 8,
  },
  contentInner: {
    width: '100%',
    gap: 18,
  },
  contentInnerWide: {
    alignSelf: 'center',
    maxWidth: 840,
  },
  heroCard: {
    borderRadius: 30,
    borderWidth: 3,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
    shadowColor: '#02060C',
    shadowOffset: {
      width: 0,
      height: 14,
    },
    shadowOpacity: 0.2,
    shadowRadius: 22,
    elevation: 8,
  },
  heroBadge: {
    alignSelf: 'flex-start',
    minHeight: 32,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heroBadgeDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  heroBadgeText: {
    fontWeight: '800',
  },
  heroTitle: {
    fontWeight: '900',
  },
  heroDescription: {
    fontWeight: '600',
  },
  heroIdentityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  heroIdentityCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  heroAvatar: {
    width: 76,
    height: 76,
    borderRadius: 24,
    borderWidth: 2,
  },
  heroAvatarFallback: {
    width: 76,
    height: 76,
    borderRadius: 24,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroAvatarFallbackText: {
    fontWeight: '900',
  },
  heroMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  heroMetaChip: {
    minHeight: 42,
    borderRadius: 16,
    borderWidth: 2,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heroMetaChipText: {
    fontWeight: '700',
  },
  sectionCard: {
    borderRadius: 28,
    borderWidth: 2,
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 14,
  },
  sectionHeader: {
    gap: 6,
  },
  sectionTitle: {
    fontWeight: '900',
  },
  sectionDescription: {
    fontWeight: '600',
  },
  sectionBody: {
    gap: 12,
  },
  languageBlock: {
    gap: 8,
  },
  fieldLabel: {
    fontWeight: '800',
  },
  fieldDescription: {
    fontWeight: '600',
  },
  languageChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  languageChip: {
    minWidth: 84,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    borderWidth: 2,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  languageChipText: {
    fontWeight: '700',
  },
  themeChip: {
    flexDirection: 'row',
    gap: 8,
  },
  fontScaleCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 14,
  },
  fontScaleCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  fontScaleControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
  },
  fontScaleButton: {
    width: STANDARD_ICON_BUTTON_SIZE,
    height: STANDARD_ICON_BUTTON_SIZE,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontScaleValue: {
    minWidth: 70,
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  fontScaleValueText: {
    fontWeight: '800',
  },
  settingCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  navigationCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  settingIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  settingTitle: {
    fontWeight: '800',
  },
  settingDescription: {
    fontWeight: '600',
  },
  navigationArrowWrap: {
    width: 34,
    height: 34,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountTypeCard: {
    borderRadius: 22,
    borderWidth: 2,
    paddingHorizontal: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  accountTypeCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  accountTypeLock: {
    width: 34,
    height: 34,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 20,
    borderWidth: 2,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  logoutText: {
    fontWeight: '800',
  },
  deleteButton: {
    minHeight: STANDARD_BUTTON_HEIGHT,
    borderRadius: 16,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  deleteText: {
    fontWeight: '700',
  },
});
