import { FontAwesome5 } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { TouchableOpacity, View } from 'react-native';

export default function Footer() {
    return (
        <View className="absolute bottom-0 left-0 right-0 bg-vg-black border-t border-gray-800 flex-row justify-around items-center h-24 pb-6 px-2">
            
            {/* Home */}
            <TouchableOpacity onPress={()=>router.push('/')}
             className="items-center justify-center w-12 h-12">
                <FontAwesome5 name="home" size={22} color="#6B7280" />
            </TouchableOpacity>

            {/* Explore */}
            <TouchableOpacity
             className="items-center justify-center w-12 h-12">
                <FontAwesome5 name="compass" size={22} color="#6B7280" />
            </TouchableOpacity>

            {/* Add/Create */}
            <TouchableOpacity
             className="items-center justify-center w-12 h-12">
                <FontAwesome5 name="plus-circle" size={22} color="#6B7280" />
            </TouchableOpacity>

            {/* Notifications */}
            <TouchableOpacity
             className="items-center justify-center w-12 h-12">
                <FontAwesome5 name="bell" size={22} color="#6B7280" />
            </TouchableOpacity>

            {/* Settings (Active) */}
            <TouchableOpacity
             className="items-center justify-center w-14 h-14 bg-vg-blue/20 rounded-2xl">
                {/* On utilise la classe text-vg-blue définie dans ton tailwind.config */}
                <FontAwesome5 name="cog" size={22} color="#0066FF" />
            </TouchableOpacity>
            
        </View>
    );
}
