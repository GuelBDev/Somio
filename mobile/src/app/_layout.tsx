import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppStoreProvider } from '../store';

export default function RootLayout() {
  return <SafeAreaProvider><AppStoreProvider><StatusBar style="light" /><Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#101014' } }}><Stack.Screen name="(tabs)" /></Stack></AppStoreProvider></SafeAreaProvider>;
}
