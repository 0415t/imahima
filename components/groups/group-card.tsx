import { Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import { DesignTokens } from '@/constants/design-tokens';

export type GroupCardProps = Omit<PressableProps, 'children' | 'style'> & {
  title: string;
  subtitle: string;
  style?: StyleProp<ViewStyle>;
};

export function GroupCard({ title, subtitle, style, ...props }: GroupCardProps) {
  return (
    <Pressable
      accessibilityRole={props.onPress ? 'button' : undefined}
      style={({ pressed }) => [styles.card, pressed && props.onPress ? styles.pressed : undefined, style]}
      {...props}>
      <View style={styles.symbolContainer}>
        <Text style={styles.symbol}>#</Text>
      </View>
      <View style={styles.textContainer}>
        <Text numberOfLines={1} style={styles.title}>{title}</Text>
        <Text numberOfLines={1} style={styles.subtitle}>{subtitle}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 94,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: DesignTokens.spacing.large,
    borderWidth: 1,
    borderColor: DesignTokens.colors.border,
    borderRadius: DesignTokens.radii.card,
    backgroundColor: DesignTokens.colors.surface,
  },
  symbolContainer: {
    width: DesignTokens.sizes.groupSymbol,
    height: DesignTokens.sizes.groupSymbol,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    backgroundColor: DesignTokens.colors.secondary,
  },
  symbol: { color: DesignTokens.colors.primary, fontSize: 24, lineHeight: 36, fontWeight: '700' },
  textContainer: { flex: 1, gap: 4 },
  title: { color: DesignTokens.colors.text, fontSize: DesignTokens.typography.groupTitle, lineHeight: 23, fontWeight: '700' },
  subtitle: { color: DesignTokens.colors.muted, fontSize: DesignTokens.typography.groupSubtitle, lineHeight: 18 },
  pressed: { opacity: 0.82 },
});
