import { StyleSheet, TextInput, type TextInputProps } from 'react-native';

import { DesignTokens } from '@/constants/design-tokens';

export function TextField({ style, placeholderTextColor = DesignTokens.colors.muted, ...props }: TextInputProps) {
  return (
    <TextInput
      placeholderTextColor={placeholderTextColor}
      style={[styles.input, style]}
      {...props}
    />
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: DesignTokens.sizes.inputHeight,
    alignSelf: 'stretch',
    paddingHorizontal: DesignTokens.spacing.large,
    borderWidth: 1,
    borderColor: DesignTokens.colors.border,
    borderRadius: DesignTokens.radii.input,
    backgroundColor: DesignTokens.colors.surface,
    color: DesignTokens.colors.text,
    fontSize: DesignTokens.typography.input,
    lineHeight: 21,
  },
});
