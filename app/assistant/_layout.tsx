import { useTranslation } from '@/i18n/LanguageContext';
import { FontAwesome5 } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function AssistantRouteLayout() {
  const { t } = useTranslation();
  const { bottom } = useSafeAreaInsets();
  const tabBarBottomPadding = Math.max(bottom, 10);
  const tabBarHeight = 60 + tabBarBottomPadding;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: '#0A0A1A',
          borderTopColor: '#1A1A2E',
          height: tabBarHeight,
          paddingBottom: tabBarBottomPadding,
        },
        tabBarActiveTintColor: '#FF6600',
        tabBarInactiveTintColor: '#666',
        tabBarLabelStyle: { fontSize: 13, fontWeight: '600' },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: t('dashboard.title'),
          tabBarIcon: ({ color }) => <FontAwesome5 name="tachometer-alt" size={24} color={color} />,
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: t('dashboard.history'),
          tabBarIcon: ({ color }) => <FontAwesome5 name="history" size={24} color={color} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t('assistantSettings.settings'),
          tabBarIcon: ({ color }) => <FontAwesome5 name="user-cog" size={24} color={color} />,
        }}
      />
    </Tabs>
  );
}
