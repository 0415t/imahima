import { Redirect, Tabs } from 'expo-router';
import { Platform } from 'react-native';

import { BottomNavigation } from '@/components/navigation/bottom-navigation';
import { useEntryAuth } from '@/lib/entry-auth';

export default function TabLayout() {
  const { protectedGate, signedIn } = useEntryAuth();
  return <Tabs
    backBehavior="history"
    screenOptions={{ headerShown: false, tabBarHideOnKeyboard: true }}
    tabBar={(props) => <BottomNavigation {...props} />}
    screenLayout={Platform.OS === 'web'
    ? ({ children, route }) => {
      if (__DEV__ && route.name === 'preview') return <>{children}</>;
      if (protectedGate) return <>{protectedGate}</>;
      if (!signedIn) return <Redirect href="/sign-in" />;
      return <>{children}</>;
    }
    : undefined}>
    <Tabs.Screen name="home" options={{ title: 'ホーム' }} />
    <Tabs.Screen name="groups/index" options={{ title: 'グループ' }} />
    <Tabs.Screen name="account" options={{ title: 'マイページ' }} />
    <Tabs.Screen name="preview" options={{ href: null }} />
    <Tabs.Screen name="explore" options={{ href: null }} />
    <Tabs.Screen name="timer-settings" options={{ href: null }} />
  </Tabs>;
}
