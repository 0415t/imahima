import { Redirect, Stack } from 'expo-router';
import { Platform } from 'react-native';

import { useEntryAuth } from '@/lib/entry-auth';

export default function TabLayout() {
  const { protectedGate, signedIn } = useEntryAuth();
  return <Stack screenOptions={{ headerShown: false }} screenLayout={Platform.OS === 'web'
    ? ({ children }) => {
      if (protectedGate) return <>{protectedGate}</>;
      if (!signedIn) return <Redirect href="/sign-in" />;
      return <>{children}</>;
    }
    : undefined} />;
}
