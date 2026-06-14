import { useSettingsStore } from '@/stores/settingsStore';
import { getSettingsRouteForMode } from '@/utils/appRoutes';
import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function Header() {
  const insets = useSafeAreaInsets();
  const mode = useSettingsStore((state) => state.settings.mode);

  return (
    <View
      style={{ paddingTop: insets.top }}
      className="bg-pure-black flex-row justify-between items-center px-6 py-4 border-b border-border-gray"
    >
      <View className="flex-row items-center gap-2">
        <View className="w-10 h-10 bg-white rounded-full items-center justify-center">
          <FontAwesome5 name="eye" size={20} color="black" />
        </View>
        <Text className="text-white text-xl font-bold italic">VisioGuard</Text>
      </View>

      <View className="flex-row gap-3">
        <TouchableOpacity
          onPress={() => router.push(getSettingsRouteForMode(mode) as any)}
          className="w-12 h-12 bg-dark-gray rounded-full items-center justify-center"
        >
          <FontAwesome5 name="cog" size={18} color="white" />
        </TouchableOpacity>

        <TouchableOpacity className="w-12 h-12 bg-visio-blue rounded-full items-center justify-center">
          <FontAwesome5 name="question" size={17} color="white" />
        </TouchableOpacity>
      </View>
    </View>
  );
}
