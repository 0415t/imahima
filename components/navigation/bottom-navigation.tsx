import { Image } from 'expo-image';
import { Link, type Href } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/build/react-navigation/bottom-tabs';
import { useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DesignTokens } from '@/constants/design-tokens';

const icons = {
  home: {
    active: require('@/assets/figma/ui-kit/nav-home-active.svg'),
    inactive: require('@/assets/figma/ui-kit/nav-home-inactive.svg'),
  },
  groups: {
    active: require('@/assets/figma/ui-kit/nav-groups-active.svg'),
    inactive: require('@/assets/figma/ui-kit/nav-groups-inactive.svg'),
  },
  account: {
    active: require('@/assets/figma/ui-kit/nav-account-active.svg'),
    inactive: require('@/assets/figma/ui-kit/nav-account-inactive.svg'),
  },
} as const;

const tabLabels: Record<keyof typeof icons, string> = {
  home: 'ホーム',
  groups: 'グループ',
  account: 'マイページ',
};

function iconKeyForRoute(routeName: string): keyof typeof icons | null {
  if (routeName === 'home') return 'home';
  if (routeName === 'groups' || routeName === 'groups/index') return 'groups';
  if (routeName === 'account') return 'account';
  return null;
}

export function BottomNavigation({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const currentRoute = state.routes[state.index];
  const hideOnKeyboard = currentRoute
    ? Boolean(descriptors[currentRoute.key]?.options.tabBarHideOnKeyboard)
    : false;
  const [, setKeyboardRevision] = useState(0);

  useEffect(() => {
    if (!hideOnKeyboard || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;

    // Android emits keyboardDid* events only, so use the shared completed-state events on iOS too.
    const refreshVisibility = () => setKeyboardRevision((revision) => revision + 1);
    const showSubscription = Keyboard.addListener('keyboardDidShow', refreshVisibility);
    const hideSubscription = Keyboard.addListener('keyboardDidHide', refreshVisibility);

    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, [hideOnKeyboard]);

  const hiddenRoutes = new Set(['preview', 'timer-settings']);
  const tabBarStyle = currentRoute ? descriptors[currentRoute.key]?.options.tabBarStyle : undefined;
  const explicitlyHidden = typeof tabBarStyle === 'object' && tabBarStyle !== null && 'display' in tabBarStyle && tabBarStyle.display === 'none';
  if (!currentRoute || hiddenRoutes.has(currentRoute.name) || explicitlyHidden || (hideOnKeyboard && Keyboard.isVisible())) return null;

  return (
    <View role={Platform.OS === 'web' ? 'navigation' : undefined} accessibilityLabel="Primary navigation" style={[styles.container, { height: DesignTokens.sizes.navigationHeight + insets.bottom, paddingBottom: 12 + insets.bottom }]}>
      <View style={styles.items}>
        {state.routes.map((route, index) => {
          const iconKey = iconKeyForRoute(route.name);
          if (!iconKey) return null;

          const focused = state.index === index;
          const options = descriptors[route.key].options;
          const label = typeof options.tabBarLabel === 'string' ? options.tabBarLabel : tabLabels[iconKey];
          const accessibilityLabel = options.tabBarAccessibilityLabel ?? `${label}, ${focused ? '選択中' : 'タブ'}`;

          const onPress = () => {
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) navigation.navigate(route.name, route.params);
          };

          const item = (
            <Pressable
              key={route.key}
              accessibilityLabel={accessibilityLabel}
              accessibilityRole={Platform.OS === 'web' ? 'link' : 'tab'}
              accessibilityState={{ selected: focused }}
              onLongPress={() => navigation.emit({ type: 'tabLongPress', target: route.key })}
              onPress={onPress}
              style={styles.item}>
              <Image
                accessible={false}
                contentFit="contain"
                source={focused ? icons[iconKey].active : icons[iconKey].inactive}
                style={styles.icon}
              />
              <Text style={[styles.label, focused ? styles.selectedLabel : undefined]}>{label}</Text>
            </Pressable>
          );
          const href = route.name === 'groups/index' ? '/groups' : `/${route.name}`;
          return Platform.OS === 'web'
            ? <Link key={route.key} href={href as Href} asChild aria-current={focused ? 'page' : undefined}>{item}</Link>
            : item;
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    maxWidth: 430,
    alignSelf: 'center',
    backgroundColor: DesignTokens.colors.surface,
    paddingTop: 8,
    paddingHorizontal: 12,
  },
  items: { flex: 1, flexDirection: 'row' },
  item: { flex: 1, alignItems: 'center', justifyContent: 'flex-start', gap: 4 },
  icon: { width: DesignTokens.sizes.navigationIcon, height: DesignTokens.sizes.navigationIcon },
  label: { color: DesignTokens.colors.muted, fontSize: DesignTokens.typography.navigationLabel, lineHeight: 15 },
  selectedLabel: { color: DesignTokens.colors.primary, fontWeight: '700' },
});
