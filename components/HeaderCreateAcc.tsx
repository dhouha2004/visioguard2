import { FontAwesome5 } from '@expo/vector-icons';
import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function HeaderCreateAcc() {
    {/* besh header yji teht camera talifoun mosh fou9ha (wraha)*/}
const insets = useSafeAreaInsets();
  return (
   <View style={{ paddingTop: insets.top }}  className="flex-row items-center justify-between px-4 h-20 border-b border-gray-800">
                   <TouchableOpacity className="w-14 h-14 items-center justify-center rounded-xl bg-[#121212] border border-gray-700">
                       <FontAwesome5 name="arrow-left" size={20} color="white" />
                   </TouchableOpacity>
                   <View className="flex-row items-center gap-x-3">
                       <View className="w-10 h-10 rounded-full bg-white items-center justify-center">
                           <FontAwesome5 name="eye" size={18} color="black" />
                       </View>
                       <Text className="text-white text-xl font-bold tracking-tight">VisioGuard</Text>
                   </View>
                   <View className="w-14" /> 
               </View>
  )
}
/*const insets = useSafeAreaInsets();

  return (
   <View style={{ paddingTop: insets.top }} className="bg-pure-black flex-row justify-between items-center px-6 py-4 border-b border-border-gray" >
      
            <View className="flex-row items-center gap-6">
                <TouchableOpacity className="w-10 h-10 bg-gray rounded-full items-center justify-center">
                    <FontAwesome5 name="arrow-left" size={20} color="white" />
                </TouchableOpacity>
                
                <View className="w-10 h-10 bg-white rounded-full items-center justify-center">
                    <FontAwesome5 name="eye" size={20} color="black" />
                </View>
                <Text className="text-white text-xl font-bold italic">VisioGuard</Text>
            </View>
    </View>
    */
