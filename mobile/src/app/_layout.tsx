import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppStoreProvider } from '../store';
import { watchSupabaseAppState } from '../auth/supabase';

export default function RootLayout() {
  useEffect(() => watchSupabaseAppState(), []);
  return <SafeAreaProvider><AppStoreProvider><StatusBar style="light" /><Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#101014' } }}><Stack.Screen name="(tabs)" /></Stack></AppStoreProvider></SafeAreaProvider>;
}
