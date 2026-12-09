import type { ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { DesignTokens } from '@/constants/design-tokens';

export type ScreenLayoutProps = {
  title: string;
  subtitle?: string;
  headerRight?: ReactNode;
  children?: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
};

export function ScreenLayout({ title, subtitle, headerRight, children, contentStyle }: ScreenLayoutProps) {
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        <View style={styles.content}>
          <View style={styles.header}>
            <View style={styles.heading}>
              <Text style={styles.title}>{title}</Text>
              {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
            </View>
            {headerRight}
          </View>
          <View style={[styles.body, contentStyle]}>{children}</View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: DesignTokens.colors.surface },
  scrollContent: { flexGrow: 1 },
  content: {
    width: '100%',
    maxWidth: 430,
    alignSelf: 'center',
    flex: 1,
    padding: DesignTokens.spacing.page,
  },
  header: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  heading: { flex: 1, gap: 4 },
  title: { color: DesignTokens.colors.text, fontSize: 24, lineHeight: 36, fontWeight: '700' },
  subtitle: { color: DesignTokens.colors.muted, fontSize: 12, lineHeight: 18 },
  body: { flex: 1, gap: 16, paddingTop: 16 },
});
