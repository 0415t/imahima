import { ActivityIndicator, Pressable, StyleSheet, Text, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import { DesignTokens } from '@/constants/design-tokens';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'danger';

export type ButtonProps = Omit<PressableProps, 'children' | 'style'> & {
  title: string;
  variant?: ButtonVariant;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
};

const variants = {
  primary: { backgroundColor: DesignTokens.colors.primary, color: DesignTokens.colors.surface, borderColor: 'transparent' },
  secondary: { backgroundColor: DesignTokens.colors.secondary, color: DesignTokens.colors.primary, borderColor: 'transparent' },
  outline: { backgroundColor: DesignTokens.colors.surface, color: DesignTokens.colors.text, borderColor: DesignTokens.colors.border },
  danger: { backgroundColor: DesignTokens.colors.dangerBackground, color: DesignTokens.colors.danger, borderColor: 'transparent' },
} as const;

export function Button({ title, variant = 'primary', loading = false, disabled = false, accessibilityLabel = title, style, ...props }: ButtonProps) {
  const colors = variants[variant];
  const unavailable = disabled || loading;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={unavailable}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: colors.backgroundColor, borderColor: colors.borderColor },
        pressed && !unavailable ? styles.pressed : undefined,
        unavailable ? styles.disabled : undefined,
        style,
      ]}
      {...props}>
      {loading ? <ActivityIndicator color={colors.color} /> : (
        <Text style={[styles.label, { color: colors.color }]}>{title}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: DesignTokens.sizes.buttonHeight,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: DesignTokens.spacing.large,
    borderWidth: 1,
    borderRadius: DesignTokens.radii.button,
  },
  label: {
    fontFamily: 'System',
    fontSize: DesignTokens.typography.button,
    lineHeight: 23,
    fontWeight: '700',
    textAlign: 'center',
  },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.5 },
});
